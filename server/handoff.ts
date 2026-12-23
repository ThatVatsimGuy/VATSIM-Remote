import { EventEmitter } from 'node:events';
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import tls from 'node:tls';
import WebSocket from 'ws';
import type { Controller, HandoffState, Operation, Status } from '../shared/types.ts';
import type { Store } from './store.ts';
import { AtcWatch, type AtcOptions } from './atc.ts';

/** First Handoff release with disconnectNetwork (docs/protocol.md, 0.8.0). */
const MIN_VERSION = [0, 8, 0] as const;

/** SHA-256 of the certificate's public key, the same fingerprint Handoff itself computes. */
export function fingerprint(cert: X509Certificate): string {
  const key = cert.publicKey.export({ type: 'pkcs1', format: 'der' });
  return createHash('sha256').update(key).digest('hex').toUpperCase().match(/../g)!.join(':');
}

export function supportsDisconnect(version: string | null): boolean {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version ?? '');
  if (!m) return false;
  for (let i = 0; i < 3; i++) {
    const diff = Number(m[i + 1]) - MIN_VERSION[i]!;
    if (diff !== 0) return diff > 0;
  }
  return true;
}

export interface HandoffOptions {
  port: () => number;
  operationTimeoutMs: number;
  /** After Handoff reports success, how long to wait for the callsign to clear too. */
  settleMs: number;
  retryMs: number;
  livenessMs: number;
  atc: AtcOptions;
}

type Msg = Record<string, unknown>;
export type PairingStep = 'idle' | 'enterCode';

/**
 * Talks to the Handoff plugin on this PC, over the protocol in its docs/protocol.md.
 * Only three of its commands are ever sent: authenticate, ping
 * and disconnectNetwork.
 */
export class HandoffClient extends EventEmitter<{ change: []; atc: [Controller[]] }> {
  state: HandoffState;
  pairing: PairingStep = 'idle';
  private ws: WebSocket | null = null;
  private authenticated = false;
  private candidatePem: string | null = null;
  private onAuth: ((m: Msg) => void) | null = null;
  private retry: NodeJS.Timeout | null = null;
  private lastSeen = 0;
  private lastUpdate: number | null = null;
  private callsign: string | null | undefined; // undefined = Handoff has not told us yet
  private pluginVersion: string | null = null;
  private operation: Operation | null = null;
  private handoffOpId: string | null = null;
  private handoffSaidDone = false;
  private opTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private readonly live: NodeJS.Timeout;
  private readonly atc: AtcWatch;

  constructor(private readonly store: Store, private readonly opt: HandoffOptions, private readonly log: (s: string) => void) {
    super();
    this.state = store.data.handoff ? 'offline' : 'notPaired';
    this.atc = new AtcWatch(opt.atc, () => this.emit('change'), (c) => this.emit('atc', c));
    this.live = setInterval(() => this.checkAlive(), Math.max(200, opt.livenessMs / 3));
  }

  start(): void { if (this.store.data.handoff) this.connect(); }

  stop(): void {
    this.stopped = true;
    clearInterval(this.live);
    if (this.retry) clearTimeout(this.retry);
    this.ws?.terminate();
  }

  status(): Status {
    const online = this.state === 'online';
    return {
      type: 'status', serverTime: Date.now(), handoff: this.state,
      vatsim: !online || this.callsign === undefined ? 'unknown' : this.callsign === null ? 'disconnected' : 'connected',
      callsign: online ? this.callsign ?? null : null,
      pluginVersion: this.pluginVersion, supported: supportsDisconnect(this.pluginVersion),
      lastHandoffUpdate: this.lastUpdate, operation: this.operation,
      atc: online && this.callsign ? this.atc.near.slice(0, 12) : [],
    };
  }

  // ---------- connection ----------

  private open(pem: string): WebSocket {
    const pinned = new X509Certificate(pem);
    const expected = fingerprint(pinned);
    // Full verification stays on: the only certificate trusted here is the one saved at pairing.
    return new WebSocket(`wss://127.0.0.1:${this.opt.port()}/`, {
      ca: [pem], rejectUnauthorized: true, handshakeTimeout: 5000, maxPayload: 32 * 1024 * 1024,
      perMessageDeflate: false,
      checkServerIdentity: (_host: string, peer: tls.PeerCertificate) =>
        fingerprint(new X509Certificate(peer.raw)) === expected ? undefined : new Error('Certificate does not match'),
    } as object);
  }

  private connect(): void {
    const saved = this.store.data.handoff;
    if (!saved || this.stopped) return;
    this.attach(this.open(saved.certificatePem), { token: saved.token }, (m) => {
      if (m.success === true) return;
      // Do not retry: every refused login makes Handoff pop up a pairing window on the PC.
      this.log('Handoff no longer recognises this PC service. Pair again on the setup page.');
      this.store.data.handoff = null;
      this.store.save();
      this.state = 'notPaired';
      this.ws?.close();
    });
  }

  private attach(ws: WebSocket, credentials: Msg, onAuth: (m: Msg) => void): void {
    this.dropSocket();
    this.ws = ws;
    this.onAuth = onAuth;
    ws.on('open', () => {
      this.lastSeen = Date.now();
      this.send({ type: 'authenticate', ...credentials, deviceId: this.store.data.deviceId });
    });
    ws.on('message', (raw) => { if (this.ws === ws) this.receive(raw.toString()); });
    ws.on('error', (e: NodeJS.ErrnoException) => {
      if (this.ws !== ws) return;
      const tlsProblem = /SELF_SIGNED|CERT|UNABLE_TO_VERIFY|does not match/i.test(`${e.code ?? ''} ${e.message}`);
      if (tlsProblem) {
        this.log('SECURITY: the certificate on the Handoff port is not the paired one. Refusing to connect.');
        this.state = 'certificateChanged';
      }
    });
    ws.on('close', () => { if (this.ws === ws) this.closed(); });
  }

  private dropSocket(): void {
    const old = this.ws;
    this.ws = null;
    this.authenticated = false;
    if (old) { old.on('error', () => {}); old.terminate(); }
  }

  private closed(): void {
    const wasOnline = this.state === 'online';
    this.ws = null;
    this.authenticated = false;
    this.pairing = 'idle';
    this.callsign = undefined;
    this.atc.reset();
    if (wasOnline) { this.state = 'offline'; this.log('Lost the connection to Handoff (vPilot closed?).'); }
    if (this.operation?.phase === 'waiting') {
      this.finish('unconfirmed', 'The link to vPilot dropped before it confirmed. Check the status before assuming you are offline.');
    }
    // Pairing was abandoned half way: go back to the pairing that already works.
    if (this.state === 'notPaired' && this.store.data.handoff) this.state = 'offline';
    if (this.state === 'offline' && !this.stopped) {
      if (this.retry) clearTimeout(this.retry);
      this.retry = setTimeout(() => this.connect(), this.opt.retryMs);
    }
    this.emit('change');
  }

  private checkAlive(): void {
    if (!this.authenticated || !this.ws) return;
    if (Date.now() - this.lastSeen > this.opt.livenessMs) { this.log('Handoff stopped responding.'); this.ws.terminate(); return; }
    this.send({ type: 'ping', clientTimestamp: Date.now() });
  }

  private send(m: Msg): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(m));
    return true;
  }

  // ---------- incoming messages: anything malformed is ignored, never guessed at ----------

  private receive(raw: string): void {
    let m: Msg;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return;
      m = parsed as Msg;
    } catch { return; }
    this.lastSeen = Date.now();

    if (m.type === 'authResult') {
      if (typeof m.success !== 'boolean') return;
      this.onAuth?.(m);
      if (m.success) { this.authenticated = true; this.pairing = 'idle'; this.state = 'online'; this.log('Connected to Handoff.'); }
      this.emit('change');
      return;
    }
    if (!this.authenticated) return;
    this.lastUpdate = Date.now();

    switch (m.type) {
      case 'flightPlan': {
        const c = m.vatsimCallsign;
        if (c !== null && typeof c !== 'string') return;
        if (c === this.callsign) return;
        this.callsign = c;
        if (c === null) this.atc.reset();
        // A new VATSIM session makes the previous disconnect result out of date.
        if (c !== null && this.operation && this.operation.phase !== 'waiting') this.operation = null;
        this.settle();
        this.emit('change');
        return;
      }
      case 'controllers':
        if (typeof this.callsign === 'string') this.atc.update(m.controllers);
        return;
      case 'subsystemStatus':
        if (typeof m.pluginVersion !== 'string' || m.pluginVersion === this.pluginVersion) return;
        this.pluginVersion = m.pluginVersion;
        this.emit('change');
        return;
      case 'operationProgress':
        if (m.operationId !== this.handoffOpId || this.operation?.phase !== 'waiting') return;
        if (typeof m.finished !== 'boolean') return;
        if (!m.finished) { this.armTimeout(); return; }
        if (m.success !== true) {
          this.finish('failed', typeof m.status === 'string' ? m.status.slice(0, 200) : 'vPilot reported a failure.');
          return;
        }
        this.handoffSaidDone = true;
        this.armTimeout(this.opt.settleMs);
        this.settle();
    }
  }

  // ---------- disconnect ----------

  /** Returns an error message, or null when the command was sent (watch `operation`). */
  disconnect(id: string): string | null {
    if (this.operation?.id === id) return null; // the same press delivered twice
    if (this.operation?.phase === 'waiting') return 'A disconnect is already in progress.';
    if (this.state !== 'online') return 'vPilot is not reachable on the PC. Nothing was sent.';
    if (!supportsDisconnect(this.pluginVersion)) return 'Handoff on the PC is too old. Version 0.8.0 or newer is needed.';
    if (typeof this.callsign !== 'string') return 'vPilot is not connected to VATSIM. Nothing was sent.';

    this.handoffOpId = randomUUID();
    this.handoffSaidDone = false;
    if (!this.send({ type: 'disconnectNetwork', operationId: this.handoffOpId })) return 'vPilot is not reachable on the PC. Nothing was sent.';
    this.log(`Disconnect requested for ${this.callsign}.`);
    this.operation = { id, phase: 'waiting', callsign: this.callsign, message: 'Waiting for vPilot to confirm.' };
    this.armTimeout();
    this.emit('change');
    return null;
  }

  /** Confirmed needs both: Handoff's success for our own request, and no live callsign. */
  private settle(): void {
    if (this.operation?.phase === 'waiting' && this.handoffSaidDone && this.callsign === null) {
      this.finish('confirmed', 'vPilot confirmed it has left the VATSIM network.');
    }
  }

  private armTimeout(ms = this.opt.operationTimeoutMs): void {
    if (this.opTimer) clearTimeout(this.opTimer);
    this.opTimer = setTimeout(() => this.finish('unconfirmed', this.handoffSaidDone
      ? 'Handoff reported success, but vPilot still shows a callsign. You may still be connected.'
      : 'vPilot did not confirm in time. You may still be connected.'), ms);
  }

  private finish(phase: 'confirmed' | 'failed' | 'unconfirmed', message: string): void {
    if (this.opTimer) clearTimeout(this.opTimer);
    this.opTimer = null;
    this.handoffOpId = null;
    if (!this.operation) return;
    this.operation = { ...this.operation, phase, message };
    this.log(`Disconnect ${phase}: ${message}`);
    this.emit('change');
  }

  // ---------- pairing (setup page on the PC only) ----------

  async startPairing(): Promise<void> {
    if (this.operation?.phase === 'waiting') throw new Error('Wait for the disconnect to finish first.');
    const pem = await this.readCertificate();
    if (this.retry) clearTimeout(this.retry);
    this.candidatePem = pem;
    this.state = 'notPaired';
    this.callsign = undefined;
    await new Promise<void>((resolve, reject) => {
      const ws = this.open(pem);
      const timer = setTimeout(() => { ws.terminate(); reject(new Error('Handoff did not answer.')); }, 8000);
      ws.once('close', () => { clearTimeout(timer); reject(new Error('Handoff closed the connection.')); });
      // An empty authenticate asks Handoff to show its pairing code window.
      this.attach(ws, {}, () => { clearTimeout(timer); this.pairing = 'enterCode'; resolve(); });
    });
    this.emit('change');
  }

  submitCode(code: string): Promise<void> {
    if (this.pairing !== 'enterCode' || !this.candidatePem) return Promise.reject(new Error('Press "Pair with Handoff" first.'));
    const pem = this.candidatePem;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Handoff did not answer.')), 8000);
      this.onAuth = (m) => {
        clearTimeout(timer);
        if (m.success === true && typeof m.token === 'string' && m.token) {
          this.store.data.handoff = { certificatePem: pem, token: m.token };
          this.store.save();
          resolve();
        } else reject(new Error('Wrong or expired code. Press "Pair with Handoff" for a new one.'));
      };
      if (!this.send({ type: 'authenticate', pairingCode: code, deviceId: this.store.data.deviceId })) {
        clearTimeout(timer);
        reject(new Error('Handoff closed the connection. Start pairing again.'));
      }
    });
  }

  /**
   * First contact only. Handoff's certificate is self-signed, so (like SSH) its identity is
   * recorded once, over loopback, then proven by the code read from Handoff's own window.
   * This socket fetches the certificate and closes; no data or token is ever sent on it.
   */
  private readCertificate(): Promise<string> {
    return new Promise((resolve, reject) => {
      const s = tls.connect({ host: '127.0.0.1', port: this.opt.port(), rejectUnauthorized: false, timeout: 5000 });
      s.once('secureConnect', () => {
        const raw = s.getPeerCertificate().raw;
        s.destroy();
        if (raw) resolve(new X509Certificate(raw).toString()); else reject(new Error('Handoff sent no certificate.'));
      });
      s.once('timeout', () => s.destroy(new Error('timeout')));
      s.once('error', () => reject(new Error('Handoff is not running. Start vPilot, then try again.')));
    });
  }

  get certificateFingerprint(): string | null {
    const pem = this.store.data.handoff?.certificatePem;
    return pem ? fingerprint(new X509Certificate(pem)) : null;
  }
}
