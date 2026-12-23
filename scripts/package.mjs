// Builds dist/VATSIM-Remote-Setup.exe from the finished app. Run "npm run build" first.
// Needs NSIS (makensis) and a C# compiler: the one in Windows, or Mono's mcs elsewhere.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { version } from './info.mjs';

const root = path.resolve(import.meta.dirname, '..');
const win = process.platform === 'win32';
const stage = path.join(root, 'dist', 'stage');
const out = path.join(root, 'dist', 'VATSIM-Remote-Setup.exe');
const icon = path.join(root, 'windows', 'icon.ico');
const node = process.env.VR_NODE_EXE ?? process.execPath; // the Windows Node.js that gets bundled
const first = (...c) => c.find((f) => f === path.basename(f) || fs.existsSync(f)) ?? c.at(-1);
const run = (exe, args) => execFileSync(exe, args, { stdio: 'inherit' });

if (!node.endsWith('.exe')) throw new Error('Set VR_NODE_EXE to a Windows node.exe.');
fs.rmSync(path.join(root, 'dist'), { recursive: true, force: true });
fs.mkdirSync(path.join(stage, 'runtime'), { recursive: true });
fs.cpSync(path.join(root, 'app'), path.join(stage, 'app'), { recursive: true });
fs.copyFileSync(node, path.join(stage, 'runtime', 'node.exe'));

const info = path.join(root, 'dist', 'Version.cs');
fs.writeFileSync(info, `[assembly: System.Reflection.AssemblyVersion("${version}.0")]\n[assembly: System.Reflection.AssemblyFileVersion("${version}.0")]\n`);
const csc = win ? path.join(process.env.WINDIR, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe') : 'mcs';
run(csc, ['-nologo', '-target:winexe', '-platform:anycpu', '-optimize+', `-win32icon:${icon}`, `-out:${path.join(stage, 'VATSIM Remote.exe')}`,
  '-r:System.dll', '-r:System.Drawing.dll', '-r:System.Windows.Forms.dll', path.join(root, 'windows', 'Tray.cs'), info]);

// Licences of everything bundled inside the installer.
const notices = [];
const inside = JSON.parse(fs.readFileSync(path.join(stage, 'app', 'bundled.json'), 'utf8'));
fs.rmSync(path.join(stage, 'app', 'bundled.json'));
for (const name of [...new Set(['react', 'react-dom', 'scheduler', 'jsqr', ...inside])].sort()) {
  const dir = path.join(root, 'node_modules', name);
  const p = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const file = fs.readdirSync(dir).find((f) => /^licen[cs]e/i.test(f));
  notices.push(`${name} ${p.version} (${p.license})\n\n${file ? fs.readFileSync(path.join(dir, file), 'utf8') : p.homepage ?? ''}`);
}
const nodeLicence = path.join(path.dirname(node), 'LICENSE');
notices.push(`Node.js\n\n${fs.existsSync(nodeLicence) ? fs.readFileSync(nodeLicence, 'utf8') : 'https://github.com/nodejs/node/blob/main/LICENSE'}`);
fs.writeFileSync(path.join(stage, 'THIRD-PARTY-NOTICES.txt'), notices.join(`\n\n${'='.repeat(70)}\n\n`));

const makensis = win ? first(path.join(process.env['ProgramFiles(x86)'] ?? '', 'NSIS', 'makensis.exe'), path.join(process.env.ProgramFiles ?? '', 'NSIS', 'makensis.exe'), 'makensis.exe') : 'makensis';
const args = ['-V2', ...(process.env.CI ? ['-WX'] : []), `-DVERSION=${version}`, `-DSTAGE=${stage}`, `-DOUT=${out}`, `-DICON=${icon}`, path.join(root, 'windows', 'installer.nsi')];
const built = spawnSync(makensis, args, { encoding: 'utf8' });
const log = `${built.stdout ?? ''}${built.stderr ?? ''}${built.error ? built.error.message : ''}`.trim();
fs.writeFileSync(path.join(root, 'dist', 'installer-log.txt'), `${makensis}\n${args.join('\n')}\n\n${log}\n`);
if (built.status !== 0) {
  console.error(`\nThe installer could not be built. The reason is below, and in dist\\installer-log.txt:\n\n${log}`);
  process.exit(1);
}
const sha = createHash('sha256').update(fs.readFileSync(out)).digest('hex');
console.log(`\n${out}\nVersion ${version}, ${(fs.statSync(out).size / 1e6).toFixed(1)} MB\nSHA256 ${sha}`);
