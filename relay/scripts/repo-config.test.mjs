// Guards for repository configuration that fails silently when wrong: Vitest projects that collect no
// files, and a Docker build context that ships local data folders (database, master.key) to the daemon.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { STUDIO_PREFIX, STUDIO_ROOT_PATHS } from '../server/src/studio/config.ts';
import { SHELL_NAV } from '../shared/shell.ts';
import viteConfig, { ENTRY_TAG, renderBlockingEntry } from '../vite.config.ts';
import vitestConfig from '../vitest.config.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('vitest.config.ts', () => {
  const projects = /** @type {Array<{ test: { name: string, include: string[] } }>} */ (vitestConfig.test?.projects ?? []);

  it('defines the server and web projects', () => {
    expect(projects.map((p) => p.test.name).sort()).toEqual(['server', 'web']);
  });

  // Inline projects resolve `include` against the repository root (not an extended Vite `root`).
  it.each(projects.map((p) => [p.test.name, p.test.include]))('project %s collects test files', (_name, include) => {
    const files = include.flatMap((pattern) => fs.globSync(pattern, { cwd: root, exclude: (f) => f.includes('node_modules') }));
    expect(files.length).toBeGreaterThan(0);
  });

  it('web project covers web/src', () => {
    const web = projects.find((p) => p.test.name === 'web');
    const files = (web?.test.include ?? []).flatMap((pattern) => fs.globSync(pattern, { cwd: root }));
    expect(files.some((f) => f.replaceAll('\\', '/').startsWith('web/src/'))).toBe(true);
  });
});

describe('vite.config.ts dev proxy', () => {
  const rules = Object.keys(/** @type {{ server?: { proxy?: Record<string, unknown> } }} */ (viteConfig).server?.proxy ?? {});
  /** As Vite matches a request: a key that starts with ^ is a pattern, any other a prefix. */
  const proxied = (/** @type {string} */ url) => rules.some((rule) => (rule.startsWith('^') ? new RegExp(rule).test(url) : url.startsWith(rule)));

  it('sends the API and what Relay forwards to Overlay to the backend', () => {
    for (const url of ['/api/pro/shell', '/api/live', '/overlay/x', `${STUDIO_PREFIX}/`, STUDIO_PREFIX, `${STUDIO_PREFIX}/ui/app.js`, `${STUDIO_PREFIX}/api/v1/auth/session`]) {
      expect(proxied(url), url).toBe(true);
    }
    for (const root of STUDIO_ROOT_PATHS) expect(proxied(`${root}x`), root).toBe(true);
  });

  it('sends every Studio item of the menu to the backend, and leaves Relay\'s own pages to Vite', () => {
    for (const item of SHELL_NAV) expect(proxied(item.href.split('#')[0] ?? ''), item.id).toBe(item.studio);
    for (const url of ['/', '/login', '/setup', '/favicon.svg', '/fonts/SpaceMono-Bold.woff2', '/src/main.tsx', '/studious', '/obs', '/mediax']) expect(proxied(url), url).toBe(false);
  });
});

describe('.dockerignore', () => {
  const patterns = fs
    .readFileSync(path.join(root, '.dockerignore'), 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

  /** Docker semantics for top-level paths: last matching pattern wins, `!` re-includes. */
  function ignored(/** @type {string} */ rel) {
    let result = false;
    for (const p of patterns) {
      const negate = p.startsWith('!');
      const glob = negate ? p.slice(1) : p;
      if (path.posix.matchesGlob(rel, glob)) result = !negate;
    }
    return result;
  }

  it.each(['data', 'data-dev', 'data-test', 'tools', '.env', '.env.local', 'node_modules', 'dist', '.git'])(
    'excludes %s',
    (rel) => {
      expect(ignored(rel)).toBe(true);
    },
  );

  it.each([
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    'vite.config.ts',
    'LICENSE',
    'server',
    'shared',
    'web',
    'scripts/setup-tools.mjs',
    'scripts/healthcheck.mjs',
  ])('keeps %s (needed by the Dockerfile)', (rel) => {
    expect(ignored(rel)).toBe(false);
  });
});

describe('srtla in the images (relay/Dockerfile and Relay Pro\'s root Dockerfile)', () => {
  const pin = /version: '([0-9a-f]{40})'[\s\S]{0,80}BELABOX\/srtla/.exec(fs.readFileSync(path.join(root, 'scripts/setup-tools.mjs'), 'utf8'))?.[1];

  it.each([['Dockerfile'], ['../Dockerfile']].filter(([rel]) => fs.existsSync(path.join(root, rel))))(
    '%s builds the pinned commit and records it in tools/versions.json',
    (rel) => {
      const text = fs.readFileSync(path.join(root, rel), 'utf8');
      expect(pin).toBeTruthy();
      expect(/^ARG SRTLA_COMMIT=([0-9a-f]{40})$/m.exec(text)?.[1]).toBe(pin);
      // The tools stage builds no srtla but says which one the srtla stage built (else versions.json had "srtla": null).
      expect(text).toContain('--skip-srtla --srtla-built "$SRTLA_COMMIT"');
    },
  );
});

// The header is in the first paint of a page load only if nothing is drawn before the app has run
// (web/src/main.tsx): the built page's own <script> tag says so. Vite writes that tag, so a Vite
// that writes it another way would lose the attribute without a word.
describe('vite.config.ts: the built page waits for the app before it draws', () => {
  const built = `<head>\n    <title>Relay Pro</title>\n    ${ENTRY_TAG}"/assets/index-abc.js"></script>\n    <link rel="modulepreload" crossorigin href="/assets/x.js">\n  </head>`;

  it('marks the entry script render-blocking, and nothing else', () => {
    const out = renderBlockingEntry(built);
    expect(out).toContain('<script type="module" blocking="render" crossorigin src="/assets/index-abc.js"></script>');
    expect(out.replace(' blocking="render"', '')).toBe(built);
  });

  it('fails the build when the tag is not the one it knows, rather than leave it out', () => {
    expect(() => renderBlockingEntry('<head><script type="module" src="/assets/index-abc.js"></script></head>')).toThrow(/ENTRY_TAG/);
  });

  it('is part of the build', () => {
    const plugins = /** @type {Array<{ name?: string, apply?: string, transformIndexHtml?: { order?: string, handler?: unknown } }>} */ ((viteConfig.plugins ?? []).flat());
    const plugin = plugins.find((p) => p?.name === 'relay-render-blocking-entry');
    expect(plugin?.apply).toBe('build');
    expect(plugin?.transformIndexHtml?.order).toBe('post');
    expect(plugin?.transformIndexHtml?.handler).toBe(renderBlockingEntry);
  });
});

// The header's faces and its mark are asked for with the page (<link rel="preload">), so they are
// there when the header is first drawn and its words don't change face a moment later. The files
// are the ones the stylesheet and the header name.
describe('web/index.html: the header\'s faces and mark are asked for with the page', () => {
  const page = fs.readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  const preloaded = [...page.matchAll(/<link rel="preload" href="([^"]+)" as="font" type="font\/woff2" crossorigin \/>/g)].map((m) => m[1]);

  it('the faces the header is drawn in, each one a file the stylesheet names and that is there', () => {
    expect(preloaded.sort()).toEqual(['/fonts/ChakraPetch-Bold.woff2', '/fonts/SpaceMono-Bold.woff2', '/fonts/SpaceMono-Regular.woff2']);
    for (const href of preloaded) {
      expect(css).toContain(`url('${href}')`);
      expect(fs.existsSync(new URL(`../web/public${href}`, import.meta.url))).toBe(true);
    }
  });

  it('the mark beside the name', () => {
    expect(page).toContain('<link rel="preload" href="/favicon.svg" as="image" type="image/svg+xml" />');
    expect(fs.existsSync(new URL('../web/public/favicon.svg', import.meta.url))).toBe(true);
  });
});
