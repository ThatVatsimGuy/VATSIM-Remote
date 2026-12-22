import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import config from './config.json' with { type: 'json' };

/**
 * Two builds of the same app:
 *   vite build               app/public  served by the user's own PC through Tailscale
 *   vite build --mode pages  dist-pages  public copy for GitHub Pages, using the cloud relay
 */
export default defineConfig(({ mode }) => {
  const pages = mode === 'pages';
  const relay = pages ? (process.env.VR_RELAY_URL ?? config.relayUrl).replace(/^http/, 'ws').replace(/\/$/, '') : '';
  if (pages && !relay) throw new Error('config.json has no relayUrl yet. Deploy the relay first (docs/PUBLISHING.md).');
  const csp = `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; media-src 'self' blob:; manifest-src 'self'; worker-src 'self'; connect-src 'self' ${relay}; base-uri 'none'; form-action 'none'`;
  return {
    root: 'web',
    base: './',
    define: { __RELAY_URL__: JSON.stringify(relay) },
    plugins: [react(), {
      name: 'page-security',
      transformIndexHtml: (html: string) => pages ? html.replace('<meta charset="utf-8">', `<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${csp}">`) : html,
    }],
    build: { outDir: pages ? '../dist-pages' : '../app/public', emptyOutDir: true, target: 'safari15', assetsInlineLimit: 0, modulePreload: { polyfill: false } },
  };
});
