// For the browser tests of Relay's web UI (server-obs.ui.test.ts, edition.ui.test.ts): the UI as
// its build makes it, in a folder Relay serves through WEB_DIR.

import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import type { Page } from 'playwright';
import { FORBIDDEN } from '../../../../scripts/max-words-scan.js';

const ROOT = path.resolve(import.meta.dirname, '../../../..');

/** Relay's web UI as its build makes it: one script, one stylesheet, the fonts beside them. */
export async function bundleWebUi(dir: string): Promise<void> {
  await build({
    entryPoints: { app: path.join(ROOT, 'web/src/main.tsx') },
    bundle: true,
    outdir: dir,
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

/** The lines of a page with a word Relay Max never says: what is shown, closed parts included, and what a pointer or a screen reader gets. */
export async function forbiddenOn(page: Page): Promise<string[]> {
  const said = (await page.evaluate(
    `[document.title,
      ...[...document.querySelectorAll('body, details, dialog')].map((e) => e.innerText + '\\n' + [...e.querySelectorAll('details:not([open])')].map((d) => d.textContent).join('\\n')),
      ...[...document.querySelectorAll('[aria-label],[title],[placeholder],[alt]')].flatMap((e) => ['aria-label', 'title', 'placeholder', 'alt'].map((a) => e.getAttribute(a) || ''))].join('\\n').split('\\n')`,
  )) as string[];
  return [...new Set(said.map((line) => line.trim()).filter((line) => FORBIDDEN.test(line)))];
}
