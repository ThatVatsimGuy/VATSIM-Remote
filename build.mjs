// Bundles the Windows companion service into one file, so the PC needs only Node.js.
import { build } from 'esbuild';
await build({
  entryPoints: ['server/main.ts'], outfile: 'app/server.mjs', bundle: true,
  platform: 'node', target: 'node20', format: 'esm',
  loader: { '.html': 'text', '.txt': 'text' },
  external: ['bufferutil', 'utf-8-validate'],
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
});
