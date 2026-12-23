// GET /api/pro/shell (Relay Pro §9, one interface): the menu both halves show, per role and Studio
// state, and the sign-out it describes, done the way a Studio page would do it. GET /api/pro/status:
// the live side of the header (profiles, pairing requests) for a page without Relay's live socket.

import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../../../../shared/api.js';
import type { ServerObsStatus } from '../../../../shared/server-obs.js';
import { SETTINGS_TABS, SHELL_NAV, SHELL_NAV_MAX, SHELL_NAV_PRO, settingsTabsOf, shellAccountLinks, shellCurrent, shellFiles, shellNav, shellSettings, shellStatus, type ShellResponse, type ShellStatusResponse } from '../../../../shared/shell.js';
import type { PairingRequest, ProfileSummary, Role } from '../../../../shared/types.js';
import { API_REVISION } from '../../api/openapi.js';
import type { AppConfig } from '../../config.js';
import { openDatabase } from '../../db/database.js';
import { createRepos } from '../../db/repos.js';
import { createSecretBox } from '../../security/secretbox.js';
import type { AppServices, Repos } from '../../services.js';
import { bindStudio, type Studio } from '../../studio/index.js';
import { bindObs, createObs, OBS_SETTINGS_KEY } from '../../studio/obs.js';
import authPlugin from '../auth-plugin.js';
import authRoutes from './auth.js';
import shellRoutes from './shell.js';

let app: FastifyInstance;
let repos: Repos;
let services: AppServices;
/** What the orchestrators and the pairing service say, for GET /api/pro/status. */
let summaries: ProfileSummary[];
let pairings: PairingRequest[];

const summary = (id: string, name: string, more: Partial<ProfileSummary> = {}): ProfileSummary => ({
  id,
  name,
  slug: id,
  color: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
  status: 'offline',
  startedAt: null,
  testMode: false,
  destinations: 2,
  live: 0,
  down: 0,
  ...more,
});
const pairing = (id: string, more: Partial<PairingRequest> = {}): PairingRequest => ({
  id,
  appName: 'CTD OBS plugin',
  kind: 'obs-plugin',
  code: 'KQ7-2MX',
  requestedScopes: ['status:read'],
  requestedProfileId: null,
  ip: '192.0.2.7',
  createdAt: new Date(Date.now() - 60_000).toISOString(),
  expiresAt: new Date(Date.now() + 9 * 60_000).toISOString(),
  ...more,
});

beforeEach(async () => {
  const secretBox = createSecretBox(crypto.randomBytes(32));
  repos = createRepos(openDatabase(':memory:'), secretBox);
  summaries = [summary('default', 'Main')];
  pairings = [];
  services = {
    config: { tlsMode: 'off', version: 'test' } as AppConfig,
    log: pino({ level: 'silent' }),
    repos,
    secretBox,
    orchestrators: { summaries: () => summaries },
    pairings: { list: () => pairings },
  } as unknown as AppServices;
  app = Fastify();
  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  await app.register(authPlugin, { services });
  await app.register(authRoutes, { services });
  await app.register(shellRoutes, { services });
  await app.ready();
});
afterEach(async () => {
  await app.close();
});

function login(role: Role, username: string = role): string {
  const user = repos.users.create({ username, passwordHash: 'x', role });
  const { token } = repos.authSessions.create(user.id, { ip: null, userAgent: null });
  return `${SESSION_COOKIE}=${token}`;
}

/** A Studio bound to the services, on or off (STUDIO=off, or Overlay not found). */
function studio(enabled: boolean): void {
  const status = { state: enabled ? 'running' : 'disabled', pid: null, port: 4848, restarts: 0, lastExit: null, problem: null, since: '2026-12-10T21:00:01.000Z' } as const;
  bindStudio(services, { config: { enabled } as Studio['config'], identity: { file: '', ensure: () => {}, headersFor: () => ({}) }, start: () => {}, stop: async () => {}, status: () => status, addChildEnv: () => {} });
}

const shell = (cookieHeader?: string) => app.inject({ method: 'GET', url: '/api/pro/shell', headers: cookieHeader ? { cookie: cookieHeader } : {} });
const status = (cookieHeader?: string) => app.inject({ method: 'GET', url: '/api/pro/status', headers: cookieHeader ? { cookie: cookieHeader } : {} });
const labels = (res: ShellResponse) => res.nav.map((item) => item.label);

describe('GET /api/pro/shell', () => {
  it('needs a signed-in person', async () => {
    const res = await shell();
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'Not logged in', code: 'unauthenticated' });
    expect((await shell(`${SESSION_COOKIE}=made-up`)).statusCode).toBe(401);
  });

  it('gives an admin the whole menu, in order, and is never cached', async () => {
    studio(true);
    const res = await shell(login('admin', 'alex'));
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.json()).toEqual({
      brand: 'Relay Pro',
      edition: 'pro',
      user: { username: 'alex', role: 'admin' },
      nav: [
        { id: 'dashboard', label: 'Dashboard', href: '/' },
        { id: 'live', label: 'Live', href: '/studio/#/live' },
        { id: 'chat', label: 'Chat', href: '/chat' },
        { id: 'shows', label: 'Shows', href: '/studio/#/shows' },
        { id: 'library', label: 'Library', href: '/library', covers: ['/studio/#/overlays', '/studio/#/templates', '/studio/#/media', '/assets'] },
        { id: 'reports', label: 'Reports', href: '/reports' },
        { id: 'settings', label: 'Settings', href: '/settings', covers: ['/studio/#/settings', '/studio/#/connections', '/destinations', '/accounts', '/profiles', '/profile'] },
      ],
      account: [{ id: 'profile', label: 'Account & security', href: '/profile' }],
      // One Settings: Relay's tabs, the overlays' two pages and the pages that had items of their own, in groups.
      settings: [
        { id: 'destinations', label: 'Destinations', href: '/destinations', group: 'Streaming' },
        { id: 'accounts', label: 'Accounts', href: '/accounts', group: 'Streaming' },
        { id: 'profiles', label: 'Streaming profiles', href: '/profiles', group: 'Streaming' },
        { id: 'spotify', label: 'Spotify', href: '/settings?tab=spotify', group: 'Streaming' },
        { id: 'obs', label: 'OBS setup', href: '/settings?tab=obs', group: 'OBS' },
        { id: 'transcoding', label: 'Transcoding', href: '/settings?tab=transcoding', group: 'OBS' },
        { id: 'studio-settings', label: 'Overlays', href: '/studio/#/settings', group: 'Overlays' },
        { id: 'studio-connections', label: 'Connections', href: '/studio/#/connections', group: 'Overlays' },
        { id: 'overlay', label: 'Basic chat overlay', href: '/settings?tab=overlay', group: 'Overlays' },
        { id: 'general', label: 'General', href: '/settings?tab=general', group: 'Server' },
        { id: 'users', label: 'Users', href: '/settings?tab=users', group: 'Server' },
        { id: 'remote', label: 'Remote access', href: '/settings?tab=remote', group: 'Server' },
        { id: 'https', label: 'HTTPS', href: '/settings?tab=https', group: 'Server' },
        { id: 'api', label: 'API', href: '/settings?tab=api', group: 'Server' },
        { id: 'apps', label: 'Developer apps', href: '/settings?tab=apps', group: 'Server' },
        { id: 'advanced', label: 'Advanced', href: '/settings?tab=advanced', group: 'Server' },
        { id: 'audit', label: 'Audit log', href: '/settings?tab=audit', group: 'Server' },
        { id: 'about', label: 'About', href: '/settings?tab=about', group: 'Server' },
        { id: 'profile', label: 'My account', href: '/profile', group: 'You' },
      ],
      // The Library: what is made or kept, the overlays' pages and Relay's Assets.
      files: [
        { id: 'overlays', label: 'Overlays', href: '/studio/#/overlays' },
        { id: 'templates', label: 'Templates', href: '/studio/#/templates' },
        { id: 'media', label: 'Media', href: '/studio/#/media' },
        { id: 'assets', label: 'Assets', href: '/assets' },
      ],
      logout: { method: 'POST', path: '/api/auth/logout', csrf: { header: 'x-csrf-token', from: '/api/auth/me', field: 'csrfToken' }, next: '/login' },
      studio: { enabled: true },
      live: { path: '/api/pro/status', everyMs: 5000, profileKey: 'ctd.profile', home: '/', profiles: '/profiles', pairings: '/settings?tab=api' },
      version: { version: 'test', commit: null, buildDate: null, apiRevision: API_REVISION },
    });
  });

  // Relay Max: five items, the Library's tabs and the sections of Settings, and where OBS is.
  describe('Relay Max', () => {
    const FIVE = ['Studio', 'Shows', 'Library', 'Reports', 'Settings'];
    /** R1's CTD OBS service, bound as main() binds it; never started (no process, no file). */
    const obs = (env: NodeJS.ProcessEnv = {}) => bindObs(services, createObs({ config: { dataDir: '/nonexistent/relay-shell-test', logLevel: 'info' }, log: pino({ level: 'silent' }), env, settings: repos.settings }));
    beforeEach(() => {
      (services.config as { edition?: string }).edition = 'max';
    });

    it('is Relay Max by name, and says so for the Studio\'s header', async () => {
      const res = (await shell(login('admin'))).json<ShellResponse>();
      expect(res.brand).toBe('Relay Max');
      expect(res.edition).toBe('max');
      // Its two words for the engine, for the Studio and OBS's own page to write.
      expect(res.words).toEqual({ switcher: 'OBS', video: 'video' });
    });

    it('never appears in Relay Pro, whatever is bound or switched on', async () => {
      (services.config as { edition?: string }).edition = 'pro';
      studio(true);
      const admin = login('admin', 'alex');
      const before = (await shell(admin)).body;
      obs({ RELAY_PRO_OBS: '1' });
      repos.settings.set(OBS_SETTINGS_KEY, { enabled: true });
      expect((await shell(admin)).body).toBe(before);
      // (Its Settings has "OBS setup" and its Media "For OBS": the OBS on a person's own computer.)
      expect(before).not.toMatch(/\/obs|Switcher|tab=video|tab=health/);
      expect(JSON.parse(before)).toMatchObject({ brand: 'Relay Pro', edition: 'pro' });
    });

    it('with video off the answer is byte for byte what it is with none on this server: nothing of OBS in it', async () => {
      studio(true);
      const admin = login('admin', 'alex');
      const op = login('operator');
      const before = [(await shell(admin)).body, (await shell(op)).body];
      obs(); // bound, switched off
      expect([(await shell(admin)).body, (await shell(op)).body]).toEqual(before);
      for (const body of before) expect(JSON.parse(body)).not.toHaveProperty('video');
    });

    it('the menu is five items for everyone, video on or off, each with the addresses it is marked on', async () => {
      studio(true);
      obs({ RELAY_PRO_OBS: '1' });
      const admin = (await shell(login('admin', 'alex'))).json<ShellResponse>();
      const operator = (await shell(login('operator'))).json<ShellResponse>();
      expect(labels(admin)).toEqual(FIVE);
      expect(operator.nav).toEqual(admin.nav);
      expect(admin.nav.map((i) => i.href)).toEqual(['/', '/studio/#/shows', '/library', '/reports', '/settings']);
      // OBS's own page (another repository) marks the item called "obs" as the one it is on.
      expect(admin.nav[0]).toEqual({ id: 'obs', label: 'Studio', href: '/', covers: ['/status', '/chat', '/obs', '/studio/#/live'] });
      expect(admin.video).toEqual({ href: '/obs/' });
      expect(operator.video).toEqual({ href: '/obs/' });
      // The account menu, the same on every page: the person's own page, which the menu has no item for.
      for (const who of [admin, operator]) expect(who.account).toEqual([{ id: 'profile', label: 'Account & security', href: '/profile' }]);
      // The status pill goes to the page with the feeds and the destinations.
      expect(admin.live.home).toBe('/status');
      expect(Object.keys(admin).sort()).toEqual(['account', 'brand', 'edition', 'files', 'live', 'logout', 'nav', 'settings', 'studio', 'user', 'version', 'video', 'videoOverlays', 'words']);
    });

    it('the Library\'s tabs (`files`) and the sections of the one Settings (`settings`), for this person', async () => {
      studio(true);
      const admin = (await shell(login('admin', 'alex'))).json<ShellResponse>();
      const operator = (await shell(login('operator'))).json<ShellResponse>();
      const list = (items: { label: string; href: string }[]) => items.map((i) => `${i.label} ${i.href}`);
      expect(list(admin.files)).toEqual(['Overlays /studio/#/overlays', 'Templates /studio/#/templates', 'Media /studio/#/media', 'Assets /assets', 'Recordings /recordings']);
      expect(operator.files).toEqual(admin.files);
      expect(list(admin.settings)).toEqual([
        'Destinations /destinations',
        'Accounts /accounts',
        'Streaming profiles /profiles',
        'Spotify /settings?tab=spotify',
        'Video /settings?tab=video',
        'Transcoding /settings?tab=transcoding',
        'Health and logs /settings?tab=health',
        'Overlays /studio/#/settings',
        'Connections /studio/#/connections',
        'Basic chat overlay /settings?tab=overlay',
        'General /settings?tab=general',
        'Users /settings?tab=users',
        'Remote access /settings?tab=remote',
        'HTTPS /settings?tab=https',
        'API /settings?tab=api',
        'Developer apps /settings?tab=apps',
        'Advanced /settings?tab=advanced',
        'Audit log /settings?tab=audit',
        'About /settings?tab=about',
        'My account /profile',
      ]);
      expect([...new Set(admin.settings.map((i) => i.group))]).toEqual(['Streaming', 'Picture', 'Overlays', 'Server', 'You']);
      // Someone who is not an admin: what they may open, and nothing that would refuse them.
      expect(list(operator.settings)).toEqual(['Overlays /studio/#/settings', 'Connections /studio/#/connections', 'My account /profile']);
      // The overlays' settings are one page: an old address of a tab there is a part of it.
      for (const tab of ['appearance', 'templates', 'integrations', 'about', 'tokens', 'users', 'account']) expect(shellCurrent(admin.settings, `/studio/#/settings/${tab}`)?.label).toBe('Overlays');
    });

    it('every tab of the one list of settings tabs has its place among the sections', () => {
      const sections = shellSettings('admin', true, 'max').map((s) => s.id);
      expect(settingsTabsOf('max').map((t) => t.id).filter((id) => !sections.includes(id))).toEqual([]);
      expect(SETTINGS_TABS.map((t) => t.id).filter((id) => !sections.includes(id))).toEqual(['obs']);
      expect(new Set(sections).size).toBe(sections.length);
    });

    it('with the Studio off: what is left without it', async () => {
      studio(false);
      const { nav, files, settings } = (await shell(login('operator'))).json<ShellResponse>();
      expect(nav.map((i) => i.label)).toEqual(['Studio', 'Library', 'Reports', 'Settings']);
      expect(files.map((i) => i.label)).toEqual(['Assets', 'Recordings']);
      expect(settings.map((i) => i.label)).toEqual(['My account']);
    });

    // Overlay's tests draw their pages with a copy of this answer (it has no TypeScript to import it with).
    const copy = new URL('../../../../../overlay/test/relay-max-shell.js', import.meta.url);
    it.skipIf(!existsSync(copy))('is what Overlay\'s tests stand in for it with (overlay/test/relay-max-shell.js)', async () => {
      const { maxShell } = (await import(/* @vite-ignore */ copy.href)) as { maxShell: (pro: ShellResponse) => ShellResponse };
      studio(true);
      obs({ RELAY_PRO_OBS: '1' });
      for (const who of [login('admin', 'alex'), login('operator')]) {
        (services.config as { edition?: string }).edition = 'pro';
        const pro = (await shell(who)).json<ShellResponse>();
        (services.config as { edition?: string }).edition = 'max';
        const { videoOverlays: _, ...max } = (await shell(who)).json<ShellResponse & { videoOverlays?: unknown }>();
        expect(maxShell(pro)).toEqual(max);
      }
    });

    it('says where the Studio\'s overlays are for OBS ("Add to OBS"): only while the Studio and video are both on', async () => {
      const admin = login('admin', 'alex');
      const op = login('operator');
      const said = async (who: string) => (await shell(who)).json<ShellResponse & { videoOverlays?: unknown }>().videoOverlays;
      // Neither on, the Studio alone, video alone: not said.
      expect(await said(admin)).toBeUndefined();
      studio(true);
      expect(await said(admin)).toBeUndefined();
      studio(false);
      obs({ RELAY_PRO_OBS: '1' });
      expect(await said(admin)).toBeUndefined();
      // Both: said to the roles OBS is for, as a path of this origin and nothing else.
      studio(true);
      expect(await said(admin)).toEqual({ path: '/api/system/video/overlays' });
      expect(await said(op)).toEqual({ path: '/api/system/video/overlays' });
      // Never in Relay Pro, whatever is bound.
      (services.config as { edition?: string }).edition = 'pro';
      expect(await said(admin)).toBeUndefined();
      expect((await shell(admin)).body).not.toContain('videoOverlays');
    });

    it('follows the Settings switch at once, with the Studio on or off', async () => {
      obs();
      const admin = login('admin');
      expect((await shell(admin)).json<ShellResponse>().video).toBeUndefined();
      repos.settings.set(OBS_SETTINGS_KEY, { enabled: true });
      expect((await shell(admin)).json<ShellResponse>().video).toEqual({ href: '/obs/' });
      repos.settings.set(OBS_SETTINGS_KEY, { enabled: false });
      expect((await shell(admin)).json<ShellResponse>().video).toBeUndefined();
    });
  });

  it('names the build that is running, for the footer', async () => {
    (services.config as { build?: unknown }).build = { commit: 'd6b0c9e', date: '2026-12-10T21:00:00.000Z' };
    const res = (await shell(login('operator'))).json<ShellResponse>();
    expect(res.version).toEqual({ version: 'test', commit: 'd6b0c9e', buildDate: '2026-12-10T21:00:00.000Z', apiRevision: API_REVISION });
  });

  it('gives an operator the same menu: what they may not open is not among their Settings sections', async () => {
    studio(true);
    const res = (await shell(login('operator'))).json<ShellResponse>();
    expect(res.user).toEqual({ username: 'operator', role: 'operator' });
    expect(labels(res)).toEqual(['Dashboard', 'Live', 'Chat', 'Shows', 'Library', 'Reports', 'Settings']);
    // Their Settings: the overlays' two pages (which keep their own permissions) and their own account.
    expect(res.account).toEqual([{ id: 'profile', label: 'Account & security', href: '/profile' }]);
    expect(res.settings.map((t) => [t.group, t.label])).toEqual([['Overlays', 'Overlays'], ['Overlays', 'Connections'], ['You', 'My account']]);
    expect(res.files.map((t) => t.href)).toEqual(['/studio/#/overlays', '/studio/#/templates', '/studio/#/media', '/assets']);
    expect(res.live).toMatchObject({ home: '/', profiles: null, pairings: null });
  });

  it('drops the Studio items when the Studio is off, or none runs here', async () => {
    // No Library without the overlays' pages: the one page it would hold, Assets, is an item.
    const withoutStudio = ['Dashboard', 'Chat', 'Assets', 'Reports', 'Settings'];
    const admin = login('admin');
    const none = (await shell(admin)).json<ShellResponse>();
    expect(none.studio).toEqual({ enabled: false });
    expect(labels(none)).toEqual(withoutStudio);

    studio(false);
    const off = (await shell(admin)).json<ShellResponse>();
    expect(off.studio).toEqual({ enabled: false });
    expect(labels(off)).toEqual(withoutStudio);
    const operator = (await shell(login('operator'))).json<ShellResponse>();
    expect(labels(operator)).toEqual(withoutStudio);
    expect([off.files, operator.files]).toEqual([[], []]);
    expect(operator.settings.map((t) => t.label)).toEqual(['My account']);
    expect(off.settings.some((t) => t.id.startsWith('studio-'))).toBe(false);
    expect(shellAccountLinks('admin', true)).toEqual([{ id: 'profile', label: 'Account & security', href: '/profile' }]);
  });

  it('carries only same-origin absolute paths and nothing secret', async () => {
    studio(true);
    const cookieHeader = login('admin');
    const res = await shell(cookieHeader);
    const body = res.json<ShellResponse>();
    const operator = (await shell(login('operator'))).json<ShellResponse>();
    const hrefs = [...body.nav, ...body.settings, ...body.files, ...operator.nav, ...operator.account, ...operator.settings].map((item) => item.href);
    expect(operator.account).toHaveLength(1);
    for (const href of [...hrefs, body.logout.path, body.logout.csrf.from, body.logout.next, body.live.path, body.live.home, body.live.profiles, body.live.pairings]) {
      expect(href).toMatch(/^\/(?!\/)[^\\\u0000-\u001f]*$/);
    }
    const session = repos.authSessions.touch(cookieHeader.split('=')[1]!)!;
    expect(res.body).not.toContain(session.csrfToken);
    expect(res.body).not.toContain(cookieHeader.split('=')[1]!);
    expect(Object.keys(body).sort()).toEqual(['account', 'brand', 'edition', 'files', 'live', 'logout', 'nav', 'settings', 'studio', 'user', 'version']);
    expect(Object.keys(body.user).sort()).toEqual(['role', 'username']);
  });

  it('is read-only', async () => {
    const cookieHeader = login('admin');
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
      const res = await app.inject({ method, url: '/api/pro/shell', headers: { cookie: cookieHeader } });
      expect(res.statusCode).toBeGreaterThanOrEqual(400);
    }
  });

  it('describes a sign-out that works from a page of this origin (the Studio\'s Log out)', async () => {
    const cookieHeader = login('operator');
    const { logout } = (await shell(cookieHeader)).json<ShellResponse>();

    // Without the CSRF token the sign-out is refused, and the person stays signed in.
    const refused = await app.inject({ method: logout.method, url: logout.path, headers: { cookie: cookieHeader } });
    expect(refused.statusCode).toBe(403);
    expect((await shell(cookieHeader)).statusCode).toBe(200);

    // As described: the token from `csrf.from`, sent in `csrf.header`; no body.
    const me = await app.inject({ method: 'GET', url: logout.csrf.from, headers: { cookie: cookieHeader } });
    const token = me.json<Record<string, string>>()[logout.csrf.field]!;
    expect(token).toBeTruthy();
    const out = await app.inject({ method: logout.method, url: logout.path, headers: { cookie: cookieHeader, [logout.csrf.header]: token } });
    expect(out.statusCode).toBe(200);
    expect(String(out.headers['set-cookie'])).toMatch(new RegExp(`^${SESSION_COOKIE}=;`));
    expect((await shell(cookieHeader)).statusCode).toBe(401);
    expect(logout.next).toBe('/login');
  });
});

describe('GET /api/pro/status', () => {
  it('needs a signed-in person, is never cached and is read-only', async () => {
    expect((await status()).statusCode).toBe(401);
    expect((await status()).json()).toEqual({ error: 'Not logged in', code: 'unauthenticated' });
    const cookieHeader = login('operator');
    const res = await status(cookieHeader);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
      expect((await app.inject({ method, url: '/api/pro/status', headers: { cookie: cookieHeader } })).statusCode).toBeGreaterThanOrEqual(400);
    }
  });

  it('gives every profile with its live situation, the default one first, and only what the header shows', async () => {
    summaries = [
      summary('club', 'Miami or Bust', { color: '#E11D48', status: 'live', startedAt: '2026-12-10T21:30:00.000Z', live: 2 }),
      summary('default', 'Main', { testMode: true }),
    ];
    const body = (await status(login('operator'))).json<ShellStatusResponse>();
    expect(body).toEqual({
      profiles: [
        { id: 'default', name: 'Main', color: null, status: 'offline', startedAt: null, testMode: true },
        { id: 'club', name: 'Miami or Bust', color: '#E11D48', status: 'live', startedAt: '2026-12-10T21:30:00.000Z', testMode: false },
      ],
      pairings: [],
    });
  });

  it('gives an admin the pairing requests that still wait, newest first; nobody else any', async () => {
    pairings = [
      pairing('p-old', { appName: 'CTD Overlay', code: 'AAA-111', createdAt: new Date(Date.now() - 300_000).toISOString() }),
      pairing('p-gone', { expiresAt: new Date(Date.now() - 1000).toISOString() }),
      pairing('p-new'),
    ];
    const admin = (await status(login('admin'))).json<ShellStatusResponse>();
    expect(admin.pairings.map((p) => p.id)).toEqual(['p-new', 'p-old']);
    expect(admin.pairings[0]).toEqual({ id: 'p-new', appName: 'CTD OBS plugin', code: 'KQ7-2MX', expiresAt: pairings[2]!.expiresAt });
    // Not the address it came from, nor what it asked for.
    expect(JSON.stringify(admin)).not.toContain('192.0.2.7');
    expect(JSON.stringify(admin)).not.toContain('status:read');

    const operator = await status(login('operator'));
    expect(operator.json<ShellStatusResponse>().pairings).toEqual([]);
    expect(operator.body).not.toContain('KQ7-2MX');
    // The role decides, whatever list is handed in.
    expect(shellStatus('operator', summaries, pairings, Date.now()).pairings).toEqual([]);
  });

  it('Relay Max: says how video is in one word while it is on, with where to read more for an admin only; never in Relay Pro', async () => {
    const config = services.config as { edition?: string };
    const bound = (env: NodeJS.ProcessEnv) => {
      const engine = createObs({ config: { dataDir: '/nonexistent/relay-shell-test', logLevel: 'info' }, log: pino({ level: 'silent' }), env, settings: repos.settings });
      bindObs(services, engine);
      return engine;
    };
    const video = async (who: string) => (await status(who)).json<ShellStatusResponse>().video;
    const admin = login('admin', 'alex');
    const op = login('operator');
    config.edition = 'max';
    expect(await video(admin)).toBeUndefined(); // no engine here
    bound({ RELAY_PRO_OBS: '0' });
    expect(await video(admin)).toBeUndefined(); // switched off
    const engine = bound({ RELAY_PRO_OBS: '1' });
    const real = engine.status();
    const says = (more: Partial<ServerObsStatus>) => {
      engine.status = () => ({ ...real, enabled: true, since: '2026-12-10T21:30:00.000Z', problem: null, ...more }) as ReturnType<typeof engine.status>;
    };
    says({ state: 'restarting', health: null });
    expect(await video(admin)).toEqual({ label: 'Restarting', tone: 'warn', pulse: true, quiet: false, href: '/settings?tab=health' });
    expect(await video(op)).toEqual({ label: 'Restarting', tone: 'warn', pulse: true, quiet: false });
    says({ state: 'stopped', problem: 'the picture could not start: /secret/path' });
    expect(await video(op)).toEqual({ label: 'Problem', tone: 'danger', pulse: false, quiet: false }); // the word, never the reason
    config.edition = 'pro';
    expect(await video(admin)).toBeUndefined();
  });
});

describe('the menu (shared/shell.ts)', () => {
  it('has unique ids, and Studio items only under /studio/', () => {
    expect(new Set(SHELL_NAV.map((item) => item.id)).size).toBe(SHELL_NAV.length);
    for (const item of SHELL_NAV) {
      expect(item.href.startsWith('/studio/#/')).toBe(item.studio);
      // Overlay enforces its own permissions: a Studio item is never hidden by Relay's role.
      if (item.studio) expect(item.adminOnly).toBe(false);
    }
  });

  it('Relay Max: every address a person may have kept is marked on one of the five, and on one tab or section', () => {
    const nav = (address: string) => shellCurrent(SHELL_NAV_MAX, address)?.label;
    const marked: Record<string, string> = {
      '/': 'Studio',
      '/status': 'Studio',
      '/chat': 'Studio',
      '/obs': 'Studio',
      '/obs/scenes': 'Studio',
      '/studio/#/live': 'Studio',
      '/studio/#/shows/12': 'Shows',
      '/library': 'Library',
      '/studio/#/overlays': 'Library',
      '/studio/#/overlays/takeover': 'Library',
      '/studio/#/templates': 'Library',
      '/studio/#/media': 'Library',
      '/assets': 'Library',
      '/recordings': 'Library',
      '/reports': 'Reports',
      '/settings': 'Settings',
      '/destinations': 'Settings',
      '/accounts': 'Settings',
      '/profile': 'Settings',
      '/profiles': 'Settings',
      '/studio/#/connections': 'Settings',
      '/studio/#/connections/twitch': 'Settings',
      '/studio/#/settings': 'Settings',
      '/studio/#/settings/templates': 'Settings',
    };
    for (const [address, label] of Object.entries(marked)) expect([address, nav(address)]).toEqual([address, label]);
    expect(nav('/nope')).toBeUndefined();
    expect(nav('/studio/#/nope')).toBeUndefined();
    for (const list of [shellFiles(true, 'max'), shellSettings('admin', true, 'max')]) {
      expect(new Set(list.map((i) => i.id)).size).toBe(list.length);
      for (const item of list) expect(shellCurrent(list, item.href)).toBe(item);
    }
  });

  it('Relay Pro: every address a person may have kept is marked on one of the seven, and on one tab or section', () => {
    expect(SHELL_NAV_PRO.map((i) => i.id)).toEqual(['dashboard', 'live', 'chat', 'shows', 'library', 'assets', 'reports', 'settings']);
    for (const role of ['admin', 'operator'] as const) {
      expect(shellNav(role, true, 'pro')).toEqual(shellNav(role, true));
      expect(shellNav(role, true).map((i) => i.label)).toEqual(['Dashboard', 'Live', 'Chat', 'Shows', 'Library', 'Reports', 'Settings']);
    }
    const nav = (address: string) => shellCurrent(shellNav('admin', true), address)?.label;
    const marked: Record<string, string> = {
      '/': 'Dashboard',
      '/studio/#/live': 'Live',
      '/chat': 'Chat',
      '/studio/#/shows/12': 'Shows',
      '/library': 'Library',
      '/studio/#/overlays/takeover': 'Library',
      '/studio/#/templates': 'Library',
      '/studio/#/media': 'Library',
      '/assets': 'Library',
      '/reports': 'Reports',
      '/settings': 'Settings',
      '/destinations': 'Settings',
      '/accounts': 'Settings',
      '/profile': 'Settings',
      '/profiles': 'Settings',
      '/studio/#/connections/twitch': 'Settings',
      '/studio/#/settings/templates': 'Settings',
    };
    for (const [address, label] of Object.entries(marked)) expect([address, nav(address)]).toEqual([address, label]);
    // Nothing of Relay Max's: no Studio screen, no Switcher, no recordings, no Video or Health.
    for (const address of ['/status', '/obs', '/recordings', '/nope']) expect([address, nav(address)]).toEqual([address, undefined]);
    for (const list of [shellFiles(true), shellSettings('admin', true)]) {
      expect(new Set(list.map((i) => i.id)).size).toBe(list.length);
      for (const item of list) expect(shellCurrent(list, item.href)).toBe(item);
    }
    const sections = shellSettings('admin', true).map((i) => i.id);
    expect(sections).toContain('obs');
    for (const id of ['video', 'health']) expect(sections).not.toContain(id);
    expect([...new Set(shellSettings('admin', true).map((i) => i.group))]).toEqual(['Streaming', 'OBS', 'Overlays', 'Server', 'You']);
  });

  // Overlay's tests draw their pages with a copy of this answer too.
  const copy = new URL('../../../../../overlay/test/relay-max-shell.js', import.meta.url);
  it.skipIf(!existsSync(copy))('Relay Pro: is what Overlay\'s tests stand in for it with (overlay/test/relay-max-shell.js: proShell)', async () => {
    const { proShell } = (await import(/* @vite-ignore */ copy.href)) as { proShell: (base: object) => { nav: unknown; account: unknown; settings: unknown; files: unknown } };
    for (const role of ['admin', 'operator'] as const) {
      const { nav, account, settings, files } = proShell({ user: { username: 'x', role } });
      expect({ nav, account, settings, files }).toEqual({ nav: shellNav(role, true), account: shellAccountLinks(role, true), settings: shellSettings(role, true), files: shellFiles(true) });
    }
  });
});
