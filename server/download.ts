import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export interface Asset { name: string; size: number; digest?: string; browser_download_url: string }
export interface Release { tag_name: string; assets: Asset[]; html_url: string }

const HEADERS = { 'User-Agent': 'VATSIM-Remote', Accept: 'application/vnd.github+json' };
const API = process.env.VR_GITHUB_API ?? 'https://api.github.com';

export async function latestRelease(repo: string): Promise<Release | null> {
  const r = await fetch(`${API}/repos/${repo}/releases/latest`, { headers: HEADERS, signal: AbortSignal.timeout(15_000) });
  if (r.status === 404) return null; // nothing published yet
  if (!r.ok) throw new Error(`GitHub answered ${r.status}. Try again later.`);
  return await r.json() as Release;
}
export async function fetchSmall(url: string, max = 20_000): Promise<Buffer> {
  const r = await fetch(url, { headers: { 'User-Agent': 'VATSIM-Remote' }, signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error('A release file could not be downloaded.');
  const b = Buffer.from(await r.arrayBuffer());
  if (b.length > max) throw new Error('A release file has an unexpected size.');
  return b;
}
/** Saves a file only if it matches its expected SHA-256. Nothing unverified is left on disk. */
export async function downloadVerified(url: string, sha256: string, file: string, max = 300e6): Promise<void> {
  const r = await fetch(url, { headers: { 'User-Agent': 'VATSIM-Remote' }, signal: AbortSignal.timeout(10 * 60_000) });
  if (!r.ok || !r.body) throw new Error('The download failed. Try again.');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const part = `${file}.part`;
  const hash = createHash('sha256');
  const out = fs.openSync(part, 'w');
  let size = 0;
  try {
    for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > max) throw new Error('The download is larger than expected.');
      hash.update(chunk);
      fs.writeSync(out, chunk);
    }
    if (hash.digest('hex') !== sha256.toLowerCase()) throw new Error('The download did not match its checksum and was deleted.');
  } catch (e) { fs.closeSync(out); fs.rmSync(part, { force: true }); throw e; }
  fs.closeSync(out);
  fs.renameSync(part, file);
}
