// npm run configure -- <github-username> [repository-name]
import fs from 'node:fs';
import path from 'node:path';
import { config, root, saveConfig } from './info.mjs';
const [owner, repo = 'VATSIM-Remote'] = process.argv.slice(2);
if (!/^[a-z\d](?:[a-z\d-]{0,38})$/i.test(owner ?? '') || !/^[\w.-]+$/.test(repo)) { console.error('Use:  npm run configure -- your-github-username'); process.exit(1); }
const before = config.repository || 'OWNER/VATSIM-Remote';
config.repository = `${owner}/${repo}`;
config.appUrl = `https://${owner.toLowerCase()}.github.io/${repo}/`;
saveConfig(config);
for (const f of ['README.md', 'docs/INSTALL.md', 'docs/TROUBLESHOOTING.md', 'docs/PUBLISHING.md', 'CHANGELOG.md']) {
  const file = path.join(root, f);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replaceAll(before, config.repository));
}
console.log(`Repository:  https://github.com/${config.repository}\niPhone app:  ${config.appUrl}\nNothing has been published.`);
