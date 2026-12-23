import type { Controller } from '../shared/types.ts';

type Raw = Record<string, unknown>;
/** Real control positions only: no ATIS recordings and no observers. */
const POSITION = /_(DEL|GND|TWR|APP|DEP|CTR|FSS)$/;
/** Handoff's own marks for "this station matters to this flight". */
const MARKS = ['isHighlighted', 'isCurrent', 'isNext', 'isLikelyNext', 'isStandbyTuned', 'isPinned'];

export interface AtcOptions {
  /** After joining VATSIM, stations already online are learned quietly for this long. */
  learnMs: number;
  /** Stations that open together are told together. */
  groupMs: number;
  /** A station gone for less than this has not really closed, so it is not news when it returns. */
  blipMs: number;
}

/** Turns Handoff's controller list into "who is online near me" and "who is new". */
export class AtcWatch {
  near: Controller[] = [];
  private readonly known = new Map<string, number>(); // callsign -> last seen
  private since: number | null = null;
  private fresh = new Map<string, Controller>();
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly opt: AtcOptions, private readonly changed: () => void, private readonly announce: (c: Controller[]) => void) {}

  /** Off the network: forget everything. */
  reset(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.known.clear();
    this.fresh.clear();
    this.since = null;
    if (this.near.length) { this.near = []; this.changed(); }
  }

  update(list: unknown): void {
    if (!Array.isArray(list)) return;
    const now = Date.now();
    this.since ??= now;
    const near: Controller[] = [];
    for (const c of list as Raw[]) {
      if (typeof c !== 'object' || c === null || typeof c.callsign !== 'string' || !POSITION.test(c.callsign) || c.callsign.length > 20) continue;
      const seen = this.known.has(c.callsign);
      if (seen) this.known.set(c.callsign, now);
      if (!MARKS.some((k) => c[k] === true)) continue;
      const station: Controller = {
        callsign: c.callsign,
        name: typeof c.stationName === 'string' && c.stationName ? c.stationName.slice(0, 40) : c.callsign,
        // Handoff sends 23725 for 123.725 MHz.
        frequency: typeof c.frequency === 'number' && c.frequency >= 0 && c.frequency < 100_000 ? ((100_000 + Math.round(c.frequency)) / 1000).toFixed(3) : '',
      };
      near.push(station);
      if (this.fresh.has(station.callsign)) this.fresh.set(station.callsign, station); // its name can arrive a little later
      if (seen) continue;
      this.known.set(station.callsign, now);
      if (now - this.since >= this.opt.learnMs) this.fresh.set(station.callsign, station);
    }
    for (const [k, at] of this.known) if (now - at > this.opt.blipMs) this.known.delete(k);
    if (this.fresh.size && !this.timer) this.timer = setTimeout(() => this.tell(), this.opt.groupMs);
    if (JSON.stringify(near) !== JSON.stringify(this.near)) { this.near = near; this.changed(); }
  }

  private tell(): void {
    this.timer = null;
    // Only stations that are still online by now.
    const news = this.near.filter((c) => this.fresh.has(c.callsign));
    this.fresh.clear();
    if (news.length) this.announce(news);
  }
}
