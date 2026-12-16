// GET /api/pro/shell (Relay Pro §9, one interface): the menu both halves show, per role and Studio
// state, and the sign-out it describes, done the way a Studio page would do it.

import crypto from 'node:crypto';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../../../../shared/api.js';
import { SHELL_NAV, type ShellResponse } from '../../../../shared/shell.js';
import type { Role } from '../../../../shared/types.js';
import type { AppConfig } from '../../config.js';
import { openDatabase } from '../../db/database.js';
import { createRepos } from '../../db/repos.js';
import { createSecretBox } from '../../security/secretbox.js';
import type { AppServices, Repos } from '../../services.js';
import { bindStudio, type Studio } from '../../studio/index.js';
import authPlugin from '../auth-plugin.js';
import authRoutes from './auth.js';
import shellRoutes from './shell.js';

let app: FastifyInstance;
let repos: Repos;
let services: AppServices;

beforeEach(async () => {
  const secretBox = createSecretBox(crypto.randomBytes(32));
  repos = createRepos(openDatabase(':memory:'), secretBox);
  services = { config: { tlsMode: 'off', version: 'test' } as AppConfig, log: pino({ level: 'silent' }), repos, secretBox } as unknown as AppServices;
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
      user: { username: 'alex', role: 'admin' },
      nav: [
        { id: 'dashboard', label: 'Dashboard', href: '/' },
        { id: 'live', label: 'Live', href: '/studio/#/live' },
        { id: 'shows', label: 'Shows', href: '/studio/#/shows' },
        { id: 'overlays', label: 'Overlays', href: '/studio/#/overlays' },
        { id: 'templates', label: 'Templates', href: '/studio/#/templates' },
        { id: 'media', label: 'Media', href: '/studio/#/media' },
        { id: 'chat', label: 'Chat', href: '/chat' },
        { id: 'reports', label: 'Reports', href: '/reports' },
        { id: 'destinations', label: 'Destinations', href: '/destinations' },
        { id: 'accounts', label: 'Accounts', href: '/accounts' },
        { id: 'assets', label: 'Assets', href: '/assets' },
        { id: 'settings', label: 'Settings', href: '/settings' },
        { id: 'profile', label: 'Profile', href: '/profile' },
      ],
      logout: { method: 'POST', path: '/api/auth/logout', csrf: { header: 'x-csrf-token', from: '/api/auth/me', field: 'csrfToken' }, next: '/login' },
      studio: { enabled: true },
    });
  });

  it('gives an operator Relay\'s items as its own menu does, and every Studio item', async () => {
    studio(true);
    const res = (await shell(login('operator'))).json<ShellResponse>();
    expect(res.user).toEqual({ username: 'operator', role: 'operator' });
    expect(labels(res)).toEqual(['Dashboard', 'Live', 'Shows', 'Overlays', 'Templates', 'Media', 'Chat', 'Reports', 'Assets', 'Profile']);
  });

  it('drops the Studio items when the Studio is off, or none runs here', async () => {
    const withoutStudio = ['Dashboard', 'Chat', 'Reports', 'Destinations', 'Accounts', 'Assets', 'Settings', 'Profile'];
    const admin = login('admin');
    const none = (await shell(admin)).json<ShellResponse>();
    expect(none.studio).toEqual({ enabled: false });
    expect(labels(none)).toEqual(withoutStudio);

    studio(false);
    const off = (await shell(admin)).json<ShellResponse>();
    expect(off.studio).toEqual({ enabled: false });
    expect(labels(off)).toEqual(withoutStudio);
    expect(labels((await shell(login('operator'))).json<ShellResponse>())).toEqual(['Dashboard', 'Chat', 'Reports', 'Assets', 'Profile']);
  });

  it('carries only same-origin absolute paths and nothing secret', async () => {
    studio(true);
    const cookieHeader = login('admin');
    const res = await shell(cookieHeader);
    const body = res.json<ShellResponse>();
    for (const href of [...body.nav.map((item) => item.href), body.logout.path, body.logout.csrf.from, body.logout.next]) {
      expect(href).toMatch(/^\/(?!\/)[^\\\u0000-\u001f]*$/);
    }
    const session = repos.authSessions.touch(cookieHeader.split('=')[1]!)!;
    expect(res.body).not.toContain(session.csrfToken);
    expect(res.body).not.toContain(cookieHeader.split('=')[1]!);
    expect(Object.keys(body).sort()).toEqual(['brand', 'logout', 'nav', 'studio', 'user']);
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
