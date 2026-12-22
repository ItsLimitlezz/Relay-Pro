// One codebase, two products (docs/relay-pro/ONE-APP.md, shared/shell.ts Edition): Relay Pro, and
// Relay Max with the video engine inside it. RELAY_EDITION decides, and nothing else does.
//
// THE PROOF FOR RELAY PRO: built as main() builds it, with every engine setting of Relay Max left
// switched on in its environment, it has no engine, no address for one, no menu item, no status,
// no file, and the page it serves is byte for byte the file. Then the same for Relay Max: the
// name on the page and the manifest, the tag the web UI reads, and the engine's own answers.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CSRF_HEADER, SESSION_COOKIE } from '../../../shared/api.js';
import { EDITION_META, type ShellResponse } from '../../../shared/shell.js';
import type { Role } from '../../../shared/types.js';
import { loadConfig } from '../config.js';
import { brandOf, editionOf, isMax } from '../edition.js';
import { closeAppDatabase, createServices } from '../main.js';
import type { AppServices } from '../services.js';
import { obsLinkOf } from '../studio/obs-link.js';
import { obsOf } from '../studio/obs.js';
import { buildApp, maxIcons, webManifest, webPage } from './app.js';

const WEB = path.resolve(import.meta.dirname, '../../../web');
const PAGE = fs.readFileSync(path.join(WEB, 'index.html'), 'utf8');
const PUBLIC = path.join(WEB, 'public');
const MANIFEST = fs.readFileSync(path.join(PUBLIC, 'manifest.webmanifest'), 'utf8');
/** Every icon of the product, by its name in web/public/ (Relay Max's have the same names in max/). */
const ICONS = ['favicon.svg', 'favicon.ico', 'icon-192.png', 'icon-512.png', 'icon-maskable.svg', 'apple-touch-icon.png'];

interface Relay {
  services: AppServices;
  app: FastifyInstance;
  dir: string;
}
const open: Relay[] = [];
let n = 0;

/** Relay as main() builds it on a new data folder, serving the web UI's own page and manifest. */
async function relay(edition: 'pro' | 'max' | undefined, engine = false): Promise<Relay> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-edition-'));
  const web = path.join(dir, 'web');
  fs.mkdirSync(web);
  fs.writeFileSync(path.join(web, 'index.html'), PAGE);
  fs.writeFileSync(path.join(web, 'manifest.webmanifest'), MANIFEST);
  for (const name of ICONS) fs.copyFileSync(path.join(PUBLIC, name), path.join(web, name));
  fs.cpSync(path.join(PUBLIC, 'max'), path.join(web, 'max'), { recursive: true });
  vi.stubEnv('WEB_DIR', web);
  vi.stubEnv('STUDIO', 'off'); // the Studio reads Relay's environment itself; off, so nothing but Relay runs here
  if (engine) {
    // Everything that switches the engine on in Relay Max, and a launcher that exists.
    const launcher = path.join(dir, 'ctd-obs-server');
    fs.writeFileSync(launcher, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    vi.stubEnv('RELAY_PRO_OBS', '1');
    vi.stubEnv('RELAY_PRO_OBS_CMD', launcher);
  }
  const services = await createServices(loadConfig({ DATA_DIR: path.join(dir, 'data'), TLS_MODE: 'off', LOG_LEVEL: 'fatal', ...(edition ? { RELAY_EDITION: edition } : {}) }));
  const app = await buildApp(services, null);
  const r = { services, app, dir };
  open.push(r);
  return r;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const r of open.splice(0)) {
    await r.app.close();
    await r.services.orchestrators.shutdown();
    closeAppDatabase(r.services);
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

function login(r: Relay, role: Role) {
  const user = r.services.repos.users.create({ username: `${role}-${n++}`, passwordHash: 'x', role });
  const { record, token } = r.services.repos.authSessions.create(user.id, { ip: null, userAgent: null });
  return { cookie: `${SESSION_COOKIE}=${token}`, [CSRF_HEADER]: record.csrfToken };
}

describe('RELAY_EDITION', () => {
  it('is Relay Pro unless it says max; anything else stops the start with the reason', () => {
    const base = { DATA_DIR: os.tmpdir(), TLS_MODE: 'off' };
    expect(loadConfig(base).edition).toBe('pro');
    expect(loadConfig({ ...base, RELAY_EDITION: '' }).edition).toBe('pro');
    expect(loadConfig({ ...base, RELAY_EDITION: 'pro' }).edition).toBe('pro');
    expect(loadConfig({ ...base, RELAY_EDITION: 'max' }).edition).toBe('max');
    expect(loadConfig({ ...base, RELAY_EDITION: ' MAX ' }).edition).toBe('max');
    expect(() => loadConfig({ ...base, RELAY_EDITION: 'ultra' })).toThrow(/RELAY_EDITION must be/);
  });

  it('a config that says nothing, or no config, is Relay Pro', () => {
    expect([editionOf({}), editionOf(null), editionOf(undefined), editionOf({ edition: 'max' })]).toEqual(['pro', 'pro', 'pro', 'max']);
    expect([isMax({}), isMax({ edition: 'max' })]).toEqual([false, true]);
    expect([brandOf({}), brandOf({ edition: 'max' })]).toEqual(['Relay Pro', 'Relay Max']);
  });
});

describe('the page and the manifest carry the product\'s name', () => {
  it('Relay Max: the name wherever the file has it, and the edition as the tag the web UI reads', () => {
    const page = webPage(PAGE, 'max', 'Relay Max');
    expect(page).toContain(`<meta name="${EDITION_META}" content="max" />`);
    expect(page).toContain('<title>Relay Max</title>');
    expect(page).toContain('<meta name="apple-mobile-web-app-title" content="Relay Max" />');
    expect(page).not.toContain('Relay Pro');
    // Nothing else changes: the file without the name and the tag is the page without them.
    expect(page.replace(`\n    <meta name="${EDITION_META}" content="max" />`, '').split('Relay Max').join('Relay Pro')).toBe(PAGE);
  });

  it('a page with no <head>, or one written another way, still says which edition it is, after the doctype', () => {
    const tag = `<meta name="${EDITION_META}" content="max" />`;
    expect(webPage('<div id="root"></div>', 'max', 'Relay Max')).toBe(`${tag}<div id="root"></div>`);
    expect(webPage('<!DOCTYPE html><div id="root"></div>', 'max', 'Relay Max')).toBe(`<!DOCTYPE html>${tag}<div id="root"></div>`);
    expect(webPage('<!doctype html><html><HEAD data-x="1"><title>Relay Pro</title></HEAD></html>', 'max', 'Relay Max')).toBe(
      `<!doctype html><html><HEAD data-x="1">\n    ${tag}<title>Relay Max</title></HEAD></html>`,
    );
    expect(webPage('<header>Relay Pro</header>', 'max', 'Relay Max')).toBe(`${tag}<header>Relay Max</header>`);
  });

  it('the manifest: name and short name, the rest as in the file; a missing or broken file is left to the file server', () => {
    const file = path.join(WEB, 'public/manifest.webmanifest');
    const made = JSON.parse(webManifest(file, 'Relay Max')!) as Record<string, unknown>;
    expect(made).toEqual({ ...(JSON.parse(MANIFEST) as object), name: 'Relay Max', short_name: 'Relay Max' });
    expect(webManifest(path.join(WEB, 'no-such.webmanifest'), 'Relay Max')).toBeNull();
    expect(webManifest(path.join(WEB, 'index.html'), 'Relay Max')).toBeNull();
  });
});

describe('RELAY PRO HAS NOTHING OF THE VIDEO ENGINE, whatever its environment says', () => {
  for (const [what, edition] of [['RELAY_EDITION not set', undefined], ['RELAY_EDITION=pro', 'pro']] as const) {
    it(`${what}, with RELAY_PRO_OBS=1 and a launcher that exists: no engine, no address, no item, no file`, async () => {
      const r = await relay(edition, true);
      expect(r.services.config.edition).toBe('pro');
      // No engine and no built-in connection for one.
      expect(obsOf(r.services)).toBeNull();
      expect(obsLinkOf(r.services)).toBeNull();

      const admin = login(r, 'admin');
      const operator = login(r, 'operator');
      // Its status and its switches are not part of this server.
      expect((await r.app.inject({ method: 'GET', url: '/api/system/obs', headers: admin })).statusCode).toBe(404);
      expect((await r.app.inject({ method: 'PUT', url: '/api/system/obs', headers: admin, payload: { enabled: true } })).statusCode).toBe(404);
      expect((await r.app.inject({ method: 'POST', url: '/api/system/obs/restart', headers: admin })).statusCode).toBe(404);
      expect((await r.app.inject({ method: 'PUT', url: '/api/system/obs/profile', headers: admin, payload: { profileId: 'default' } })).statusCode).toBe(404);

      // /obs/ is not an address: it gets what any unknown page gets, signed in or not.
      const unknown = await r.app.inject({ method: 'GET', url: '/no-such-page/' });
      for (const headers of [admin, operator, {}]) {
        for (const url of ['/obs', '/obs/', '/obs/api/v1/health']) {
          const res = await r.app.inject({ method: 'GET', url, headers });
          expect([url, res.statusCode, res.body]).toEqual([url, unknown.statusCode, unknown.body]);
        }
      }
      expect((await r.app.inject({ method: 'POST', url: '/obs/api/v1/scene', headers: admin, payload: {} })).statusCode).toBe(404);

      // The menu and the name: Relay Pro's, and not a word of the engine.
      for (const headers of [admin, operator]) {
        const res = await r.app.inject({ method: 'GET', url: '/api/pro/shell', headers });
        const shell = res.json<ShellResponse>();
        expect([shell.brand, shell.edition]).toEqual(['Relay Pro', 'pro']);
        expect(shell.nav.map((i) => i.id)).not.toContain('obs');
        // (Settings has "OBS setup": the OBS on a person's own computer, which is Relay Pro's.)
        expect(res.body).not.toMatch(/\/obs|switcher|relay max|tab=video|tab=health/i);
      }
      expect((await r.app.inject({ method: 'GET', url: '/healthz' })).json()).toEqual({ ok: true, version: r.services.config.version, studio: 'disabled' });

      // The page and the manifest are the files, byte for byte.
      for (const url of ['/', '/index.html', '/settings', '/login']) {
        const res = await r.app.inject({ method: 'GET', url });
        expect([url, res.statusCode, res.body]).toEqual([url, 200, PAGE]);
      }
      expect((await r.app.inject({ method: 'GET', url: '/manifest.webmanifest' })).body).toBe(MANIFEST);
      for (const name of ICONS) expect([name, (await r.app.inject({ method: 'GET', url: `/${name}` })).rawPayload.equals(fs.readFileSync(path.join(PUBLIC, name)))]).toEqual([name, true]);

      // Nothing of it on disk, and nothing in the settings or the API tokens.
      expect(fs.readdirSync(path.join(r.dir, 'data')).filter((name) => /(^|[^a-z])obs/i.test(name))).toEqual([]); // obs-config, obs-data…
      expect(r.services.repos.apiTokens.list().filter((t) => /obs/i.test(t.name))).toEqual([]);
    });
  }
});

describe('the icons', () => {
  it('Relay Max has each of Relay Pro\'s, a different picture', () => {
    const max = maxIcons(PUBLIC);
    expect([...max.keys()].sort()).toEqual(ICONS.map((name) => `/${name}`).sort());
    for (const name of ICONS) expect([name, max.get(`/${name}`)!.body.equals(fs.readFileSync(path.join(PUBLIC, name)))]).toEqual([name, false]);
    expect(maxIcons(path.join(PUBLIC, 'fonts')).size).toBe(0); // a build without them: Relay Pro's files stay
  });

  it('are the drawings, made by npm run icons', () => {
    for (const [drawing, dir] of [['relay-pro', PUBLIC], ['relay-max', path.join(PUBLIC, 'max')]] as const) {
      const svg = fs.readFileSync(path.join(WEB, 'icons', `${drawing}.svg`), 'utf8');
      expect(fs.readFileSync(path.join(dir, 'icon-maskable.svg'), 'utf8')).toBe(svg);
      expect(fs.readFileSync(path.join(dir, 'favicon.svg'), 'utf8').replace(' rx="228"', '')).toBe(svg);
    }
    // T3 Code shows a project with the picture its t3.json names (before any it would find itself): Relay Pro's.
    const root = path.resolve(WEB, '../..');
    const t3 = JSON.parse(fs.readFileSync(path.join(root, 't3.json'), 'utf8')) as { iconPath: string };
    expect(path.resolve(root, t3.iconPath)).toBe(path.join(PUBLIC, 'favicon.svg'));
  });

  it('every address a page or the manifest names is one of them', () => {
    const named = [...PAGE.matchAll(/rel="(?:icon|apple-touch-icon)"[^>]*href="([^"]+)"/g)].map((m) => m[1]!);
    const listed = (JSON.parse(MANIFEST) as { icons: { src: string }[] }).icons.map((i) => i.src);
    expect(named).toHaveLength(3);
    for (const url of [...named, ...listed]) expect(ICONS.map((name) => `/${name}`)).toContain(url);
  });
});

describe('Relay Max', () => {
  it('serves the page and the manifest with its name, at every address the web UI has', async () => {
    const r = await relay('max');
    const page = webPage(PAGE, 'max', 'Relay Max');
    for (const url of ['/', '/index.html', '/settings?tab=obs', '/login']) {
      const res = await r.app.inject({ method: 'GET', url });
      expect([url, res.statusCode, res.body]).toEqual([url, 200, page]);
      expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
      expect(res.headers['cache-control']).toBe('no-cache');
    }
    const manifest = await r.app.inject({ method: 'GET', url: '/manifest.webmanifest' });
    expect(manifest.statusCode).toBe(200);
    expect(manifest.headers['content-type']).toBe('application/manifest+json; charset=utf-8');
    expect(manifest.json()).toMatchObject({ name: 'Relay Max', short_name: 'Relay Max', start_url: '/' });
    expect((await r.app.inject({ method: 'HEAD', url: '/manifest.webmanifest' })).statusCode).toBe(200);
    // Its own icons, at the addresses every page names.
    for (const name of ICONS) {
      const res = await r.app.inject({ method: 'GET', url: `/${name}?v=1` });
      expect([name, res.statusCode, res.rawPayload.equals(fs.readFileSync(path.join(PUBLIC, 'max', name)))]).toEqual([name, 200, true]);
      expect(res.headers['content-type']).toBe({ svg: 'image/svg+xml', ico: 'image/x-icon', png: 'image/png' }[name.split('.')[1]!]);
    }
    // The API's unknown addresses stay JSON.
    expect((await r.app.inject({ method: 'GET', url: '/api/no-such' })).json()).toMatchObject({ code: 'not_found' });
  });

  it('has the engine: its status for a signed-in person, its page behind the sign-in, its name in the menu answer', async () => {
    const r = await relay('max', true);
    expect(obsOf(r.services)).not.toBeNull();
    expect(obsLinkOf(r.services)).not.toBeNull();
    const admin = login(r, 'admin');
    const status = await r.app.inject({ method: 'GET', url: '/api/system/obs', headers: admin });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toMatchObject({ enabled: true });
    const shell = (await r.app.inject({ method: 'GET', url: '/api/pro/shell', headers: admin })).json<ShellResponse>();
    expect([shell.brand, shell.edition]).toEqual(['Relay Max', 'max']);
    expect(shell.nav.map((i) => i.id)).toContain('obs');
    // /obs/ is the engine's own address here, not the web UI's page.
    const page = await r.app.inject({ method: 'GET', url: '/obs/' });
    expect(page.body).not.toBe(webPage(PAGE, 'max', 'Relay Max'));
    expect(page.statusCode).not.toBe(200);
    // Lower case only: /OBS/ is an unknown page like any other (the web UI's own page, 200), never the engine's.
    const upper = await r.app.inject({ method: 'GET', url: '/OBS/', headers: admin });
    expect([upper.statusCode, upper.body]).toEqual([200, webPage(PAGE, 'max', 'Relay Max')]);
  });
});
