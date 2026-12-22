/**
 * VATSIM Remote relay, for Cloudflare Workers.
 *
 * Passes encrypted messages between one PC and its paired phones. It checks who may connect,
 * but holds no keys, stores no messages and has no command of its own: it cannot disconnect
 * anyone. Each PC gets its own Durable Object ("room").
 */
import { DurableObject } from 'cloudflare:workers';
import { loginText, readToken, roomOf, verify } from '../../shared/secure.ts';
import type { Frame } from '../../shared/types.ts';

interface Env {
  ROOMS: DurableObjectNamespace<Room>;
  /** Web addresses allowed to host the iPhone app, comma separated. */
  APP_ORIGINS: string;
  CONNECT_LIMIT?: { limit(o: { key: string }): Promise<{ success: boolean }> };
}
type Role = 'pc' | 'phone';
interface Seat { role: Role; pairing: boolean; room: string; id: string; nonce: string; ok: boolean; since: number; expires: number; windowStart: number; count: number }

const LOGIN_MS = 10_000;
const PAIRING_MS = 10 * 60_000;
const MAX_FRAME = 16_384;
const MAX_PHONES = 10;
const MAX_WAITING = 20;
const MESSAGES_PER_10S = 60;

export default {
  async fetch(req, env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/health') return Response.json({ service: 'vatsim-remote-relay', protocol: 1 });
    const m = /^\/v1\/(room|pair)\/([0-9a-f]{32})$/.exec(url.pathname);
    const role = url.searchParams.get('role');
    if (!m || (role !== 'pc' && role !== 'phone')) return new Response('Not found', { status: 404 });
    if (req.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('WebSocket only', { status: 426 });
    // Browsers always say which site a page came from. The PC service sends no Origin.
    const origin = req.headers.get('Origin');
    const allowed = env.APP_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
    if (role === 'phone' ? !origin || !allowed.includes(origin) : origin !== null) return new Response('Forbidden', { status: 403 });
    if (env.CONNECT_LIMIT && !(await env.CONNECT_LIMIT.limit({ key: req.headers.get('CF-Connecting-IP') ?? 'none' })).success) {
      return new Response('Too many attempts', { status: 429 });
    }
    return env.ROOMS.get(env.ROOMS.idFromName(`${m[1]}/${m[2]}`)).fetch(req);
  },
} satisfies ExportedHandler<Env>;

export class Room extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Answered without waking the object, so an idle PC costs almost nothing.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  private seats(): [WebSocket, Seat][] {
    return this.ctx.getWebSockets().filter((w) => w.readyState === WebSocket.OPEN).map((w) => [w, w.deserializeAttachment() as Seat]);
  }
  private find(role: Role, id?: string): WebSocket | null {
    return this.seats().find(([, s]) => s.ok && s.role === role && (!id || s.id === id))?.[0] ?? null;
  }
  private send(ws: WebSocket | null, f: Frame): void { try { ws?.send(JSON.stringify(f)); } catch { /* it just left */ } }

  override async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const [, , kind, room] = url.pathname.split('/') as [string, string, string, string];
    const role = url.searchParams.get('role') as Role;
    const pairing = kind === 'pair';
    const seats = this.seats();
    if (seats.filter(([, s]) => !s.ok).length >= MAX_WAITING) return new Response('Busy', { status: 429 });
    // A pairing room is for exactly one PC and one phone, and the PC must be there first.
    if (pairing && (role === 'pc' ? seats.length > 0 : !this.find('pc') || !!this.find('phone'))) return new Response('Not available', { status: 409 });

    const { 0: client, 1: server } = new WebSocketPair();
    const now = Date.now();
    const seat: Seat = { role, pairing, room, id: crypto.randomUUID(), nonce: crypto.randomUUID() + crypto.randomUUID(), ok: pairing, since: now, expires: now + PAIRING_MS, windowStart: now, count: 0 };
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(seat);
    if (pairing) {
      this.send(server, { t: 'ok' });
      if (role === 'phone') this.send(this.find('pc'), { t: 'phone', id: seat.id, online: true });
      if (role === 'pc') await this.ctx.storage.setAlarm(now + PAIRING_MS);
    } else {
      this.send(server, { t: 'challenge', nonce: seat.nonce });
      if (await this.ctx.storage.getAlarm() === null) await this.ctx.storage.setAlarm(now + LOGIN_MS);
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const seat = ws.deserializeAttachment() as Seat;
    const now = Date.now();
    if (typeof raw !== 'string' || raw.length > MAX_FRAME) return ws.close(1009, 'too large');
    if (now - seat.windowStart > 10_000) { seat.windowStart = now; seat.count = 0; }
    if (++seat.count > MESSAGES_PER_10S * (seat.role === 'pc' ? MAX_PHONES : 1)) return ws.close(1008, 'too fast');
    ws.serializeAttachment(seat);
    if (seat.ok && seat.role === 'phone' && now > seat.expires) return ws.close(4001, 'expired');

    let f: Frame;
    try { f = JSON.parse(raw) as Frame; } catch { return ws.close(1007, 'bad message'); }
    if (!seat.ok) return this.login(ws, seat, f);
    if (f?.t !== 'msg' || typeof f.d !== 'string' || !['hello', 'welcome', 'data', 'unknown', 'pair'].includes(f.k)) return;
    const out: Frame = { t: 'msg', k: f.k, d: f.d, ...(typeof f.key === 'string' ? { key: f.key } : {}) };
    if (seat.role === 'phone') this.send(this.find('pc'), { ...out, from: seat.id });
    else if (typeof f.to === 'string') this.send(this.find('phone', f.to), out);
  }

  /** Each side signs a one-time number, so a recorded login is useless. */
  private async login(ws: WebSocket, seat: Seat, f: Frame): Promise<void> {
    const refuse = (code: number, why: string) => ws.close(code, why);
    if (f?.t !== 'auth' || typeof f.key !== 'string' || typeof f.signature !== 'string') return refuse(4003, 'refused');
    // `key` is always the PC's public key. It must match the room's own name.
    if (await roomOf(f.key).catch(() => '') !== seat.room) return refuse(4003, 'refused');
    if (seat.role === 'pc') {
      if (!await verify(f.key, f.signature, loginText('pc', seat.room, seat.nonce))) return refuse(4003, 'refused');
      for (const [other, s] of this.seats()) if (other !== ws && s.ok && s.role === 'pc') other.close(4002, 'replaced');
    } else {
      const token = f.token && typeof f.token.payload === 'string' && typeof f.token.signature === 'string'
        ? await readToken(f.token, f.key, seat.room).catch(() => null) : null;
      if (!token) return refuse(4001, 'expired');
      if (!await verify(token.key, f.signature, loginText('phone', seat.room, seat.nonce))) return refuse(4003, 'refused');
      if (this.seats().filter(([, s]) => s.ok && s.role === 'phone').length >= MAX_PHONES) return refuse(1013, 'full');
      seat.expires = token.exp;
    }
    seat.ok = true;
    ws.serializeAttachment(seat);
    this.send(ws, { t: 'ok' });
    if (seat.role === 'pc') for (const [w, s] of this.seats()) { if (s.ok && s.role === 'phone') this.send(w, { t: 'pc', online: true }); }
    else this.send(ws, { t: 'pc', online: this.find('pc') !== null });
  }

  override async webSocketClose(ws: WebSocket, code: number): Promise<void> { this.left(ws); try { ws.close(code === 1005 || code === 1006 ? 1000 : code); } catch { /* already closed */ } }
  override async webSocketError(ws: WebSocket): Promise<void> { this.left(ws); }
  private left(ws: WebSocket): void {
    const gone = ws.deserializeAttachment() as Seat;
    if (!gone.ok) return;
    if (gone.role === 'phone') this.send(this.find('pc'), { t: 'phone', id: gone.id, online: false });
    // Not when a newer connection from the same PC has already taken over.
    else if (!this.seats().some(([w, s]) => w !== ws && s.ok && s.role === 'pc')) {
      for (const [w, s] of this.seats()) if (s.ok && s.role === 'phone') this.send(w, { t: 'pc', online: false });
    }
  }

  override async alarm(): Promise<void> {
    const now = Date.now();
    let waiting = false;
    for (const [ws, s] of this.seats()) {
      if (s.pairing ? now >= s.expires - 1000 : !s.ok && now - s.since >= LOGIN_MS) ws.close(4001, 'expired');
      else if (!s.ok) waiting = true;
    }
    if (waiting) await this.ctx.storage.setAlarm(now + LOGIN_MS);
  }
}
