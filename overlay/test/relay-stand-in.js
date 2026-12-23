// A stand-in for Relay Pro in front of Overlay, for the admin UI's tests of what a person who came
// through Relay Pro sees (the part of ui-pro-shell.test.js's that signs who is asking).
//
// Overlay runs in managed mode, and in front of it is what Relay's proxy does: /studio/… goes on
// with the prefix taken off and the signed identity of the person signed in to Relay. With
// { header: true } Relay's own answers for its header are there too (GET /api/pro/shell, GET
// /api/pro/status, its fonts), so the Studio draws Relay Pro's header; without, they are not
// (404) and the Studio keeps its own header. Relay's own pages are never here.
// A test of something Relay itself answers gives it: shell(answer) → the header's answer to use
// (Relay Max's, say), and routes(req, res, at, json) → true when it answered a request outside
// /studio/ (a route of Relay's own).
//
// { edition: 'max' } is Relay Max: the header's answer is Relay Max's (relay-max-shell.js: its menu
// of five, the Library's tabs, the sections of Settings, where the Switcher is), and Overlay is
// started with its name (SKP_PRODUCT_NAME), as Relay starts it. Relay Pro otherwise, named the
// same way.
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startPlatform } from '../src/app.js';
import { IDENTITY_HEADER } from '../src/auth/relay-identity.js';
import { loadConfig } from '../src/config.js';
import { maxShell } from './relay-max-shell.js';
import { defer, FIXTURE_TEMPLATES, memoryLogger, tempDir } from './helpers.js';

export const PREFIX = '/studio';
export const ADMIN = { uid: '6f1c3a2e-0000-4000-8000-000000000001', name: 'juan', role: 'admin', owner: true };
export const OPERATOR = { uid: '6f1c3a2e-0000-4000-8000-000000000002', name: 'alex', role: 'operator', owner: false };

// Relay's fonts, when this is Relay Pro's checkout (overlay/ beside relay/).
const FONTS = fileURLToPath(new URL('../../relay/web/public/fonts/', import.meta.url));
const MARK = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="#1e6bff"/></svg>';

// The header's answer as Relay serves it to this person (relay/shared/shell.ts): the admin pages
// for an admin; for anyone else their settings (the Studio's two tabs) in the account menu.
function shellFor(who, edition = 'pro') {
  const admin = who.role === 'admin';
  if (edition === 'max') return maxShell(shellFor(who));
  const nav = [
    ['dashboard', 'Dashboard', '/'], ['live', 'Live', '/studio/#/live'], ['chat', 'Chat', '/chat'], ['shows', 'Shows', '/studio/#/shows'],
    ['overlays', 'Overlays', '/studio/#/overlays'], ['templates', 'Templates', '/studio/#/templates'], ['media', 'Media', '/studio/#/media'],
    ['destinations', 'Destinations', '/destinations'], ['accounts', 'Accounts', '/accounts'], ['reports', 'Reports', '/reports'], ['settings', 'Settings', '/settings'], ['profile', 'My account', '/profile'],
  ].filter(([id]) => admin || !['destinations', 'accounts', 'settings'].includes(id)).map(([id, label, href]) => ({ id, label, href }));
  return {
    brand: PRODUCT[edition],
    edition,
    user: { username: who.name, role: who.role },
    nav,
    account: admin ? [] : [{ id: 'studio-settings', label: 'Settings', href: '/studio/#/settings' }],
    settings: [
      ...(admin ? [{ id: 'general', label: 'General', href: '/settings?tab=general' }] : []),
      { id: 'studio-settings', label: 'Overlays', href: '/studio/#/settings' }, { id: 'studio-connections', label: 'Connections', href: '/studio/#/connections' },
      ...(admin ? [{ id: 'api', label: 'API', href: '/settings?tab=api' }] : []),
    ],
    files: [{ id: 'media', label: 'For overlays', href: '/studio/#/media' }, { id: 'assets', label: 'For OBS', href: '/assets' }],
    logout: { method: 'POST', path: '/api/auth/logout', csrf: { header: 'x-csrf-token', from: '/api/auth/me', field: 'csrfToken' }, next: '/login' },
    studio: { enabled: true },
    live: { path: '/api/pro/status', everyMs: 5000, profileKey: 'ctd.profile', home: '/', profiles: admin ? '/profiles' : null, pairings: admin ? '/settings?tab=api' : null },
    version: { version: '0.2.120', commit: 'd6b0c9e', buildDate: '2026-12-10T21:00:00.000Z', apiRevision: '1.22' },
  };
}
export const PRODUCT = { pro: 'Relay Pro', max: 'Relay Max' };
const STATUS = { profiles: [{ id: 'default', name: 'Main', color: null, status: 'offline', startedAt: null, testMode: false }], pairings: [] };

// → { platform, url, as, setStatus }: the platform, the stand-in's address, the person as the
// platform's own functions take them (the account the first request through Relay made), and
// setStatus(body): what GET /api/pro/status answers from now on. env: more SKP_* settings for
// Overlay. shell(answer): the header's answer, changed; routes(req, res, at, json): more routes of
// Relay's, true when it answered. edition: 'pro' or 'max'.
export async function relayPro(t, who, { header = false, env = {}, edition = 'pro', shell = (answer) => answer, routes = () => false } = {}) {
  let status = STATUS; // what Relay says of its profiles now: setStatus() changes it (a profile goes live)
  const root = tempDir(t);
  const secret = randomBytes(32);
  const file = path.join(root, 'relay-identity.key');
  writeFileSync(file, `${secret.toString('hex')}\n`, { mode: 0o600 });
  const config = loadConfig({
    argv: ['--port', '0'],
    env: {
      SKP_DATA_DIR: path.join(root, 'data'), SKP_CONFIG_DIR: path.join(root, 'config'), SKP_EXPOSURE: 'lan', SKP_HOST: '127.0.0.1',
      SKP_TRUST_PROXY: '127.0.0.1,::1', SKP_BASE_PATH: PREFIX, SKP_RELAY_IDENTITY_FILE: file, SKP_PRODUCT_NAME: PRODUCT[edition], ...env,
    },
  });
  const platform = await startPlatform(config, { log: memoryLogger().log, scrypt: { N: 1024 }, templateDirs: [FIXTURE_TEMPLATES] });
  defer(t, () => platform.stop());
  const target = new URL(platform.url);
  const json = (res, status, body) => res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
  const server = http.createServer((req, res) => {
    if (!req.url.startsWith(`${PREFIX}/`)) {
      const at = new URL(req.url, 'http://relay.invalid').pathname;
      if (routes(req, res, at, json)) return;
      req.resume();
      if (header && req.method === 'GET' && at === '/api/pro/shell') json(res, 200, shell(shellFor(who, edition)));
      else if (header && req.method === 'GET' && at === '/api/pro/status') json(res, 200, status);
      else if ((at === '/favicon.ico' || (header && at === '/favicon.svg'))) res.writeHead(200, { 'content-type': 'image/svg+xml' }).end(MARK);
      else if (header && /^\/fonts\/[\w-]+\.woff2$/.test(at)) {
        const font = path.join(FONTS, path.basename(at));
        res.writeHead(200, { 'content-type': 'font/woff2' }).end(existsSync(font) ? readFileSync(font) : '');
      } else res.writeHead(404).end();
      return;
    }
    const asked = req.url.slice(PREFIX.length);
    const headers = { ...req.headers, host: target.host, 'x-forwarded-for': '192.168.1.10', 'x-forwarded-proto': 'http', 'x-forwarded-host': req.headers.host, 'x-forwarded-prefix': PREFIX };
    if (headers.origin === `http://${req.headers.host}`) headers.origin = target.origin;
    const iat = Date.now();
    const body = `v1.${Buffer.from(JSON.stringify({ v: 1, sid: 'sid-00000001-abcdefghij', ...who, iat, exp: iat + 30_000, jti: randomBytes(16).toString('base64url'), m: req.method, p: asked })).toString('base64url')}`;
    headers[IDENTITY_HEADER] = `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
    const forwarded = http.request({ host: target.hostname, port: target.port, method: req.method, path: asked, headers }, (up) => {
      res.writeHead(up.statusCode, up.headers);
      up.pipe(res);
    });
    forwarded.on('error', () => res.destroy());
    req.pipe(forwarded);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  defer(t, () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  const url = `http://127.0.0.1:${server.address().port}`;
  // The first request through Relay makes the person's account here: the one a token belongs to.
  assert.equal((await fetch(`${url}${PREFIX}/api/v1/tokens`)).status, 200);
  const user = platform.auth.users.list().find((u) => u.username === who.name);
  return { platform, url, as: { kind: 'relay', user }, setStatus: (next) => { status = next; } };
}
