import path from 'node:path';
import { spawn } from 'node:child_process';
import { createPublicKey, verify } from 'node:crypto';
import { downloadVerified, fetchSmall, latestRelease } from './download.ts';

export const INSTALLER = 'VATSIM-Remote-Setup.exe';
export interface Manifest { version: string; file: string; sha256: string; size: number }

export function newer(a: string, b: string): boolean {
  const n = (v: string) => { const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v); return m ? m.slice(1).map(Number) : null; };
  const x = n(a), y = n(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! > y[i]!;
  return false;
}
/** Accepts release details only if they were signed with the project's private update key. */
export function readManifest(text: Buffer, signature: Buffer, updateKey: string): Manifest | null {
  try {
    const key = createPublicKey({ key: Buffer.from(updateKey, 'base64'), format: 'der', type: 'spki' });
    if (!verify(null, text, key, Buffer.from(signature.toString('utf8').trim(), 'base64'))) return null;
    const m = JSON.parse(text.toString('utf8')) as Manifest;
    return m.file === INSTALLER && /^[0-9a-f]{64}$/.test(m.sha256) && /^\d+\.\d+\.\d+$/.test(m.version) ? m : null;
  } catch { return null; }
}

/** Checks GitHub Releases for a newer version. Installing is only ever started from this PC. */
export class Updater {
  available: { version: string; notes: string } | null = null;
  error: string | null = null;
  checked: number | null = null;
  busy = false;
  private found: { manifest: Manifest; url: string } | null = null;

  constructor(private readonly o: { repository: string; updateKey: string; version: string; dir: string; log: (s: string) => void }) {}
  get enabled(): boolean { return !!this.o.repository && !!this.o.updateKey; }

  start(): void {
    if (!this.enabled) return;
    setTimeout(() => void this.check(), 10_000);
    setInterval(() => void this.check(), 12 * 3_600_000);
  }

  async check(): Promise<void> {
    if (!this.enabled || this.busy) return;
    try {
      const r = await latestRelease(this.o.repository);
      this.checked = Date.now();
      this.error = this.found = this.available = null;
      if (!r || !newer(r.tag_name.replace(/^v/, ''), this.o.version)) return;
      const url = (n: string) => { const a = r.assets.find((x) => x.name === n); if (!a) throw new Error(`Version ${r.tag_name} is missing ${n}.`); return a.browser_download_url; };
      const manifest = readManifest(await fetchSmall(url('update.json')), await fetchSmall(url('update.json.sig')), this.o.updateKey);
      if (!manifest || `v${manifest.version}` !== r.tag_name) throw new Error('A new version was found, but its signature is not valid. It will not be installed.');
      this.found = { manifest, url: url(INSTALLER) };
      this.available = { version: manifest.version, notes: r.html_url };
      this.o.log(`Version ${manifest.version} is available.`);
    } catch (e) { this.error = (e as Error).message; this.o.log(`Update check: ${this.error}`); }
  }

  async install(): Promise<void> {
    if (!this.found) throw new Error('No update is ready to install.');
    if (this.busy) throw new Error('The update is already downloading.');
    this.busy = true;
    try {
      const file = path.join(this.o.dir, 'updates', INSTALLER);
      await downloadVerified(this.found.url, this.found.manifest.sha256, file);
      this.o.log(`Installing version ${this.found.manifest.version}.`);
      if (process.platform !== 'win32') return;
      // The installer closes this service, replaces it and starts the new one. Settings are kept.
      spawn(file, ['/S', '/UPDATE'], { detached: true, stdio: 'ignore' }).unref();
    } finally { this.busy = false; }
  }
}
