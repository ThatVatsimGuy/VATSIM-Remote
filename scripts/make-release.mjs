// Used by the release workflow. Turns the installer into a signed set of release files.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { config, root, version } from './info.mjs';
const fail = (m) => { console.error(m); process.exit(1); };
for (const k of ['repository', 'appUrl', 'relayUrl', 'updateKey']) if (!config[k]) fail(`config.json has no ${k}. See docs/PUBLISHING.md.`);
if (!process.env.UPDATE_SIGNING_KEY) fail('The UPDATE_SIGNING_KEY secret is missing. See docs/PUBLISHING.md.');
const key = createPrivateKey(process.env.UPDATE_SIGNING_KEY);
if (createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64') !== config.updateKey) fail('UPDATE_SIGNING_KEY does not belong to the updateKey in config.json.');
const log = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8').replace(/\r/g, '');
const notes = log.split(/^## /m).find((s) => s.startsWith(`${version} `) || s.startsWith(`${version}\n`));
if (!notes) fail(`CHANGELOG.md has no section for ${version}.`);
const name = 'VATSIM-Remote-Setup.exe';
const exe = fs.readFileSync(path.join(root, 'dist', name));
const sha256 = createHash('sha256').update(exe).digest('hex');
const out = path.join(root, 'dist', 'release');
fs.mkdirSync(out, { recursive: true });
const manifest = Buffer.from(JSON.stringify({ version, file: name, sha256, size: exe.length }));
fs.writeFileSync(path.join(out, name), exe);
fs.writeFileSync(path.join(out, 'SHA256SUMS.txt'), `${sha256}  ${name}\n`);
fs.writeFileSync(path.join(out, 'update.json'), manifest);
fs.writeFileSync(path.join(out, 'update.json.sig'), sign(null, manifest, key).toString('base64'));
fs.writeFileSync(path.join(root, 'dist', 'notes.md'), `## What's new in ${version}

${notes.slice(notes.indexOf('\n')).trim()}

## Install

1. Download **${name}** below and open it.
2. If Windows says it "protected your PC", check the checksum below, then choose **More info** and **Run anyway**.
3. VATSIM Remote opens and walks you through connecting vPilot and your iPhone.

Already installed? Open VATSIM Remote and press **Update now**. Your settings are kept.

## Check your download

SHA256: \`${sha256}\`

\`\`\`powershell
Get-FileHash "$HOME\\Downloads\\${name}"
\`\`\`
`);
console.log(`Release files for ${version} are ready.`);
