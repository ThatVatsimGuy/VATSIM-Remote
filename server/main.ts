import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import qrcode from 'qrcode-generator';
import type { DisconnectRequest, ServerMessage, Status } from '../shared/types.ts';
import { HandoffClient } from './handoff.ts';
import { Store, type Phone } from './store.ts';
import { RelayHost } from './relay.ts';
import { Notifier } from './push.ts';
import { Updater } from './update.ts';
import { HandoffInstaller } from './handoffInstall.ts';
import config from '../config.json';
import pkg from '../package.json';
import setupHtml from './setup.html';
import setupJs from './setup.client.txt';

const env = process.env;
const local = env.LOCALAPPDATA ?? path.join(os.homedir(), '.local', 'share');
const dataDir = env.VR_DATA_DIR ?? path.join(local, 'VATSIM-Remote');
/** Reached by the phone, only through Tailscale Serve. */
const PHONE_PORT = Number(env.VR_PHONE_PORT ?? 48800);
/** Setup page. Never passed to Tailscale, so it opens only on this PC. */
const SETUP_PORT = Number(env.VR_SETUP_PORT ?? 48801);
const HEARTBEAT_MS = 4000;
/** A disconnect based on information older than this is refused, so a delayed press can't fire late. */
const MAX_PRESS_AGE_MS = 20_000;
const COOKIE = '__Host-vatsim-remote';

fs.mkdirSync(dataDir, { recursive: true });
const logFile = path.join(dataDir, 'log.txt');
if (fs.existsSync(logFile) && fs.statSync(logFile).size > 1_000_000) fs.rmSync(logFile);
function log(line: string): void {
  const text = `${new Date().toISOString()}  ${line}`;
  console.log(text);
  try { fs.appendFileSync(logFile, `${text}\n`); } catch { /* logging must never stop the service */ }
}

/** Handoff's own port setting, if the user changed it there. */
function handoffPort(): number {
  if (env.VR_HANDOFF_PORT) return Number(env.VR_HANDOFF_PORT);
  try {
    const port = JSON.parse(fs.readFileSync(path.join(local, 'Handoff', 'wsPort.json'), 'utf8')).Port;
    if (Number.isInteger(port) && port >= 1024 && port <= 65535) return port;
  } catch { /* no override saved */ }
  return 48765;
}

const store = new Store(dataDir);
const handoff = new HandoffClient(store, {
  port: handoffPort, operationTimeoutMs: Number(env.VR_OPERATION_MS ?? 60_000),
  settleMs: Number(env.VR_SETTLE_MS ?? 8000), retryMs: 3000, livenessMs: Number(env.VR_LIVENESS_MS ?? 12_000),
  atc: { learnMs: Number(env.VR_ATC_LEARN_MS ?? 30_000), groupMs: Number(env.VR_ATC_GROUP_MS ?? 8000), blipMs: 10 * 60_000 },
}, log);

/** The only command a phone can give, checked the same way whichever route it came by. */
function phoneCommand(m: unknown): { id: string; error: string } | null {
  const r = m as Partial<DisconnectRequest> | null;
  if (r?.type !== 'disconnect' || typeof r.id !== 'string' || !/^[\w-]{8,64}$/.test(r.id) || typeof r.asOf !== 'number') return null;
  const age = Date.now() - r.asOf;
  const error = age > MAX_PRESS_AGE_MS || age < -1000
    ? 'That press arrived too late and was ignored. Nothing was sent.' : handoff.disconnect(r.id);
  return error ? { id: r.id, error } : null;
}

const relayUrl = (env.VR_RELAY_URL ?? config.relayUrl).replace(/^http/, 'ws').replace(/\/$/, '');
const appUrl = env.VR_APP_URL ?? config.appUrl;
const notifier = new Notifier(store, appUrl || 'https://github.com/ThatVatsimGuy/VATSIM-Remote', log, () => broadcast());
handoff.on('atc', (c) => notifier.announce(c));
/** What one phone sees: the shared status, plus its own alert switch. */
const statusFor = (phoneId: string): Status => ({ ...handoff.status(), alerts: notifier.state(phoneId) });
const relay = new RelayHost(relayUrl && appUrl ? relayUrl : '', store, statusFor, phoneCommand, log, (phone, s) => void notifier.set(phone, s));
const updater = new Updater({ repository: env.VR_REPOSITORY ?? config.repository, updateKey: env.VR_UPDATE_KEY ?? config.updateKey, version: env.VR_VERSION ?? pkg.version, dir: dataDir, log });
const handoffInstaller = new HandoffInstaller(dataDir, log);

// ---------- phone pairing ----------

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const same = (a: string, b: string) => timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)));
let phoneCode: { code: string; expires: number; attempts: number } | null = null;

function newPhoneCode(): void {
  phoneCode = { code: String(randomInt(0, 100_000_000)).padStart(8, '0'), expires: Date.now() + 5 * 60_000, attempts: 0 };
}
function useCode(entered: string): boolean {
  if (!phoneCode || Date.now() > phoneCode.expires) { phoneCode = null; return false; }
  if (same(entered, phoneCode.code)) { phoneCode = null; return true; }
  if (++phoneCode.attempts >= 5) { phoneCode = null; log('Phone pairing code cancelled after 5 wrong tries.'); }
  return false;
}

function cookie(req: http.IncomingMessage): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, v] = part.trim().split('=');
    if (k === COOKIE && v) return v;
  }
  return null;
}

/** Added by Tailscale Serve for people signed in to this tailnet. Serve strips forged copies. */
function tailscaleLogin(req: http.IncomingMessage): string | null {
  if (req.headers['tailscale-funnel-request']) return null; // public internet traffic: never allowed
  const v = req.headers['tailscale-user-login'];
  return typeof v === 'string' && v ? v : null;
}
const phoneHost = (req: http.IncomingMessage) => /^[a-z0-9.-]+\.ts\.net$/i.test(req.headers.host ?? '');

function findPhone(req: http.IncomingMessage): Phone | null {
  const token = cookie(req);
  const login = tailscaleLogin(req);
  if (!token || !login) return null;
  const h = hash(token);
  return store.data.phones.find((p) => p.tokenHash === h && p.login === login) ?? null;
}
const setCookie = (token: string, age: number) =>
  `${COOKIE}=${token}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Strict`;
const YEAR = 34_000_000;

// ---------- HTTP helpers ----------

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json',
};
const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
/** Files are listed once at startup, so a request can never name another file on the PC. */
const files = new Map<string, { body: Buffer; type: string }>();
for (const f of fs.readdirSync(publicDir, { recursive: true, withFileTypes: true })) {
  if (!f.isFile()) continue;
  const full = path.join(f.parentPath, f.name);
  files.set('/' + path.relative(publicDir, full).split(path.sep).join('/'),
    { body: fs.readFileSync(full), type: TYPES[path.extname(f.name)] ?? 'application/octet-stream' });
}

function reply(res: http.ServerResponse, code: number, body: unknown, headers: http.OutgoingHttpHeaders = {}): void {
  const raw = Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', ...headers,
  });
  res.end(raw);
}
async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  let text = '';
  for await (const chunk of req) { text += chunk; if (text.length > 4096) throw new Error('too large'); }
  const v: unknown = JSON.parse(text || '{}');
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('bad body');
  return v as Record<string, unknown>;
}
const jsonPost = (req: http.IncomingMessage, origin: string) =>
  req.method === 'POST' && req.headers.origin === origin && /^application\/json/.test(req.headers['content-type'] ?? '');
const guard = (fn: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>): http.RequestListener =>
  (req, res) => { fn(req, res).catch(() => { if (!res.headersSent) reply(res, 400, { error: 'Bad request.' }); else res.end(); }); };

// ---------- phone server (behind Tailscale Serve) ----------

const phoneServer = http.createServer(guard(async (req, res) => {
  if (!phoneHost(req) || !tailscaleLogin(req)) return reply(res, 403, { error: 'Open this through your private Tailscale address.' });
  const url = (req.url ?? '/').split('?')[0]!;
  const origin = `https://${req.headers.host}`;

  if (url === '/api/session' && req.method === 'GET') {
    const phone = findPhone(req);
    return reply(res, 200, { paired: !!phone }, phone ? { 'Set-Cookie': setCookie(cookie(req)!, YEAR) } : {});
  }
  if (url === '/api/pair' && jsonPost(req, origin)) {
    const { code } = await readBody(req);
    if (typeof code !== 'string' || !useCode(code)) return reply(res, 403, { error: 'Wrong or expired code. Create a new one on the PC setup page.' });
    const token = randomBytes(32).toString('base64url');
    const login = tailscaleLogin(req)!;
    const name = /iPhone/.test(req.headers['user-agent'] ?? '') ? 'iPhone' : 'Browser';
    store.data.phones.push({ id: randomUUID(), name, login, tokenHash: hash(token), pairedAt: new Date().toISOString() });
    store.save();
    log(`Paired a phone (${name}, ${login}).`);
    return reply(res, 200, { paired: true }, { 'Set-Cookie': setCookie(token, YEAR) });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return reply(res, 405, { error: 'Not allowed.' });
  const file = files.get(url === '/' ? '/index.html' : url);
  if (!file) return reply(res, 404, { error: 'Not found.' });
  reply(res, 200, file.body, {
    'Content-Type': file.type, 'Cache-Control': url.startsWith('/assets/') ? 'max-age=31536000, immutable' : 'no-cache',
    'Content-Security-Policy': `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; manifest-src 'self'; worker-src 'self'; connect-src 'self' wss://${req.headers.host}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  });
}));

const sockets = new Map<WebSocket, string>(); // socket -> phone id
const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
const say = (ws: WebSocket, m: ServerMessage) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); };

phoneServer.on('upgrade', (req, socket, head) => {
  const phone = findPhone(req);
  if (!phone || !phoneHost(req) || req.url !== '/ws' || req.headers.origin !== `https://${req.headers.host}`) {
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    sockets.set(ws, phone.id);
    ws.on('close', () => sockets.delete(ws));
    ws.on('error', () => ws.terminate());
    ws.on('message', (raw) => {
      let m: unknown;
      try { m = JSON.parse(raw.toString()); } catch { return; }
      if (!store.data.phones.some((p) => p.id === phone.id)) { ws.close(); return; }
      if ((m as { type?: unknown } | null)?.type === 'alerts') {
        const known = store.data.phones.find((p) => p.id === phone.id);
        if (known) void notifier.set(known, (m as { subscription?: unknown }).subscription ?? null);
        return;
      }
      const failed = phoneCommand(m);
      if (failed) say(ws, { type: 'rejected', id: failed.id, message: failed.error });
    });
    say(ws, statusFor(phone.id));
  });
});
function broadcast(): void { for (const [ws, id] of sockets) say(ws, statusFor(id)); relay.broadcast(); }
handoff.on('change', broadcast);
setInterval(broadcast, HEARTBEAT_MS);

// ---------- setup page (this PC only) ----------

let address: string | null = null;
function findAddress(): void {
  if (env.VR_ADDRESS) { address = env.VR_ADDRESS; return; }
  // Fixed command with no outside input: asks Tailscale for this PC's private name.
  const exe = process.platform === 'win32' ? path.join(env.ProgramFiles ?? 'C:\\Program Files', 'Tailscale', 'tailscale.exe') : 'tailscale';
  execFile(exe, ['status', '--json'], { timeout: 5000, windowsHide: true, maxBuffer: 8e6 }, (e, out) => {
    try { const n = e ? '' : String(JSON.parse(out).Self.DNSName).replace(/\.$/, ''); address = n.endsWith('.ts.net') ? `https://${n}` : null; } catch { address = null; }
  });
}
findAddress();
setInterval(findAddress, 15_000);

const setupServer = http.createServer(guard(async (req, res) => {
  const host = req.headers.host ?? '';
  const viaTailscale = Object.keys(req.headers).some((h) => h.startsWith('tailscale-') || h === 'x-forwarded-for');
  if (viaTailscale || (host !== `127.0.0.1:${SETUP_PORT}` && host !== `localhost:${SETUP_PORT}`)) return reply(res, 403, { error: 'This page opens only on the PC.' });
  if (req.method === 'GET') {
    if (req.url === '/') return reply(res, 200, setupHtml, { 'Content-Type': TYPES['.html'], 'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" });
    if (req.url === '/setup.js') return reply(res, 200, setupJs, { 'Content-Type': TYPES['.js'] });
    if (req.url === '/api/state') {
      if (phoneCode && Date.now() > phoneCode.expires) phoneCode = null;
      let qr: string | null = null;
      if (address) { const q = qrcode(0, 'M'); q.addData(address); q.make(); qr = q.createDataURL(5, 10); }
      const invite = relay.code && `${appUrl}#${relay.code.code}`;
      let relayQr: string | null = null;
      if (invite) { const q = qrcode(0, 'M'); q.addData(invite); q.make(); relayQr = q.createDataURL(8, 24); }
      return reply(res, 200, {
        version: pkg.version,
        relay: { state: relay.state, code: relay.code, joined: relay.joined, qr: relayQr, appUrl },
        relayPhones: store.data.relayPhones.map(({ id, name, pairedAt, tab, seen }) => ({ id, name, pairedAt, tab: !!tab, seen: !!seen })),
        update: { enabled: updater.enabled, available: updater.available, error: updater.error, checked: updater.checked, busy: updater.busy },
        updateAvailable: updater.available?.version ?? '',
        handoffSetup: handoffInstaller.info, installingHandoff: handoffInstaller.busy,
        status: handoff.status(), pairing: handoff.pairing, fingerprint: handoff.certificateFingerprint, address, qr,
        phoneCode: phoneCode && { code: phoneCode.code, expires: phoneCode.expires },
        phones: store.data.phones.map(({ id, name, login, pairedAt }) => ({ id, name, login, pairedAt })),
      });
    }
    return reply(res, 404, { error: 'Not found.' });
  }
  if (!jsonPost(req, `http://${host}`)) return reply(res, 403, { error: 'Not allowed.' });
  const body = await readBody(req);
  try {
    if (req.url === '/api/handoff/start') await handoff.startPairing();
    else if (req.url === '/api/handoff/code') await handoff.submitCode(String(body.code ?? '').replace(/\D/g, ''));
    else if (req.url === '/api/handoff/install') await handoffInstaller.install();
    else if (req.url === '/api/relay/code') await relay.startPairing();
    else if (req.url === '/api/relay/cancel') relay.cancelPairing();
    else if (req.url === '/api/relay/remove') { if (relay.remove(body.id)) log('Removed a paired phone.'); }
    else if (req.url === '/api/update/check') await updater.check();
    else if (req.url === '/api/update/install') {
      if (handoff.status().operation?.phase === 'waiting') throw new Error('Wait for the disconnect to finish first.');
      await updater.install();
    }
    else if (req.url === '/api/phone/code') newPhoneCode();
    else if (req.url === '/api/phone/remove') {
      store.data.phones = store.data.phones.filter((p) => p.id !== body.id);
      store.save();
      for (const [ws, id] of sockets) if (id === body.id) ws.close();
      log('Removed a paired phone.');
    } else return reply(res, 404, { error: 'Not found.' });
    reply(res, 200, { ok: true });
  } catch (e) { reply(res, 409, { error: (e as Error).message }); }
}));

function listen(server: http.Server, port: number): void {
  server.on('error', (e: NodeJS.ErrnoException) => {
    log(e.code === 'EADDRINUSE' ? `Port ${port} is in use. VATSIM Remote is probably already running.` : `Could not start: ${e.message}`);
    process.exit(1);
  });
  server.listen(port, '127.0.0.1'); // this PC only: not visible on the home network
}
listen(phoneServer, PHONE_PORT);
listen(setupServer, SETUP_PORT);
handoff.start();
relay.start().catch((e: Error) => log(`Relay could not start: ${e.message}`));
updater.start();
void handoffInstaller.look();
setInterval(() => void handoffInstaller.look(), 10_000);
log(`VATSIM Remote ${pkg.version} is running. Setup page: http://127.0.0.1:${SETUP_PORT}`);
