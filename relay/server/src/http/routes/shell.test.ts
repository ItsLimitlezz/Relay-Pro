// GET /api/pro/shell (Relay Pro §9, one interface): the menu both halves show, per role and Studio
// state, and the sign-out it describes, done the way a Studio page would do it. GET /api/pro/status:
// the live side of the header (profiles, pairing requests) for a page without Relay's live socket.

import crypto from 'node:crypto';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../../../../shared/api.js';
import type { ServerObsStatus } from '../../../../shared/server-obs.js';
import { SHELL_NAV, shellAccountLinks, shellStatus, type ShellResponse, type ShellStatusResponse } from '../../../../shared/shell.js';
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
        { id: 'overlays', label: 'Overlays', href: '/studio/#/overlays' },
        { id: 'templates', label: 'Templates', href: '/studio/#/templates' },
        { id: 'media', label: 'Media', href: '/studio/#/media' },
        { id: 'destinations', label: 'Destinations', href: '/destinations' },
        { id: 'accounts', label: 'Accounts', href: '/accounts' },
        { id: 'reports', label: 'Reports', href: '/reports' },
        { id: 'settings', label: 'Settings', href: '/settings' },
        { id: 'profile', label: 'My account', href: '/profile' },
      ],
      account: [],
      // One Settings page and one Media page: the Studio's pages are tabs among Relay's.
      settings: [
        { id: 'general', label: 'General', href: '/settings?tab=general' },
        { id: 'remote', label: 'Remote access', href: '/settings?tab=remote' },
        { id: 'https', label: 'HTTPS', href: '/settings?tab=https' },
        { id: 'obs', label: 'OBS setup', href: '/settings?tab=obs' },
        { id: 'apps', label: 'Developer apps', href: '/settings?tab=apps' },
        { id: 'users', label: 'Users', href: '/settings?tab=users' },
        { id: 'studio-settings', label: 'Overlays', href: '/studio/#/settings' },
        { id: 'studio-connections', label: 'Connections', href: '/studio/#/connections' },
        { id: 'overlay', label: 'Basic chat overlay', href: '/settings?tab=overlay' },
        { id: 'spotify', label: 'Spotify', href: '/settings?tab=spotify' },
        { id: 'transcoding', label: 'Transcoding', href: '/settings?tab=transcoding' },
        { id: 'api', label: 'API', href: '/settings?tab=api' },
        { id: 'audit', label: 'Audit log', href: '/settings?tab=audit' },
        { id: 'advanced', label: 'Advanced', href: '/settings?tab=advanced' },
        { id: 'about', label: 'About', href: '/settings?tab=about' },
      ],
      files: [
        { id: 'media', label: 'For overlays', href: '/studio/#/media' },
        { id: 'assets', label: 'For OBS', href: '/assets' },
      ],
      logout: { method: 'POST', path: '/api/auth/logout', csrf: { header: 'x-csrf-token', from: '/api/auth/me', field: 'csrfToken' }, next: '/login' },
      studio: { enabled: true },
      live: { path: '/api/pro/status', everyMs: 5000, profileKey: 'ctd.profile', home: '/', profiles: '/profiles', pairings: '/settings?tab=api' },
      version: { version: 'test', commit: null, buildDate: null, apiRevision: API_REVISION },
    });
  });

  // Relay Max: the CTD OBS item, which the Studio's header draws from this answer.
  describe('the CTD OBS item (Relay Max)', () => {
    /** R1's CTD OBS service, bound as main() binds it; never started (no process, no file). */
    const obs = (env: NodeJS.ProcessEnv = {}) => bindObs(services, createObs({ config: { dataDir: '/nonexistent/relay-shell-test', logLevel: 'info' }, log: pino({ level: 'silent' }), env, settings: repos.settings }));
    beforeEach(() => {
      (services.config as { edition?: string }).edition = 'max';
    });

    it('is Relay Max by name, and says so for the Studio\'s header', async () => {
      const res = (await shell(login('admin'))).json<ShellResponse>();
      expect(res.brand).toBe('Relay Max');
      expect(res.edition).toBe('max');
      // Its two words for the engine, for the Studio and the Switcher's own page to write.
      expect(res.words).toEqual({ switcher: 'Switcher', video: 'video' });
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

    it('with CTD OBS off the answer is byte for byte what it is with none on this server', async () => {
      studio(true);
      const admin = login('admin', 'alex');
      const op = login('operator');
      const before = [(await shell(admin)).body, (await shell(op)).body];
      obs(); // bound, switched off
      expect([(await shell(admin)).body, (await shell(op)).body]).toEqual(before);
      expect(before.join()).not.toMatch(/obs/i);
    });

    it('while it is on (RELAY_PRO_OBS=1 or the Settings switch), admins and operators get it: after Media, a page at /obs/', async () => {
      studio(true);
      obs({ RELAY_PRO_OBS: '1' });
      const admin = (await shell(login('admin', 'alex'))).json<ShellResponse>();
      expect(labels(admin)).toEqual(['Dashboard', 'Live', 'Chat', 'Shows', 'Overlays', 'Templates', 'Media', 'Switcher', 'Destinations', 'Accounts', 'Reports', 'Settings', 'My account']);
      expect(admin.nav.find((i) => i.id === 'obs')).toEqual({ id: 'obs', label: 'Switcher', href: '/obs/' });
      // With video on, the account menu has what Record has recorded, for both roles. It is not an
      // item of the main menu, which fills its row at 1280 px as it is.
      expect(admin.account).toContainEqual({ id: 'recordings', label: 'Recordings', href: '/recordings' });
      expect(admin.nav.map((i) => i.id)).not.toContain('recordings');
      const operator = (await shell(login('operator'))).json<ShellResponse>();
      expect(labels(operator)).toEqual(['Dashboard', 'Live', 'Chat', 'Shows', 'Overlays', 'Templates', 'Media', 'Switcher', 'Reports', 'My account']);
      expect(operator.account[0]).toEqual({ id: 'recordings', label: 'Recordings', href: '/recordings' });
      // Nothing else in the answer changes with it, but where the Studio's overlays are for the Switcher (below).
      const { nav: _nav, ...rest } = admin;
      expect(Object.keys(rest).sort()).toEqual(['account', 'brand', 'edition', 'files', 'live', 'logout', 'settings', 'studio', 'user', 'version', 'videoOverlays', 'words']);
    });

    it('says where the Studio\'s overlays are for the Switcher ("Add to the Switcher"): only while the Studio and video are both on', async () => {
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
      // Both: said to the roles the Switcher is for, as a path of this origin and nothing else.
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
      expect(labels((await shell(admin)).json<ShellResponse>())).not.toContain('Switcher');
      expect((await shell(admin)).json<ShellResponse>().account.map((i) => i.id)).not.toContain('recordings');
      repos.settings.set(OBS_SETTINGS_KEY, { enabled: true });
      expect(labels((await shell(admin)).json<ShellResponse>())).toEqual(['Dashboard', 'Chat', 'Switcher', 'Destinations', 'Accounts', 'Assets', 'Reports', 'Settings', 'My account']);
      repos.settings.set(OBS_SETTINGS_KEY, { enabled: false });
      expect(labels((await shell(admin)).json<ShellResponse>())).not.toContain('Switcher');
    });
  });

  it('names the build that is running, for the footer', async () => {
    (services.config as { build?: unknown }).build = { commit: 'd6b0c9e', date: '2026-12-10T21:00:00.000Z' };
    const res = (await shell(login('operator'))).json<ShellResponse>();
    expect(res.version).toEqual({ version: 'test', commit: 'd6b0c9e', buildDate: '2026-12-10T21:00:00.000Z', apiRevision: API_REVISION });
  });

  it('gives an operator Relay\'s items as its own menu does, and every Studio item', async () => {
    studio(true);
    const res = (await shell(login('operator'))).json<ShellResponse>();
    expect(res.user).toEqual({ username: 'operator', role: 'operator' });
    expect(labels(res)).toEqual(['Dashboard', 'Live', 'Chat', 'Shows', 'Overlays', 'Templates', 'Media', 'Reports', 'My account']);
    // No Settings item for them: their settings (the overlays' two tabs) are in their account menu
    // instead. The tabs for admins are not offered.
    expect(res.account).toEqual([{ id: 'studio-settings', label: 'Settings', href: '/studio/#/settings' }]);
    expect(res.settings.map((t) => t.label)).toEqual(['Overlays', 'Connections']);
    expect(res.files.map((t) => t.href)).toEqual(['/studio/#/media', '/assets']);
    expect(res.live).toMatchObject({ home: '/', profiles: null, pairings: null });
  });

  it('drops the Studio items when the Studio is off, or none runs here', async () => {
    const withoutStudio = ['Dashboard', 'Chat', 'Destinations', 'Accounts', 'Assets', 'Reports', 'Settings', 'My account'];
    const admin = login('admin');
    const none = (await shell(admin)).json<ShellResponse>();
    expect(none.studio).toEqual({ enabled: false });
    expect(labels(none)).toEqual(withoutStudio);

    studio(false);
    const off = (await shell(admin)).json<ShellResponse>();
    expect(off.studio).toEqual({ enabled: false });
    expect(labels(off)).toEqual(withoutStudio);
    const operator = (await shell(login('operator'))).json<ShellResponse>();
    expect(labels(operator)).toEqual(['Dashboard', 'Chat', 'Assets', 'Reports', 'My account']);
    expect(operator.account).toEqual([]);
    expect(shellAccountLinks('admin', true)).toEqual([]);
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
});
