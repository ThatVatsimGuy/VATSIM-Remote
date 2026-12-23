import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import type { Frame, RelaySecret, Status } from '../shared/types.ts';
import {
  issueToken, loadIdentity, loginText, newCode, newEphemeral, newIdentity, openSession, pairingKeys,
  roomOf, saveIdentity, seal, sign, TOKEN_DAYS, unseal, type Identity, type Session,
} from '../shared/secure.ts';
import type { RelayPhone, Store } from './store.ts';

/** The QR code. The relay lets go of the pairing room as soon as this PC leaves it. */
const CODE_MS = Number(process.env.VR_CODE_MS ?? 2 * 60_000);
/** Time to tap Share, Add to Home Screen and open the icon. */
const PASS_MS = 9.5 * 60_000;
/** A phone says hello every 20 s while its screen is on. */
const PHONE_SILENCE_MS = 60_000;
const PING_MS = 30_000;

interface Invite { code: string; expires: number; ws: WebSocket; timer: NodeJS.Timeout }
interface Live { phoneId: string; session: Session; heard: number }
export type RelayState = 'off' | 'connecting' | 'online' | 'unreachable';

/**
 * This PC's link to the cloud relay. The PC only ever connects outward, so no port is opened.
 * Every phone message is decrypted and checked here; the relay is not trusted.
 */
export class RelayHost extends EventEmitter<{ change: [] }> {
  state: RelayState = 'off';
  private me: Identity | null = null;
  private room = '';
  private ws: WebSocket | null = null;
  private live = new Map<string, Live>(); // relay connection id -> phone
  private wait = 2000;
  private stopped = false;
  private invite: Invite | null = null;
  private passes = new Map<string, Invite>(); // browser-tab phone id -> pass for its Home Screen app
  /** The latest phone to finish pairing: its first encrypted message has been checked. */
  joined: { name: string; at: number } | null = null;

  constructor(
    private readonly url: string,
    private readonly store: Store,
    private readonly status: (phoneId: string) => Status,
    /** Runs a phone's disconnect request. Returns an error message, or null when it was sent. */
    private readonly onDisconnect: (m: unknown) => { id: string; error: string } | null,
    private readonly log: (s: string) => void,
    private readonly onAlerts: (phone: RelayPhone, subscription: unknown) => void,
  ) { super(); }

  async start(): Promise<void> {
    if (!this.url) return;
    if (!this.store.data.identity) {
      this.store.data.identity = await saveIdentity(await newIdentity(true));
      this.store.save();
    }
    this.me = await loadIdentity(this.store.data.identity);
    this.room = await roomOf(this.me.signPub);
    this.connect();
  }
  stop(): void { this.stopped = true; this.ws?.terminate(); this.cancelPairing(); for (const id of [...this.passes.keys()]) this.dropPass(id); }

  // ---------- the lasting connection ----------

  private connect(): void {
    if (this.stopped) return;
    this.state = 'connecting';
    const ws = new WebSocket(`${this.url}/v1/room/${this.room}?role=pc`, { handshakeTimeout: 10_000, maxPayload: 65_536 });
    this.ws = ws;
    let heard = Date.now();
    const ping = setInterval(() => {
      if (Date.now() - heard > PING_MS * 2.5) return ws.terminate();
      if (ws.readyState === WebSocket.OPEN) ws.send('ping');
    }, PING_MS);
    ws.on('message', (raw) => { heard = Date.now(); this.receive(raw.toString()).catch(() => {}); });
    ws.on('error', () => { /* 'close' always follows */ });
    ws.on('close', () => {
      clearInterval(ping);
      if (this.ws !== ws) return;
      this.ws = null;
      this.live.clear();
      if (this.state === 'online') this.log('Lost the connection to the relay. Trying again.');
      this.state = 'unreachable';
      this.emit('change');
      if (!this.stopped) setTimeout(() => this.connect(), this.wait);
      this.wait = Math.min(this.wait * 2, 60_000);
    });
  }

  private raw(f: Frame): void { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(f)); }

  private async receive(text: string): Promise<void> {
    if (text === 'pong' || !this.me) return;
    const f = JSON.parse(text) as Frame;
    if (f.t === 'challenge') {
      this.raw({ t: 'auth', key: this.me.signPub, signature: await sign(this.me.sign.privateKey, loginText('pc', this.room, String(f.nonce))) });
    } else if (f.t === 'ok') {
      this.state = 'online';
      this.wait = 2000;
      this.log('Connected to the relay.');
      this.emit('change');
    } else if (f.t === 'phone' && !f.online) this.live.delete(f.id);
    else if (f.t === 'msg' && f.from) {
      if (f.k === 'hello') await this.hello(f.from, String(f.key), String(f.d));
      else if (f.k === 'data') await this.data(f.from, f.d);
    }
  }

  private async hello(conn: string, key: string, phoneEph: string): Promise<void> {
    this.live.delete(conn);
    const phone = this.store.data.relayPhones.find((p) => p.sign === key && p.expires > Date.now());
    if (!phone) return this.raw({ t: 'msg', to: conn, k: 'unknown', d: '' });
    const eph = await newEphemeral();
    const session = await openSession({
      role: 'pc', room: this.room, phoneKey: key, phoneEph, pcEph: eph.pub,
      myEph: eph.pair, myDh: this.me!.dh.privateKey, theirEph: phoneEph, theirDh: phone.dh,
    });
    this.raw({ t: 'msg', to: conn, k: 'welcome', d: eph.pub });
    this.live.set(conn, { phoneId: phone.id, session, heard: Date.now() });
    this.say(conn, this.status(phone.id));
  }

  private say(conn: string, m: RelaySecret): void {
    void this.live.get(conn)?.session.send(m, (d) => this.raw({ t: 'msg', to: conn, k: 'data', d })).catch(() => {});
  }

  private async data(conn: string, d: string): Promise<void> {
    const live = this.live.get(conn);
    if (!live) return;
    let m: unknown;
    try { m = await live.session.receive(d); } catch {
      this.live.delete(conn); // altered, repeated or out of order
      this.log('SECURITY: ignored a phone message that failed its check.');
      return;
    }
    const phone = this.store.data.relayPhones.find((p) => p.id === live.phoneId);
    if (!phone) return;
    live.heard = Date.now();
    const type = (m as { type?: unknown } | null)?.type;
    if (type === 'alerts') return this.onAlerts(phone, (m as { subscription?: unknown }).subscription ?? null);
    if (type === 'pass') return this.givePass(conn, phone);
    if (type === 'alive') {
      if (!phone.seen) {
        phone.seen = true;
        this.store.save();
        this.joined = { name: phone.name, at: Date.now() };
        this.log(`${phone.name} is connected.`);
        if (phone.replaces) this.remove(phone.replaces);
        this.emit('change');
      }
      // Renewed only after the phone has proven itself by encrypting this message.
      if (phone.expires - Date.now() < (TOKEN_DAYS - 1) * 86_400_000) {
        phone.expires = Date.now() + TOKEN_DAYS * 86_400_000;
        this.store.save();
        this.say(conn, { type: 'token', ...await issueToken(this.me!, phone.sign) });
      }
      return;
    }
    const failed = this.onDisconnect(m);
    if (failed) this.say(conn, { type: 'rejected', id: failed.id, message: failed.error });
  }

  /** Sent on every change, and every few seconds while a phone is watching. */
  broadcast(): void {
    for (const [conn, l] of this.live) {
      if (Date.now() - l.heard > PHONE_SILENCE_MS) this.live.delete(conn);
      else this.say(conn, this.status(l.phoneId));
    }
  }

  remove(phoneId: unknown): boolean {
    const before = this.store.data.relayPhones.length;
    this.store.data.relayPhones = this.store.data.relayPhones.filter((p) => p.id !== phoneId);
    if (this.store.data.relayPhones.length === before) return false;
    this.store.save();
    this.dropPass(String(phoneId));
    for (const [conn, l] of this.live) if (l.phoneId === phoneId) { this.say(conn, { type: 'removed' }); this.live.delete(conn); }
    return true;
  }

  // ---------- pairing: a separate, short-lived connection ----------

  get code(): { code: string; expires: number } | null {
    return this.invite && { code: this.invite.code, expires: this.invite.expires };
  }
  private close(i: Invite | null | undefined): void {
    if (!i) return;
    clearTimeout(i.timer);
    i.ws.close();
  }
  cancelPairing(): void { this.close(this.invite); this.invite = null; }
  private dropPass(phoneId: string): void { this.close(this.passes.get(phoneId)); this.passes.delete(phoneId); }

  /** The QR code on the PC. */
  async startPairing(): Promise<void> {
    if (!this.me) throw new Error('Remote access is not set up in this version.');
    this.cancelPairing();
    this.joined = null;
    this.invite = await this.offer(CODE_MS, (i) => { if (this.invite === i) this.invite = null; });
    this.emit('change');
  }

  /**
   * iPhones keep Safari and Home Screen apps apart, so a pairing made in Safari can't be seen by
   * the icon. A phone that is already paired may ask for one pass, for its own icon only.
   */
  private async givePass(conn: string, phone: RelayPhone): Promise<void> {
    if (!phone.tab) return;
    this.dropPass(phone.id);
    const pass = await this.offer(PASS_MS, (i) => { if (this.passes.get(phone.id) === i) this.passes.delete(phone.id); }, phone.id);
    if (!this.store.data.relayPhones.includes(phone)) return this.close(pass);
    this.passes.set(phone.id, pass);
    this.say(conn, { type: 'pass', code: pass.code });
  }

  /** Waits in a private relay room for one phone that knows the code. */
  private async offer(ms: number, over: (i: Invite) => void, replaces?: string): Promise<Invite> {
    const code = newCode();
    const { room, key } = await pairingKeys(code);
    const ws = new WebSocket(`${this.url}/v1/pair/${room}?role=pc`, { handshakeTimeout: 10_000, maxPayload: 65_536 });
    await new Promise<void>((resolve, reject) => {
      ws.once('message', () => resolve()); // the relay's "ok"
      ws.on('error', () => {});
      ws.once('close', () => reject(new Error('The relay could not be reached. Check your internet connection and try again.')));
    });
    let used = false;
    let tries = 0;
    const invite: Invite = { code, expires: Date.now() + ms, ws, timer: setTimeout(() => { used = true; ws.close(); }, ms) };
    ws.on('close', () => { used = true; clearTimeout(invite.timer); over(invite); this.emit('change'); });
    ws.on('message', async (raw) => {
      const f = JSON.parse(raw.toString()) as Frame;
      if (used || f.t !== 'msg' || f.k !== 'pair' || !f.from) return;
      const ask = await unseal<{ sign: unknown; dh: unknown; name: unknown; tab: unknown }>(key, 'phone', f.d);
      if (used) return;
      if (!ask || typeof ask.sign !== 'string' || typeof ask.dh !== 'string') { if (++tries >= 5) ws.close(); return; }
      used = true; // single use, whatever happens next
      clearTimeout(invite.timer);
      over(invite);
      const { signPub, dhPub } = this.me!;
      const reply = { sign: signPub, dh: dhPub, token: await issueToken(this.me!, ask.sign) };
      this.store.data.relayPhones = this.store.data.relayPhones.filter((p) => p.sign !== ask.sign);
      this.store.data.relayPhones.push({
        id: randomUUID(), name: ask.name === 'iPhone' ? 'iPhone' : 'Browser', sign: ask.sign, dh: ask.dh,
        pairedAt: new Date().toISOString(), expires: Date.now() + TOKEN_DAYS * 86_400_000,
        ...(replaces ? { replaces } : ask.tab === true ? { tab: true } : {}),
      });
      this.store.save();
      ws.send(JSON.stringify({ t: 'msg', to: f.from, k: 'pair', d: await seal(key, 'pc', reply) } satisfies Frame));
      setTimeout(() => ws.close(), 3000);
      this.emit('change');
    });
    return invite;
  }
}
