// npm run relay:deploy   Puts the relay on YOUR Cloudflare account and records its address.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { config, root, saveConfig } from './info.mjs';
if (!config.appUrl) { console.error('Run this first:  npm run configure -- your-github-username'); process.exit(1); }
const record = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vr-')), 'deploy.ndjson');
const r = spawnSync(process.execPath, [path.join(root, 'node_modules/wrangler/bin/wrangler.js'), 'deploy', '-c', path.join(root, 'relay/wrangler.jsonc'), '--var', `APP_ORIGINS:${new URL(config.appUrl).origin}`],
  { stdio: 'inherit', env: { ...process.env, WRANGLER_OUTPUT_FILE_PATH: record } });
if (r.status !== 0) { console.error('\nThe relay was not deployed. Read the message above, then try again.'); process.exit(1); }
let url = '';
try { for (const line of fs.readFileSync(record, 'utf8').split('\n').filter(Boolean)) url = JSON.parse(line).targets?.find((t) => t.startsWith('https://')) ?? url; } catch { /* ask instead */ }
if (!url) { const rl = createInterface({ input: process.stdin, output: process.stdout }); url = (await rl.question('Paste the https://...workers.dev address shown above: ')).trim(); rl.close(); }
url = new URL(url).origin;
let ok = false, why = '';
for (let i = 0; i < 20 && !ok; i++) { // a brand-new address can take a minute to start working
  try { ok = (await (await fetch(`${url}/health`)).json()).service === 'vatsim-remote-relay'; } catch (e) { why = e.cause?.code ?? e.message; }
  if (!ok) await new Promise((r) => setTimeout(r, 5000));
}
if (!ok) { console.error(`\nDeployed, but ${url}/health does not answer yet (${why}).\n${/ENOTFOUND|EAI_AGAIN/.test(why) ? 'Your internet provider has not picked up the new address yet. This can take an hour.' : 'Wait a few minutes.'} Then run this again.`); process.exit(1); }
config.relayUrl = url.replace(/^https/, 'wss');
saveConfig(config);
console.log(`\nThe relay is live and answering: ${url}\nSaved in config.json.`);
