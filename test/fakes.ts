/**
 * TEST ONLY. Stand-ins for the two things that exist only on a real PC:
 *  - FakeHandoff follows the behaviour of the Handoff 0.11.0 source (login, pairing, event order).
 *  - serve() imitates Tailscale Serve: HTTPS outside, plain HTTP to the companion inside.
 * Nothing in the app imports this file.
 */
import https from 'node:https';
import http from 'node:http';
import { randomBytes, X509Certificate } from 'node:crypto';
import { generate } from 'selfsigned';
import { WebSocketServer, WebSocket } from 'ws';

export async function makeCert(cn: string) {
  const c = await generate([{ name: 'commonName', value: cn }], { keySize: 2048 } as never);
  return { cert: c.cert, key: c.private };
}
export type Mode = 'normal' | 'fail' | 'silent' | 'lies' | 'dropsLink';

export class FakeHandoff {
  code: string | null = null;
  popups = 0;
  tokens = new Set<string>();
  callsign: string | null = 'BAW123';
  mode: Mode = 'normal';
  version = '0.11.0';
  delay = 150;
  received: Record<string, unknown>[] = [];
  private authed = new Set<WebSocket>();
  private server: https.Server | null = null;

  async start(port: number, id: { cert: string; key: string }) {
    this.server = https.createServer(id);
    const wss = new WebSocketServer({ server: this.server });
    wss.on('connection', (ws) => {
      ws.on('message', (raw) => this.onMessage(ws, JSON.parse(raw.toString())));
      ws.on('close', () => this.authed.delete(ws));
    });
    await new Promise<void>((r) => this.server!.listen(port, '127.0.0.1', r));
  }
  async stop() {
    for (const ws of this.authed) ws.terminate();
    this.server?.closeAllConnections();
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
    this.server = null;
  }
  cast(m: unknown) { for (const ws of this.authed) ws.send(JSON.stringify(m)); }
  flightPlan() { return { type: 'flightPlan', simbriefCallsign: null, vatsimCallsign: this.callsign, vatsimOrigin: null, vatsimDestination: null, originMismatch: false, vatsimCidMismatch: false }; }
  /** One of Handoff's once-a-second controller lists. */
  controllers(list: [callsign: string, name: string | null, near: boolean][]) {
    this.cast({ type: 'controllers', debug: null, controllers: list.map(([callsign, stationName, near]) => ({ callsign, stationName, frequency: 23725, isHighlighted: near, isCurrent: false, isPinned: false })) });
  }
  setCallsign(c: string | null) { this.callsign = c; this.cast(this.flightPlan()); }

  private onMessage(ws: WebSocket, m: Record<string, unknown>) {
    this.received.push(m);
    const send = (o: unknown) => ws.send(JSON.stringify(o));
    const popup = () => { this.popups++; this.code ??= '123456'; send({ type: 'authResult', success: false, reason: 'pairingRequired' }); };
    if (m.type === 'authenticate') {
      const ok = (extra = {}) => {
        this.authed.add(ws);
        send({ type: 'authResult', success: true, ...extra });
        send({ type: 'controllers', debug: null, controllers: [] });
        send(this.flightPlan());
        send({ type: 'subsystemStatus', pluginVersion: this.version });
      };
      if (m.token) return this.tokens.has(m.token as string) ? ok() : popup();
      if (m.pairingCode) {
        if (m.pairingCode !== this.code) return send({ type: 'authResult', success: false, reason: 'invalidCode' });
        this.code = null;
        const token = randomBytes(32).toString('base64');
        this.tokens.add(token);
        return ok({ token, simbriefUserId: null, simbriefUsername: null });
      }
      return popup();
    }
    if (!this.authed.has(ws)) return;
    if (m.type === 'ping') return send({ type: 'pong', clientTimestamp: m.clientTimestamp, serverTimestamp: Date.now() });
    if (m.type === 'disconnectNetwork') {
      const operationId = m.operationId;
      const step = (status: string, finished: boolean, success: boolean) => this.cast({ type: 'operationProgress', operationId, status, finished, success });
      step('Disconnecting from VATSIM...', false, true);
      setTimeout(() => {
        if (this.mode === 'silent') return;
        if (this.mode === 'dropsLink') return void ws.terminate();
        if (this.mode === 'fail') return step("Couldn't disconnect: test failure", true, false);
        // Someone else's operation must never be mistaken for ours.
        this.cast({ type: 'operationProgress', operationId: 'other-1', status: 'done', finished: true, success: true });
        step('Disconnected from VATSIM.', true, true); // the real plugin sends this before the callsign clears
        if (this.mode !== 'lies') setTimeout(() => this.setCallsign(null), 60);
      }, this.delay);
    }
  }
}

export const LOGIN = 'pilot@example.com';
export function serve(port: number, target: number, id: { cert: string; key: string }, login: { value: string | null }) {
  const headers = (h: http.IncomingHttpHeaders) => {
    const out: http.OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(h)) if (!k.startsWith('tailscale-')) out[k] = v;
    out['x-forwarded-for'] = '100.64.0.2';
    if (login.value) out['tailscale-user-login'] = login.value;
    return out;
  };
  const s = https.createServer(id, (req, res) => {
    const up = http.request({ host: '127.0.0.1', port: target, path: req.url, method: req.method, headers: headers(req.headers) }, (r) => { res.writeHead(r.statusCode!, r.headers); r.pipe(res); });
    up.on('error', () => { res.writeHead(502); res.end(); });
    req.pipe(up);
  });
  s.on('upgrade', (req, sock, head) => {
    const up = http.request({ host: '127.0.0.1', port: target, path: req.url, headers: headers(req.headers) });
    up.on('upgrade', (r, usock, uhead) => {
      sock.write('HTTP/1.1 101 Switching Protocols\r\n' + Object.entries(r.headers).map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n\r\n');
      sock.write(uhead); usock.write(head); usock.pipe(sock); sock.pipe(usock);
      const end = () => { sock.destroy(); usock.destroy(); };
      sock.on('error', end).on('close', end); usock.on('error', end).on('close', end);
    });
    up.on('response', (r) => sock.end(`HTTP/1.1 ${r.statusCode} x\r\nConnection: close\r\n\r\n`));
    up.on('error', () => sock.destroy());
    up.end();
  });
  return new Promise<https.Server>((r) => s.listen(port, '127.0.0.1', () => r(s)));
}
export const pem = (c: string) => new X509Certificate(c);
