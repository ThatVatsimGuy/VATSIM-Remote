import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import http from 'node:http';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import type { ServerMessage, Status } from '../shared/types.ts';
import { FakeHandoff, LOGIN, makeCert, serve } from './fakes.ts';

const P = { handoff: 41765, phone: 41800, setup: 41801, serve: 41443 };
const HOST = 'pc.test.ts.net', ORIGIN = `https://${HOST}`, SETUP = `http://127.0.0.1:${P.setup}`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-'));
const login: { value: string | null } = { value: LOGIN };
const fake = new FakeHandoff();
let idA: { cert: string; key: string }, idServe: typeof idA, proxy: https.Server, app: ChildProcess, cookie = '';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => T | Promise<T>, what: string, ms = 8000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await Promise.resolve(fn()).catch(() => null); if (v) return v as NonNullable<T>; await sleep(40); }
  throw new Error(`timed out waiting for ${what}`);
}
function startApp() {
  app = spawn(process.execPath, ['app/server.mjs'], { stdio: 'ignore', env: { ...process.env, VR_DATA_DIR: dir, VR_PHONE_PORT: `${P.phone}`, VR_SETUP_PORT: `${P.setup}`, VR_HANDOFF_PORT: `${P.handoff}`, VR_OPERATION_MS: '1500', VR_SETTLE_MS: '700', VR_LIVENESS_MS: '2000', VR_ADDRESS: ORIGIN, VR_RELAY_URL: '', VR_REPOSITORY: '' } });
}
interface Res { status: number; body: any; headers: http.IncomingHttpHeaders }
function call(method: string, p: string, body?: unknown, headers: Record<string, string> = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const r = https.request({ host: '127.0.0.1', port: P.serve, path: p, method, rejectUnauthorized: false, headers: { host: HOST, ...(cookie ? { cookie } : {}), ...(body ? { origin: ORIGIN, 'content-type': 'application/json' } : {}), ...headers } }, (res) => {
      let t = ''; res.on('data', (c) => (t += c)); res.on('end', () => { let b: any = t; try { b = JSON.parse(t); } catch {} resolve({ status: res.statusCode!, body: b, headers: res.headers }); });
    });
    r.on('error', reject); if (body) r.write(JSON.stringify(body)); r.end();
  });
}
const state = async () => (await fetch(`${SETUP}/api/state`)).json() as Promise<any>;
const admin = (p: string, body: unknown = {}, headers = {}) => fetch(SETUP + p, { method: 'POST', headers: { origin: SETUP, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

class PhoneLink {
  status: Status | null = null; rejected: string[] = []; closed = false; ws: WebSocket;
  constructor(headers: Record<string, string> = {}) {
    this.ws = new WebSocket(`wss://127.0.0.1:${P.serve}/ws`, { rejectUnauthorized: false, headers: { host: HOST, origin: ORIGIN, cookie, ...headers } });
    this.ws.on('message', (d) => { const m = JSON.parse(d.toString()) as ServerMessage; if (m.type === 'status') this.status = m; else this.rejected.push(m.message); });
    this.ws.on('close', () => (this.closed = true)); this.ws.on('error', () => (this.closed = true));
  }
  press(id: string = randomUUID(), asOf = this.status!.serverTime) { this.ws.send(JSON.stringify({ type: 'disconnect', id, asOf })); return id; }
}
async function phone() { const p = new PhoneLink(); await until(() => p.status?.vatsim === 'connected', 'connected status'); return p; }
const sent = () => fake.received.filter((m) => m.type === 'disconnectNetwork').length;
async function reset(mode: FakeHandoff['mode']) { fake.mode = mode; fake.setCallsign(null); await sleep(60); fake.setCallsign('BAW123'); await sleep(60); }

before(async () => {
  [idA, idServe] = await Promise.all([makeCert('MYPC'), makeCert(HOST)]);
  await fake.start(P.handoff, idA);
  proxy = await serve(P.serve, P.phone, idServe, login);
  startApp();
  await until(state, 'service start');
});
after(async () => { app.kill(); proxy.closeAllConnections(); proxy.close(); await fake.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

test('pairs with Handoff using the code shown on the PC', async () => {
  assert.equal((await state()).status.handoff, 'notPaired');
  assert.equal(fake.popups, 0, 'no pairing window until asked');
  assert.equal((await admin('/api/handoff/start')).status, 200);
  assert.equal(fake.popups, 1);
  assert.equal((await admin('/api/handoff/code', { code: '000000' })).status, 409);
  assert.equal((await admin('/api/handoff/code', { code: '123456' })).status, 200);
  const s = await until(async () => { const x = await state(); return x.status.vatsim === 'connected' && x.status.pluginVersion && x; }, 'online');
  assert.equal(s.status.callsign, 'BAW123');
  assert.match(s.fingerprint, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
});

test('an unpaired phone sees nothing and cannot disconnect', async () => {
  assert.deepEqual((await call('GET', '/api/session')).body, { paired: false });
  const p = new PhoneLink({ cookie: '__Host-vatsim-remote=guess' });
  await until(() => p.closed, 'refusal');
  assert.equal(p.status, null);
});

test('phone pairing: wrong codes, lockout, single use', async () => {
  await admin('/api/phone/code');
  const first = (await state()).phoneCode.code;
  const wrong = first === '00000000' ? '11111111' : '00000000';
  for (let i = 0; i < 5; i++) assert.equal((await call('POST', '/api/pair', { code: wrong })).status, 403);
  assert.equal((await call('POST', '/api/pair', { code: first })).status, 403, 'code is dead after 5 wrong tries');
  await admin('/api/phone/code');
  const code = (await state()).phoneCode.code;
  const ok = await call('POST', '/api/pair', { code });
  assert.equal(ok.status, 200);
  const c = ok.headers['set-cookie']![0]!;
  assert.match(c, /HttpOnly; Secure; SameSite=Strict/);
  assert.equal((await call('POST', '/api/pair', { code })).status, 403, 'single use');
  cookie = c.split(';')[0]!;
  assert.equal((await call('GET', '/api/session')).body.paired, true);
  assert.ok(!fs.readFileSync(path.join(dir, 'settings.json'), 'utf8').includes(cookie.split('=')[1]!), 'only a hash is stored');
});

test('refuses strangers, public Funnel traffic, other sites and the setup page from outside', async () => {
  login.value = null;
  assert.equal((await call('GET', '/')).status, 403);
  login.value = 'someone@else.com';
  assert.equal((await call('GET', '/api/session')).body.paired, false, 'a stolen cookie fails for another user');
  login.value = LOGIN;
  const direct = (port: number, headers: Record<string, string>) => new Promise<number>((r) => http.get({ host: '127.0.0.1', port, path: '/', headers }, (x) => { x.resume(); r(x.statusCode!); }));
  assert.equal(await direct(P.phone, { host: HOST, 'tailscale-user-login': LOGIN, 'tailscale-funnel-request': '?1' }), 403);
  assert.equal(await direct(P.phone, { host: 'evil.example', 'tailscale-user-login': LOGIN }), 403);
  assert.equal(await direct(P.setup, { host: 'evil.example' }), 403);
  assert.equal((await admin('/api/phone/code', {}, { origin: 'https://evil.example' })).status, 403);
  const p = new PhoneLink({ origin: 'https://evil.example' });
  await until(() => p.closed, 'cross-site refusal'); assert.equal(p.status, null);
  assert.equal((await call('GET', '/../settings.json')).status, 404);
});

test('listens on this PC only', async () => {
  const lan = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
  if (!lan) return;
  for (const port of [P.phone, P.setup]) await assert.rejects(new Promise((ok, no) => { const s = net.connect(port, lan, () => { s.destroy(); ok(1); }); s.on('error', no); }));
});

test('real disconnect: DISCONNECTED only after success AND the callsign clears', async () => {
  const p = await phone();
  const seen: string[] = [];
  p.ws.on('message', (d) => { const m = JSON.parse(d.toString()); if (m.operation) seen.push(`${m.operation.phase}/${m.vatsim}`); });
  const n = sent(); const id = p.press(); p.press(id);
  await until(() => p.status?.operation?.phase === 'confirmed', 'confirmation');
  assert.equal(p.status!.vatsim, 'disconnected');
  assert.equal(sent() - n, 1, 'the same press sent twice acts once');
  assert.ok(seen.includes('waiting/connected'));
  assert.ok(!seen.includes('confirmed/connected'));
  p.press();
  await until(() => p.rejected.some((x) => /not connected to VATSIM/.test(x)), 'nothing to disconnect');
  p.ws.close();
});

test('failure, silence, a false success and a dropped link are never shown as disconnected', async () => {
  for (const [mode, phase, text] of [['fail', 'failed', /test failure/], ['silent', 'unconfirmed', /in time/], ['lies', 'unconfirmed', /still shows a callsign/], ['dropsLink', 'unconfirmed', /dropped/]] as const) {
    await reset(mode);
    const p = await phone();
    p.press();
    const op = await until(() => (p.status?.operation && p.status.operation.phase !== 'waiting' ? p.status.operation : null), mode);
    assert.equal(op.phase, phase, mode); assert.match(op.message, text);
    p.ws.close();
    await until(async () => (await state()).status.handoff === 'online', 'back online');
  }
  await reset('normal');
});

test('a late press, junk and unknown commands do nothing', async () => {
  const p = await phone(); const n = sent();
  p.press(undefined, Date.now() - 60_000);
  await until(() => p.rejected.some((x) => /too late/.test(x)), 'late press refused');
  for (const junk of ['x', '[]', 'null', '{"type":"connectNetwork"}', '{"type":"exec","cmd":"calc"}', '{"type":"disconnect","id":5}']) p.ws.send(junk);
  await sleep(200);
  assert.equal(sent(), n);
  assert.ok(fake.received.every((m) => ['authenticate', 'ping', 'disconnectNetwork'].includes(m.type as string)));
  p.ws.close();
});

test('an old Handoff version is refused', async () => {
  await fake.stop(); fake.version = '0.7.0'; await fake.start(P.handoff, idA);
  const p = await phone();
  await until(() => p.status?.pluginVersion === '0.7.0', 'old version');
  const n = sent(); p.press();
  await until(() => p.rejected.some((x) => /too old/.test(x)), 'refusal'); assert.equal(sent(), n);
  p.ws.close(); fake.version = '0.11.0';
});

test('vPilot closing and reopening reconnects by itself, with no new pairing window', async () => {
  const popups = fake.popups;
  await fake.stop();
  await until(async () => (await state()).status.handoff === 'offline', 'offline');
  assert.equal((await state()).status.vatsim, 'unknown');
  await fake.start(P.handoff, idA);
  await until(async () => (await state()).status.vatsim === 'connected', 'reconnect');
  assert.equal(fake.popups, popups);
});

test('pairings survive a restart of the service', async () => {
  app.kill(); await sleep(300); startApp();
  await until(async () => (await state()).status.vatsim === 'connected', 'restart');
  (await phone()).ws.close();
});

test('an impostor with another certificate gets no token', async () => {
  await fake.stop();
  const impostor = new FakeHandoff();
  await impostor.start(P.handoff, await makeCert('MYPC'));
  await until(async () => (await state()).status.handoff === 'certificateChanged', 'rejection');
  assert.equal(impostor.received.length, 0);
  await impostor.stop(); await fake.start(P.handoff, idA);
  await admin('/api/handoff/start'); await admin('/api/handoff/code', { code: '123456' });
  await until(async () => (await state()).status.vatsim === 'connected', 're-paired');
});

test('a revoked pairing stops instead of popping up windows', async () => {
  fake.tokens.clear(); const popups = fake.popups;
  await fake.stop(); await fake.start(P.handoff, idA);
  await until(async () => (await state()).status.handoff === 'notPaired', 'not paired');
  await sleep(3500); assert.equal(fake.popups, popups + 1);
});

test('removing a phone cuts it off at once', async () => {
  const p = new PhoneLink(); await until(() => p.status, 'link');
  await admin('/api/phone/remove', { id: (await state()).phones[0].id });
  await until(() => p.closed, 'cut off');
  assert.equal((await call('GET', '/api/session')).body.paired, false);
});
