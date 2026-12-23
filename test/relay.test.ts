/** Runs the real relay code in Cloudflare's own local runtime, with the real PC service. */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import https from 'node:https';
import { createECDH, randomBytes } from 'node:crypto';
import ece from 'http_ece';
import { generateKeyPairSync, createHash, sign as edSign, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import type { Frame, RelaySecret, Status } from '../shared/types.ts';
import { issueToken, loginText, newEphemeral, newIdentity, openSession, pairingKeys, roomOf, seal, sign, unseal, type Identity, type Session, type Token } from '../shared/secure.ts';
import { newer, readManifest } from '../server/update.ts';
import { readTarget } from '../server/push.ts';
import { FakeHandoff, makeCert } from './fakes.ts';

const P = { relay: 43700, handoff: 43765, phone: 43800, setup: 43801, github: 43900, push: 43950 };
const RELAY = `ws://127.0.0.1:${P.relay}`, APP = 'https://pilot.github.io', SETUP = `http://127.0.0.1:${P.setup}`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-relay-'));
const fake = new FakeHandoff();
let relay: ChildProcess, app: ChildProcess, github: Server, me: Identity, pair: { sign: string; dh: string; token: Token };
const update = generateKeyPairSync('ed25519');
const files: Record<string, Buffer> = {};
let latest: unknown = null;
/** Stands in for Apple's notification service, and opens messages with the phone's own key. */
const box = createECDH('prime256v1'); box.generateKeys();
const boxAuth = randomBytes(16);
const subscription = { endpoint: `https://localhost:${P.push}/phone`, keys: { p256dh: box.getPublicKey().toString('base64url'), auth: boxAuth.toString('base64url') } };
let pushServer: https.Server, pushAnswer = 201;
const pushed: { title: string; body: string; auth: string; ttl: string }[] = [];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => T | Promise<T>, what: string, ms = 15_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await Promise.resolve().then(fn).catch(() => null); if (v) return v as NonNullable<T>; await sleep(40); }
  throw new Error(`timed out waiting for ${what}`);
}
const state = async () => (await fetch(`${SETUP}/api/state`)).json() as Promise<any>;
const admin = async (p: string, body: unknown = {}) => { const r = await fetch(SETUP + p, { method: 'POST', headers: { origin: SETUP, 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() as any }; };
const code = async () => { assert.equal((await admin('/api/relay/code')).status, 200); return (await state()).relay.code.code as string; };

/** A socket that records everything the relay sends. */
class Wire {
  frames: Frame[] = []; closed: number | null = null; ws: WebSocket;
  constructor(p: string, headers: Record<string, string> = { origin: APP }) {
    this.ws = new WebSocket(RELAY + p, { headers });
    this.ws.on('message', (d) => { const t = d.toString(); if (t !== 'pong') this.frames.push(JSON.parse(t)); });
    this.ws.on('close', (c) => (this.closed ??= c)); this.ws.on('error', () => (this.closed ??= 0));
  }
  send(f: unknown) { this.ws.send(JSON.stringify(f)); }
  next<K extends Frame['t']>(t: K): Promise<Extract<Frame, { t: K }>> {
    return until(() => { const i = this.frames.findIndex((f) => f.t === t); return i < 0 ? null : this.frames.splice(i, 1)[0]; }, t) as never;
  }
  gone() { return until(() => this.closed !== null, 'close'); }
}
async function pairPhone(c: string, id: Identity, tab = false) {
  const { room, key } = await pairingKeys(c);
  const w = new Wire(`/v1/pair/${room}?role=phone`);
  await w.next('ok');
  w.send({ t: 'msg', k: 'pair', d: await seal(key, 'phone', { sign: id.signPub, dh: id.dhPub, name: 'iPhone', tab }) });
  const r = await unseal<typeof pair>(key, 'pc', (await w.next('msg')).d);
  w.ws.close();
  return r!;
}
class Phone {
  status: Status | null = null; other: RelaySecret[] = []; session!: Session; sent: string[] = [];
  constructor(readonly w: Wire) {}
  static async open(id = me, p = pair, dhPub = p.dh) {
    const room = await roomOf(p.sign);
    const w = new Wire(`/v1/room/${room}?role=phone`);
    const { nonce } = await w.next('challenge');
    w.send({ t: 'auth', key: p.sign, token: p.token, signature: await sign(id.sign.privateKey, loginText('phone', room, nonce)) });
    await w.next('ok');
    assert.equal((await w.next('pc')).online, true);
    const eph = await newEphemeral();
    w.send({ t: 'msg', k: 'hello', key: id.signPub, d: eph.pub });
    const f = await w.next('msg');
    const phone = new Phone(w);
    if (f.k !== 'welcome') { phone.other.push({ type: 'removed' }); return phone; }
    phone.session = await openSession({ role: 'phone', room, phoneKey: id.signPub, phoneEph: eph.pub, pcEph: f.d, myEph: eph.pair, myDh: id.dh.privateKey, theirEph: f.d, theirDh: dhPub });
    void phone.pump();
    return phone;
  }
  private async pump() {
    while (this.w.closed === null) {
      const i = this.w.frames.findIndex((f) => f.t === 'msg');
      if (i < 0) { await sleep(15); continue; }
      const f = this.w.frames.splice(i, 1)[0] as Extract<Frame, { t: 'msg' }>;
      const m = await this.session.receive(f.d).catch(() => null) as RelaySecret | null;
      if (m?.type === 'status') this.status = m; else if (m) this.other.push(m);
    }
  }
  say(m: unknown) { return this.session.send(m, (d) => { this.sent.push(d); this.w.send({ t: 'msg', k: 'data', d }); }); }
  press(asOf = this.status!.serverTime) { return this.say({ type: 'disconnect', id: randomUUID(), asOf }); }
}
const disconnects = () => fake.received.filter((m) => m.type === 'disconnectNetwork').length;

before(async () => {
  await fake.start(P.handoff, await makeCert('MYPC'));
  github = createServer((q, r) => {
    if (q.url === '/repos/pilot/vatsim-remote/releases/latest') { r.statusCode = latest ? 200 : 404; r.end(JSON.stringify(latest ?? {})); return; }
    const f = files[q.url!.slice(1)]; r.statusCode = f ? 200 : 404; r.end(f);
  }).listen(P.github, '127.0.0.1');
  const pushId = await makeCert('localhost');
  fs.writeFileSync(path.join(dir, 'ca.pem'), pushId.cert);
  pushServer = https.createServer(pushId, async (q, r) => {
    const parts: Buffer[] = []; for await (const c of q) parts.push(c as Buffer);
    if (pushAnswer < 300) pushed.push({ ...JSON.parse(ece.decrypt(Buffer.concat(parts), { version: 'aes128gcm', privateKey: box, authSecret: boxAuth.toString('base64url') }).toString()), auth: q.headers.authorization, ttl: q.headers.ttl });
    r.statusCode = pushAnswer; r.end();
  }).listen(P.push, '127.0.0.1');
  relay = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '-c', 'relay/wrangler.jsonc', '--ip', '127.0.0.1', '--port', `${P.relay}`, '--var', `APP_ORIGINS:${APP}`, '--persist-to', dir, '--show-interactive-dev-session=false'], { stdio: 'ignore', detached: process.platform !== 'win32', env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' } });
  await until(async () => (await fetch(`http://127.0.0.1:${P.relay}/health`)).ok, 'relay', 60_000);
  app = spawn(process.execPath, ['app/server.mjs'], { stdio: 'ignore', env: { ...process.env, VR_DATA_DIR: dir, VR_PHONE_PORT: `${P.phone}`, VR_SETUP_PORT: `${P.setup}`, VR_HANDOFF_PORT: `${P.handoff}`, VR_RELAY_URL: RELAY, VR_APP_URL: `${APP}/VATSIM-Remote/`, VR_VERSION: '2.0.0', VR_CODE_MS: '4000', VR_ATC_LEARN_MS: '500', VR_ATC_GROUP_MS: '250', VR_TEST_PUSH_HOST: `localhost:${P.push}`, NODE_EXTRA_CA_CERTS: path.join(dir, 'ca.pem'),
    VR_REPOSITORY: 'pilot/vatsim-remote', VR_GITHUB_API: `http://127.0.0.1:${P.github}`, VR_UPDATE_KEY: update.publicKey.export({ type: 'spki', format: 'der' }).toString('base64') } });
  await until(async () => (await state()).relay.state === 'online', 'PC on relay');
  await admin('/api/handoff/start'); await admin('/api/handoff/code', { code: '123456' });
  me = await newIdentity(false);
});
after(async () => {
  app?.kill(); github?.close(); pushServer?.close(); await fake.stop();
  try { if (process.platform === 'win32') spawn('taskkill', ['/pid', `${relay.pid}`, '/T', '/F']); else process.kill(-relay.pid!); } catch {}
  await sleep(500); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  setTimeout(() => process.exit(), 500).unref();
});

test('relay pairing works once, and a wrong code gets nowhere', async () => {
  const c = await code();
  const wrong = new Wire(`/v1/pair/${(await pairingKeys('0000000000000000')).room}?role=phone`);
  await wrong.gone(); assert.equal(wrong.frames.length, 0);
  pair = await pairPhone(c, me);
  assert.equal(await roomOf(pair.sign), JSON.parse(pair.token.payload).room);
  assert.equal((await state()).relay.code, null, 'code used up');
  assert.equal((await state()).relayPhones.length, 1);
});

test('an iPhone disconnects vPilot through the relay, confirmed by vPilot', async () => {
  const p = await Phone.open();
  await until(() => p.status?.vatsim === 'connected', 'status');
  assert.equal(p.status!.callsign, 'BAW123');
  const n = disconnects();
  await p.press();
  await until(() => p.status?.operation?.phase === 'confirmed' && p.status.vatsim === 'disconnected', 'confirmed');
  assert.equal(disconnects() - n, 1);
  p.w.ws.close(); fake.setCallsign('BAW123');
});

test('ATC alerts: only new, nearby control positions, encrypted for this phone', async () => {
  const p = await Phone.open(); await until(() => p.status?.vatsim === 'connected', 'status');
  assert.equal(p.status!.alerts!.on, false, 'off until asked for');
  const list: [string, string | null, boolean][] = [['EGLL_GND', 'Heathrow Ground', true], ['EDDF_TWR', 'Frankfurt Tower', false]];
  fake.controllers(list);
  await until(() => p.status?.atc?.length === 1, 'list');
  assert.deepEqual(p.status!.atc![0], { callsign: 'EGLL_GND', name: 'Heathrow Ground', frequency: '123.725' });
  await sleep(600);
  fake.controllers([...list, ['EGKK_TWR', 'Gatwick Tower', true]]); await sleep(500);
  assert.equal(pushed.length, 0, 'nothing is sent while alerts are off');

  await p.say({ type: 'alerts', subscription });
  await until(() => p.status?.alerts?.on, 'on');
  assert.equal(pushed.length, 1); assert.equal(pushed[0]!.title, 'ATC alerts are on'); assert.match(pushed[0]!.auth, /^vapid t=/);

  list.push(['EGKK_TWR', 'Gatwick Tower', true]);
  list.push(['EGLL_TWR', 'Heathrow Tower', true], ['EGLL_ATIS', 'Heathrow ATIS', true], ['ABC_OBS', null, true], ['LFPG_TWR', 'De Gaulle Tower', false]);
  fake.controllers(list); fake.controllers(list);
  await until(() => pushed.length === 2, 'alert');
  assert.equal(pushed[1]!.title, 'Heathrow Tower is online'); assert.equal(pushed[1]!.body, 'EGLL_TWR, 123.725'); assert.equal(pushed[1]!.ttl, '600');

  fake.controllers(list.filter((x) => x[0] !== 'EGLL_TWR')); fake.controllers(list); await sleep(500);
  assert.equal(pushed.length, 2, 'a short drop-out is not news');
  list.push(['EGLL_APP', null, true], ['LON_S_CTR', 'London Control', true]);
  fake.controllers(list); await until(() => pushed.length === 3, 'group');
  assert.equal(pushed[2]!.title, '2 controllers came online'); assert.equal(pushed[2]!.body, 'EGLL_APP, London Control');

  fake.setCallsign(null); await until(() => p.status?.atc?.length === 0, 'cleared when offline');
  fake.setCallsign('BAW123'); fake.controllers(list); await sleep(400);
  assert.equal(pushed.length, 3, 'stations already online when you join are not news');
  await sleep(300);
  pushAnswer = 410; list.push(['EGSS_TWR', 'Stansted Tower', true]); fake.controllers(list);
  await until(() => p.status?.alerts && !p.status.alerts.on && /turned off/.test(p.status.alerts.problem ?? ''), 'notifications switched off in iOS');
  pushAnswer = 201;
  await p.say({ type: 'alerts', subscription }); await until(() => p.status?.alerts?.on, 'on again');
  await p.say({ type: 'alerts', subscription: null }); await until(() => p.status?.alerts?.on === false, 'off');
  const n = pushed.length; list.push(['EGGW_TWR', 'Luton Tower', true]); fake.controllers(list); await sleep(500); assert.equal(pushed.length, n);
  p.w.ws.close();
});

test('the PC sends notifications only to real notification services', () => {
  const at = (endpoint: string) => readTarget({ ...subscription, endpoint });
  assert.ok(at('https://web.push.apple.com/abc') && at('https://fcm.googleapis.com/fcm/send/x'));
  for (const bad of ['http://web.push.apple.com/a', 'https://evil.example/', 'https://push.apple.com.evil.example/', 'https://evilpush.apple.com.co/', 'https://xpush.apple.com/', 'https://192.168.1.1/', 'https://user@web.push.apple.com/', 'nonsense']) assert.equal(at(bad), null, bad);
  assert.equal(readTarget(null), null); assert.equal(readTarget({ endpoint: 'https://web.push.apple.com/a', keys: { p256dh: 'AA', auth: 'AA' } }), null);
});

test('replayed, altered and late messages do nothing', async () => {
  let p = await Phone.open(); await until(() => p.status, 'status');
  const n = disconnects();
  await p.press(Date.now() - 60_000);
  await until(() => p.other.some((m) => m.type === 'rejected' && /too late/.test(m.message)), 'late press refused');
  p.w.send({ t: 'msg', k: 'data', d: p.sent[0] }); // the relay replaying a real message
  await sleep(300); p.w.ws.close();
  p = await Phone.open(); await until(() => p.status, 'status');
  p.w.send({ t: 'msg', k: 'data', d: 'AAAA' + 'A'.repeat(80) });
  await sleep(300);
  assert.equal(disconnects(), n); p.w.ws.close();
});

test('strangers are refused by the relay and by the PC', async () => {
  const room = await roomOf(pair.sign);
  const other = await newIdentity(false);
  const login = async (role: 'pc' | 'phone', make: (nonce: string) => Promise<object>, headers?: Record<string, string>) => {
    const w = new Wire(`/v1/room/${room}?role=${role}`, headers);
    const { nonce } = await w.next('challenge');
    w.send({ t: 'auth', ...await make(nonce) }); await w.gone(); return w.closed;
  };
  // A stolen token without the iPhone's private key.
  assert.equal(await login('phone', async (n) => ({ key: pair.sign, token: pair.token, signature: await sign(other.sign.privateKey, loginText('phone', room, n)) })), 4003);
  // A token the stranger made for themselves.
  const forged = { payload: JSON.stringify({ room, key: other.signPub, exp: Date.now() + 1e9 }), signature: (await issueToken(other, other.signPub)).signature };
  assert.equal(await login('phone', async (n) => ({ key: pair.sign, token: forged, signature: await sign(other.sign.privateKey, loginText('phone', room, n)) })), 4001);
  // Pretending to be the PC.
  assert.equal(await login('pc', async (n) => ({ key: other.signPub, signature: await sign(other.sign.privateKey, loginText('pc', room, n)) }), {}), 4003);
  assert.equal(await login('pc', async () => ({ key: pair.sign, signature: 'AAAA' }), {}), 4003);
  // Other websites, and anyone who hasn't logged in.
  for (const h of [{ origin: 'https://evil.example' }, {}] as Record<string, string>[]) { const w = new Wire(`/v1/room/${room}?role=phone`, h); await w.gone(); assert.equal(w.frames.length, 0); }
  const silent = new Wire(`/v1/room/${room}?role=phone`); await silent.next('challenge');
  silent.send({ t: 'msg', k: 'hello', key: me.signPub, d: 'x' }); await silent.gone();
  assert.equal((await state()).relay.state, 'online', 'the real PC was not disturbed');
});

test('an expired token is refused', async () => {
  const pc = await newIdentity(true), phone = await newIdentity(false), room = await roomOf(pc.signPub);
  const payload = JSON.stringify({ room, key: phone.signPub, exp: Date.now() - 1000 });
  const token = { payload, signature: await sign(pc.sign.privateKey, `vatsim-remote token v1|${payload}`) };
  const w = new Wire(`/v1/room/${room}?role=phone`); const { nonce } = await w.next('challenge');
  w.send({ t: 'auth', key: pc.signPub, token, signature: await sign(phone.sign.privateKey, loginText('phone', room, nonce)) });
  await w.gone(); assert.equal(w.closed, 4001);
});

test('a PC closing is noticed, and the phone recovers', async () => {
  const p = await Phone.open(); await until(() => p.status, 'status');
  await fake.stop();
  await until(() => p.status?.handoff === 'offline' && p.status.vatsim === 'unknown', 'vPilot gone');
  await fake.start(P.handoff, await makeCert('MYPC')); // a different certificate: must stay refused
  await until(() => p.status?.handoff === 'certificateChanged', 'impostor refused');
  p.w.ws.close();
});

test('removing a phone cuts it off at once, even with a valid token', async () => {
  const p = await Phone.open(); await until(() => p.status, 'status');
  await admin('/api/relay/remove', { id: (await state()).relayPhones[0].id });
  await until(() => p.other.some((m) => m.type === 'removed'), 'told');
  p.status = null; await p.say({ type: 'disconnect', id: randomUUID(), asOf: Date.now() });
  const again = await Phone.open(); assert.equal(again.other[0]?.type, 'removed'); assert.equal(again.status, null);
  p.w.ws.close(); again.w.ws.close();
});

function publish(version: string, exe: Buffer, key = update.privateKey, tag = `v${version}`) {
  files['x.exe'] = exe;
  const m = Buffer.from(JSON.stringify({ version, file: 'VATSIM-Remote-Setup.exe', sha256: createHash('sha256').update(exe).digest('hex'), size: exe.length }));
  files['u.json'] = m; files['u.sig'] = Buffer.from(edSign(null, m, key).toString('base64'));
  const at = (f: string) => `http://127.0.0.1:${P.github}/${f}`;
  latest = { tag_name: tag, html_url: 'https://github.com/x', assets: [{ name: 'update.json', browser_download_url: at('u.json') }, { name: 'update.json.sig', browser_download_url: at('u.sig') }, { name: 'VATSIM-Remote-Setup.exe', browser_download_url: at('x.exe') }] };
}
test('a phone paired in Safari gets one pass for its Home Screen app, which then takes over', async () => {
  const tab = await newIdentity(false), icon = await newIdentity(false);
  const tabPair = await pairPhone(await code(), tab, true);
  assert.equal((await state()).relay.joined, null, 'no success until the phone has really connected');
  const p = await Phone.open(tab, tabPair); await until(() => p.status, 'status');
  await p.say({ type: 'alive' });
  await until(async () => (await state()).relay.joined?.name === 'iPhone', 'success on the PC');
  await p.say({ type: 'pass' });
  const pass = await until(() => p.other.find((m) => m.type === 'pass'), 'pass') as { code: string };
  const iconPair = await pairPhone(pass.code, icon);
  assert.equal((await state()).relayPhones.length, 2, 'Safari keeps working until the icon has connected');
  const q = await Phone.open(icon, iconPair); await until(() => q.status, 'icon status');
  await q.say({ type: 'alive' });
  await until(async () => (await state()).relayPhones.length === 1, 'icon takes over');
  assert.equal((await state()).relayPhones[0].tab, false);
  await until(() => p.other.some((m) => m.type === 'removed'), 'Safari told');
  await sleep(3300); // the PC leaves the used room
  const again = new Wire(`/v1/pair/${(await pairingKeys(pass.code)).room}?role=phone`); await again.gone(); assert.equal(again.frames.length, 0);
  await q.say({ type: 'pass' }); await sleep(400);
  assert.ok(!q.other.some((m) => m.type === 'pass'), 'an icon can not hand out more passes');
  await admin('/api/relay/remove', { id: (await state()).relayPhones[0].id });
  p.w.ws.close(); q.w.ws.close();
});

test('removing a phone also cancels its unused pass', async () => {
  const tab = await newIdentity(false), pr = await pairPhone(await code(), tab, true);
  const p = await Phone.open(tab, pr); await until(() => p.status, 'status');
  await p.say({ type: 'pass' });
  const pass = await until(() => p.other.find((m) => m.type === 'pass'), 'pass') as { code: string };
  await admin('/api/relay/remove', { id: (await state()).relayPhones[0].id });
  await sleep(300);
  const w = new Wire(`/v1/pair/${(await pairingKeys(pass.code)).room}?role=phone`); await w.gone(); assert.equal(w.frames.length, 0);
  p.w.ws.close();
});

test('a QR code expires by itself', async () => {
  const c = await code(); const left = (await state()).relay.code.expires - Date.now();
  assert.ok(left > 0 && left <= 4000);
  await until(async () => (await state()).relay.code === null, 'expiry');
  const w = new Wire(`/v1/pair/${(await pairingKeys(c)).room}?role=phone`); await w.gone(); assert.equal(w.frames.length, 0);
  assert.equal((await state()).relay.joined, null);
});

test('updates: only newer, signed and matching installers are accepted', async () => {
  const check = async () => { await admin('/api/update/check'); return (await state()).update; };
  assert.equal((await check()).available, null, 'no releases yet');
  publish('2.0.0', Buffer.from('same')); assert.equal((await check()).available, null);
  publish('1.9.9', Buffer.from('old')); assert.equal((await check()).available, null);
  publish('2.1.0', Buffer.from('bad'), generateKeyPairSync('ed25519').privateKey);
  let u = await check(); assert.equal(u.available, null); assert.match(u.error, /signature is not valid/);
  publish('2.1.0', Buffer.from('mislabelled'), undefined, 'v2.2.0'); assert.equal((await check()).available, null);
  publish('2.1.0', Buffer.from('good')); u = await check(); assert.equal(u.available.version, '2.1.0');
  files['x.exe'] = Buffer.from('evil');
  const r = await admin('/api/update/install'); assert.equal(r.status, 409); assert.match(r.body.error, /checksum/);
  const saved = path.join(dir, 'updates', 'VATSIM-Remote-Setup.exe');
  assert.ok(!fs.existsSync(saved) && !fs.existsSync(`${saved}.part`));
  if (process.platform !== 'win32') { files['x.exe'] = Buffer.from('good'); assert.equal((await admin('/api/update/install')).status, 200); assert.equal(fs.readFileSync(saved, 'utf8'), 'good'); }
  assert.ok(newer('2.10.0', '2.9.0') && !newer('2.0.0-x', '1.0.0')); assert.equal(readManifest(Buffer.from('{}'), Buffer.from(''), ''), null);
});
