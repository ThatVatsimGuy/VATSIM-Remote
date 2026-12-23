import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { SavedIdentity } from '../shared/secure.ts';
import type { PushTarget } from './push.ts';

export interface Phone { id: string; name: string; login: string; tokenHash: string; pairedAt: string; push?: PushTarget }
/** A phone paired through the cloud relay, known by its public keys. */
export interface RelayPhone { id: string; name: string; sign: string; dh: string; pairedAt: string; expires: number;
  /** Paired in a browser tab, so it may ask for a one-time pass for its own Home Screen app. */
  tab?: boolean;
  /** The tab this Home Screen app takes over from, once it has really connected. */
  replaces?: string;
  /** Has completed an encrypted connection at least once. */
  seen?: boolean;
  /** Where to send ATC alerts, when they are on. */
  push?: PushTarget;
}
export interface Data {
  deviceId: string;
  handoff: { certificatePem: string; token: string } | null;
  phones: Phone[];
  relayPhones: RelayPhone[];
  /** This PC's own keys for the relay. */
  identity: SavedIdentity | null;
  /** This PC's key for sending notifications. */
  vapid: { publicKey: string; privateKey: string } | null;
}

/** Settings kept in the Windows user's private profile folder. No VATSIM login is ever stored. */
export class Store {
  readonly data: Data;
  private readonly file: string;

  constructor(dir: string) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'settings.json');
    this.data = this.load();
    this.save();
  }

  private empty(): Data {
    return { deviceId: randomUUID(), handoff: null, phones: [], relayPhones: [], identity: null, vapid: null };
  }

  private load(): Data {
    if (!fs.existsSync(this.file)) return this.empty();
    try {
      const d = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Data;
      // Settings from version 1.x are kept and simply gain the newer fields.
      if (typeof d.deviceId === 'string' && Array.isArray(d.phones)) return { ...this.empty(), ...d };
      throw new Error('unexpected contents');
    } catch (e) {
      // Fail closed: a damaged file means pairing again, never open access.
      fs.renameSync(this.file, `${this.file}.damaged-${Date.now()}`);
      console.error(`Settings file was damaged (${(e as Error).message}). Pair again.`);
      return this.empty();
    }
  }

  save(): void {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}
