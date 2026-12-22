// For the browser tests of Relay's web UI (server-obs.ui.test.ts, edition.ui.test.ts): the UI as
// its build makes it, in a folder Relay serves through WEB_DIR.

import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

const ROOT = path.resolve(import.meta.dirname, '../../../..');

/**
 * Relay's web UI as its build makes it: one script, one stylesheet, the fonts beside them. `main`:
 * the source of another start file than main.tsx, as if it were in web/src (a page on its own).
 */
export async function bundleWebUi(dir: string, main?: string): Promise<void> {
  await build({
    ...(main === undefined ? { entryPoints: [path.join(ROOT, 'web/src/main.tsx')] } : { stdin: { contents: main, resolveDir: path.join(ROOT, 'web/src'), loader: 'tsx' as const } }),
    bundle: true,
    outfile: path.join(dir, 'app.js'),
    format: 'iife',
    jsx: 'automatic',
    platform: 'browser',
    logLevel: 'silent',
    alias: { '@shared': path.join(ROOT, 'shared') },
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
    external: ['/fonts/*'],
    loader: { '.svg': 'dataurl', '.png': 'dataurl' },
  });
  fs.cpSync(path.join(ROOT, 'web/public/fonts'), path.join(dir, 'fonts'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'web/public/favicon.svg'), path.join(dir, 'favicon.svg'));
  fs.writeFileSync(
    path.join(dir, 'index.html'),
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="dark light"><link rel="icon" href="/favicon.svg"><link rel="stylesheet" href="/app.css"><title>Relay Pro</title></head><body><div id="root"></div><script src="/app.js"></script></body></html>',
  );
}
