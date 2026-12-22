import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { downloadVerified, latestRelease } from './download.ts';

const run = promisify(execFile);
const system = (exe: string) => path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', exe);
export interface HandoffSetup { vpilot: boolean; installed: boolean; running: boolean }

/** Installs the Handoff plugin from its own official releases, when asked on the setup page. */
export class HandoffInstaller {
  info: HandoffSetup | null = null;
  busy = false;
  constructor(private readonly dir: string, private readonly log: (s: string) => void) {}

  async look(): Promise<HandoffSetup | null> {
    if (process.platform !== 'win32') return null;
    let folder: string | null = null;
    try {
      const { stdout } = await run(system('reg.exe'), ['query', 'HKCU\\Software\\vPilot', '/v', 'Install_Dir'], { windowsHide: true });
      folder = /Install_Dir\s+REG_\w+\s+(.+?)\s*$/m.exec(stdout)?.[1] ?? null;
    } catch { /* vPilot has never been installed */ }
    let running = false;
    try { running = /vPilot\.exe/i.test((await run(system('tasklist.exe'), ['/FI', 'IMAGENAME eq vPilot.exe', '/NH'], { windowsHide: true })).stdout); } catch { /* unknown */ }
    return (this.info = { vpilot: !!folder, installed: !!folder && fs.existsSync(path.join(folder, 'Plugins', 'Handoff.Plugin.dll')), running });
  }

  async install(): Promise<void> {
    if (this.busy) throw new Error('Handoff is already being installed.');
    const now = await this.look();
    if (!now?.vpilot) throw new Error('vPilot was not found. Install vPilot and open it once, then try again.');
    if (now.running) throw new Error('Close vPilot first, then try again. Closing it ends any VATSIM session.');
    this.busy = true;
    try {
      const release = await latestRelease('sushiat/vpilot-handoff');
      const asset = release?.assets.find((a) => /^Handoff-Setup-v[\d.]+\.exe$/.test(a.name));
      const sha = /^sha256:([0-9a-f]{64})$/.exec(asset?.digest ?? '')?.[1];
      if (!asset || !sha) throw new Error('The Handoff installer could not be verified, so it was not downloaded.');
      const file = path.join(this.dir, 'updates', asset.name);
      await downloadVerified(asset.browser_download_url, sha, file);
      this.log(`Starting ${asset.name}.`);
      await run(file, [], { windowsHide: false }).catch(() => { throw new Error('The Handoff installer was closed before it finished.'); });
      fs.rmSync(file, { force: true });
      if (!(await this.look())?.installed) throw new Error('Handoff was not installed. Try again.');
    } finally { this.busy = false; }
  }
}
