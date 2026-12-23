// Bundles the Windows companion service into one file, so the PC needs only Node.js.
import fs from 'node:fs';
import { build } from 'esbuild';
const result = await build({
  metafile: true,
  entryPoints: ['server/main.ts'], outfile: 'app/server.mjs', bundle: true,
  platform: 'node', target: 'node20', format: 'esm',
  loader: { '.html': 'text', '.txt': 'text' },
  external: ['bufferutil', 'utf-8-validate'],
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
});
// Remember which packages ended up inside, so the installer can include their licences.
const names = Object.keys(result.metafile.inputs).map((f) => /node_modules\/((?:@[^/]+\/)?[^/]+)\/(?!.*node_modules)/.exec(f)?.[1]).filter(Boolean);
fs.writeFileSync('app/bundled.json', JSON.stringify([...new Set(names)].sort()));
