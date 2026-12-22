import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const sharedDir = fileURLToPath(new URL('./shared', import.meta.url));
// Dev server: run the backend with TLS_MODE=off (plain HTTP on WEB_PORT 8443).
const devApi = process.env.CTD_DEV_API ?? 'http://127.0.0.1:8443';

/**
 * Nothing is drawn before the app has run: its file is asked for with blocking="render", so the
 * first paint of a page load (coming back from the Studio is one) already has the header in it,
 * not the empty page that the stylesheet alone would draw while the script is still on its way.
 * Vite writes the entry's <script> tag itself, so the attribute is added to the one it wrote. A
 * browser that doesn't know the attribute draws as it did before.
 */
export const ENTRY_TAG = '<script type="module" crossorigin src=';
export function renderBlockingEntry(html: string): string {
  // Said, not skipped: a Vite that writes the tag another way would quietly bring the empty first paint back.
  if (!html.includes(ENTRY_TAG)) throw new Error(`vite.config.ts: the built page has no ${ENTRY_TAG}…> to mark render-blocking. Vite writes its entry tag differently now: update ENTRY_TAG.`);
  return html.replace(ENTRY_TAG, '<script type="module" blocking="render" crossorigin src=');
}

export default defineConfig({
  root: 'web',
  plugins: [react(), { name: 'relay-render-blocking-entry', apply: 'build', transformIndexHtml: { order: 'post', handler: renderBlockingEntry } }],
  resolve: {
    alias: { '@shared': sharedDir },
  },
  build: {
    outDir: '../dist/web',
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: devApi, ws: true, changeOrigin: false },
      '/overlay': { target: devApi, ws: true, changeOrigin: false },
      // The Studio (the menu's Live, Shows, Overlays, Templates, Media) and what Relay forwards to
      // Overlay at its root (server/src/studio/config.ts: STUDIO_PREFIX, STUDIO_ROOT_PATHS). Without
      // these Vite answers /studio/ with Relay's own index.html. Patterns, so "/o/" doesn't take
      // "/overlay" too.
      '^/studio(/|$)': { target: devApi, ws: true, changeOrigin: false },
      '^/(o|sdk|media)/': { target: devApi, ws: true, changeOrigin: false },
    },
  },
});
