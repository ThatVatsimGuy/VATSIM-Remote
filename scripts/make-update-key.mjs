// npm run update-key   Makes the key that signs updates. The private half never enters the project.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { config, saveConfig } from './info.mjs';
const file = path.join(os.homedir(), 'VATSIM-Remote-private', 'update-signing-key.pem');
if (fs.existsSync(file) || config.updateKey) { console.error(`A key already exists (${file}). Making another would stop installed copies from updating.`); process.exit(1); }
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
config.updateKey = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
saveConfig(config);
console.log(`Private key: ${file}\nBack this file up somewhere safe and never share it. The public half is in config.json.`);
