import * as webpush from 'web-push';
import type { Controller } from '../shared/types.ts';
import type { Store } from './store.ts';

export interface PushTarget { endpoint: string; keys: { p256dh: string; auth: string } }
/** Any paired phone, whichever way it connects. */
export interface Alertable { id: string; name: string; push?: PushTarget }

/** The phone makers' own notification services. The PC will not send anywhere else. */
const SERVICES = /^(?:[a-z0-9-]+\.)*(?:push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/;

export function readTarget(v: unknown): PushTarget | null {
  const s = v as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  const { p256dh, auth } = s?.keys ?? {};
  if (typeof s?.endpoint !== 'string' || s.endpoint.length > 1000 || typeof p256dh !== 'string' || typeof auth !== 'string') return null;
  if (Buffer.from(p256dh, 'base64url').length !== 65 || Buffer.from(auth, 'base64url').length !== 16) return null;
  try {
    const u = new URL(s.endpoint);
    if (u.protocol !== 'https:' || u.username || !(SERVICES.test(u.hostname) || u.host === process.env.VR_TEST_PUSH_HOST)) return null;
  } catch { return null; }
  return { endpoint: s.endpoint, keys: { p256dh, auth } };
}

/**
 * Sends notifications straight from this PC to the phone's notification service. They are
 * encrypted for that one phone, so Apple or Google can deliver them but not read them.
 */
export class Notifier {
  private readonly problems = new Map<string, string>();
  constructor(private readonly store: Store, private readonly contact: string, private readonly log: (s: string) => void, private readonly changed: () => void) {
    if (!store.data.vapid) { store.data.vapid = webpush.generateVAPIDKeys(); store.save(); }
  }
  get key(): string { return this.store.data.vapid!.publicKey; }
  private phones(): Alertable[] { return [...this.store.data.relayPhones, ...this.store.data.phones]; }

  state(id: string): { key: string; on: boolean; problem: string | null } {
    return { key: this.key, on: !!this.phones().find((p) => p.id === id)?.push, problem: this.problems.get(id) ?? null };
  }

  /** The phone switched alerts on (with its address) or off (null). */
  async set(phone: Alertable, subscription: unknown): Promise<void> {
    this.problems.delete(phone.id);
    if (subscription === null) {
      delete phone.push;
      this.store.save();
      return this.changed();
    }
    const target = readTarget(subscription);
    if (!target) { this.problems.set(phone.id, 'This phone\'s notification service is not supported.'); return this.changed(); }
    // "On" is shown only once a real notification has been accepted for delivery.
    const ok = await this.send(phone, target, { title: 'ATC alerts are on', body: 'You\'ll hear when a controller comes online near your flight.', tag: 'setup' }, 3600);
    if (ok && this.phones().includes(phone)) { phone.push = target; this.store.save(); this.log(`ATC alerts are on for ${phone.name}.`); }
    this.changed();
  }

  announce(c: Controller[]): void {
    const line = (x: Controller) => [x.name === x.callsign ? '' : x.callsign, x.frequency].filter(Boolean).join(', ');
    const message = c.length === 1
      ? { title: `${c[0]!.name} is online`, body: line(c[0]!), tag: c[0]!.callsign }
      : { title: `${c.length} controllers came online`, body: c.slice(0, 4).map((x) => x.name).join(', ') + (c.length > 4 ? ` and ${c.length - 4} more` : ''), tag: 'group' };
    // Old news is not worth delivering, so an unreachable phone gets it for 10 minutes only.
    for (const p of this.phones()) if (p.push) void this.send(p, p.push, message, 600);
  }

  private async send(phone: Alertable, to: PushTarget, message: { title: string; body: string; tag: string }, ttl: number): Promise<boolean> {
    try {
      const { publicKey, privateKey } = this.store.data.vapid!;
      await webpush.sendNotification(to, JSON.stringify(message), { TTL: ttl, urgency: 'high', timeout: 15_000, vapidDetails: { subject: this.contact, publicKey, privateKey } });
      this.problems.delete(phone.id);
      return true;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      this.log(`A notification could not be sent (${code ?? (e as Error).message}).`);
      if (code === 404 || code === 410) { // the phone turned notifications off
        delete phone.push;
        this.store.save();
        this.problems.set(phone.id, 'Notifications were turned off on this phone. Switch alerts on again.');
      } else this.problems.set(phone.id, 'The last alert could not be sent. Check your PC\'s internet connection.');
      this.changed();
      return false;
    }
  }
}
