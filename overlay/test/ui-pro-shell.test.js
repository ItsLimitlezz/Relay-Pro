// Relay Pro's header in the Studio (src/ui/pro-shell.js, app.js): through Relay Pro (managed mode)
// the admin UI draws Relay's header from GET /api/pro/shell, its name, its menu in order, the item
// of the page shown (Settings for the Studio's own Settings and Connections), Relay's account menu
// with a Log out that signs out of Relay; the answer is untrusted (only same-origin paths, labels
// as text); with no shell to be had it keeps its own header; outside managed mode nothing is asked
// and nothing changes. In a real browser, behind a stand-in for Relay at /studio/.
import { maxShell } from './relay-max-shell.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startPlatform } from '../src/app.js';
import { IDENTITY_HEADER } from '../src/auth/relay-identity.js';
import { loadConfig } from '../src/config.js';
import { overlayName, productName, relayName, setRelayPro, switcherName } from '../src/ui/names.js';
import { BRAND_KEY, BRANDS, currentItem, currentProfileId, forget, formatDuration, FRAME_KEY, liveProfilesText, pairingText, pendingPairings, readKept, readShell, readStatus, recall, remember, REPO_URL, routeOf, safePath, sameShell, showLiveSummary, signInAddress, versionLabel } from '../src/ui/pro-shell.js';
import { profileWords } from '../src/ui/streams.js';
import { browserSkip, launchBrowser } from './cdp.js';
import { defer, FIXTURE_TEMPLATES, memoryLogger, signedIn, tempDir, TESTBED } from './helpers.js';

const PASSWORD = 'correct horse battery staple';
const PREFIX = '/studio';
const CLIENT = '192.168.1.10'; // the person, on Relay's network
const CSRF = 'relay-csrf-token-for-this-session';
const OWNER = { uid: '6f1c3a2e-0000-4000-8000-000000000001', name: 'juan', role: 'admin', owner: true };
const opts = { skip: browserSkip, timeout: 180000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// The page's problems, less the one the testbed causes on purpose: its "broken" transition's file
// isn't a video, and a preview of it says so once it has come that far (sdk-browser.test.js too).
const problems = (page) => page.problems.filter((p) => !/\[skp\] failed to load \/o\/[^/]+\/t\/[0-9a-f]+\/template\.css$/.test(p));

// The menu as Relay serves it to an admin with the Studio on (relay/shared/shell.ts).
const NAV = [
  ['dashboard', 'Dashboard', '/'],
  ['live', 'Live', '/studio/#/live'],
  ['chat', 'Chat', '/chat'],
  ['shows', 'Shows', '/studio/#/shows'],
  ['overlays', 'Overlays', '/studio/#/overlays'],
  ['templates', 'Templates', '/studio/#/templates'],
  ['media', 'Media', '/studio/#/media'],
  ['destinations', 'Destinations', '/destinations'],
  ['accounts', 'Accounts', '/accounts'],
  ['reports', 'Reports', '/reports'],
  ['settings', 'Settings', '/settings'],
  ['profile', 'My account', '/profile'],
].map(([id, label, href]) => ({ id, label, href }));
// The tabs of the one Settings page and of the one Media page: Relay's own, and the Studio's pages among them.
const SETTINGS = [
  { id: 'general', label: 'General', href: '/settings?tab=general' },
  { id: 'studio-settings', label: 'Overlays', href: '/studio/#/settings' },
  { id: 'studio-connections', label: 'Connections', href: '/studio/#/connections' },
  { id: 'api', label: 'API', href: '/settings?tab=api' },
];
const FILES = [{ id: 'media', label: 'For overlays', href: '/studio/#/media' }, { id: 'assets', label: 'For OBS', href: '/assets' }];
const LOGOUT = { method: 'POST', path: '/api/auth/logout', csrf: { header: 'x-csrf-token', from: '/api/auth/me', field: 'csrfToken' }, next: '/login' };
const LIVE = { path: '/api/pro/status', everyMs: 5000, profileKey: 'ctd.profile', home: '/', profiles: '/profiles', pairings: '/settings?tab=api' };
const VERSION = { version: '0.2.120', commit: 'd6b0c9e', buildDate: '2026-12-10T21:00:00.000Z', apiRevision: '1.22' };
const SHELL = { brand: 'Relay Pro', user: { username: 'juan', role: 'admin' }, nav: NAV, account: [], settings: SETTINGS, files: FILES, logout: LOGOUT, studio: { enabled: true }, live: LIVE, version: VERSION };
// What Relay serves an operator: no admin pages, and their Settings (the Studio's two tabs) in the account menu.
const OPERATOR_SHELL = {
  ...SHELL,
  user: { username: 'alex', role: 'operator' },
  nav: NAV.filter((item) => !['destinations', 'accounts', 'settings'].includes(item.id)),
  account: [{ id: 'studio-settings', label: 'Settings', href: '/studio/#/settings' }],
  settings: SETTINGS.filter((item) => item.id.startsWith('studio-')),
  live: { ...LIVE, profiles: null, pairings: null },
};
// The live side as Relay serves it (GET /api/pro/status): one profile, nothing on air.
const MAIN = { id: 'default', name: 'Main', color: null, status: 'offline', startedAt: null, testMode: false };
const STATUS = { profiles: [MAIN], pairings: [] };

// Relay's fonts and stylesheet, when this is Relay Pro's checkout (overlay/ beside relay/).
const FONTS = fileURLToPath(new URL('../../relay/web/public/fonts/', import.meta.url));
const RELAY_CSS = fileURLToPath(new URL('../../relay/web/src/styles.css', import.meta.url));
const RELAY_SHELL = fileURLToPath(new URL('../../relay/shared/shell.ts', import.meta.url));
const MARK = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="#1e6bff"/></svg>';

function sign(secret, claims) {
  const body = `v1.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}

// Overlay, and a stand-in for Relay in front of it. Like Relay's proxy (relay/server/src/studio):
// /studio/… goes to Overlay with the prefix taken off and, in managed mode, the signed identity of
// the person signed in to Relay; signed out, a page load goes to /login?next=… and an API call
// gets 401. Like Relay's own server: GET /api/pro/shell (relay.shell: the answer's body, or a
// function that answers; undefined is a 404), GET /api/auth/me, POST /api/auth/logout, and pages
// at /, /login, /chat… relay.requests is every request it got. relay.who is the person signed in
// to Relay (the owner unless a test says otherwise); relay.slow(path) is how many ms an answer to
// that path is held back (a far-away server), none by default.
async function relayPro(t, { managed = true } = {}) {
  const root = tempDir(t);
  const secret = randomBytes(32);
  const file = path.join(root, 'relay-identity.key');
  writeFileSync(file, `${secret.toString('hex')}\n`, { mode: 0o600 });
  const config = loadConfig({
    argv: ['--port', '0'],
    env: {
      SKP_DATA_DIR: path.join(root, 'data'), SKP_CONFIG_DIR: path.join(root, 'config'), SKP_EXPOSURE: 'lan', SKP_HOST: '127.0.0.1',
      SKP_TRUST_PROXY: '127.0.0.1,::1', SKP_BASE_PATH: PREFIX, ...(managed ? { SKP_RELAY_IDENTITY_FILE: file } : {}),
    },
  });
  const platform = await startPlatform(config, { log: memoryLogger().log, scrypt: { N: 1024 }, templateDirs: [FIXTURE_TEMPLATES] });
  defer(t, () => platform.stop());
  const target = new URL(platform.url);

  const relay = { platform, shell: SHELL, status: STATUS, signedIn: true, logoutStatus: 200, refuse: undefined, requests: [], who: OWNER, slow: undefined };
  const json = (res, status, body, headers = {}) => res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }).end(JSON.stringify(body));
  const page = (res, title) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><link rel="icon" href="/favicon.svg"></head><body><h1>${title}</h1></body></html>`);
  const server = http.createServer((req, res) => {
    const at = new URL(req.url, 'http://relay.invalid').pathname;
    relay.requests.push({ method: req.method, path: at, headers: req.headers, at: Date.now() });
    const ms = relay.slow?.(at) || 0;
    if (ms) setTimeout(() => answer(req, res), ms);
    else answer(req, res);
  });
  function answer(req, res) {
    const url = new URL(req.url, 'http://relay.invalid');
    const at = url.pathname;
    if (at === PREFIX || at.startsWith(`${PREFIX}/`)) {
      if (managed && (!relay.signedIn || relay.refuse?.(at))) {
        // A page load goes to the sign-in page; a script's request (the app's files too) gets 401.
        const dest = req.headers['sec-fetch-dest'];
        const pageLoad = req.method === 'GET' && (typeof dest === 'string' ? dest === 'document' : String(req.headers.accept ?? '').includes('text/html'));
        if (pageLoad) res.writeHead(302, { location: `/login?next=${encodeURIComponent(req.url)}` }).end();
        else json(res, 401, { error: 'Not logged in', code: 'unauthenticated' });
        return;
      }
      const asked = req.url.slice(PREFIX.length) || '/';
      const own = `http://${req.headers.host}`;
      const headers = { ...req.headers, host: target.host, 'x-forwarded-for': CLIENT, 'x-forwarded-proto': 'http', 'x-forwarded-host': req.headers.host, 'x-forwarded-prefix': PREFIX };
      delete headers[IDENTITY_HEADER];
      if (headers.origin === own) headers.origin = target.origin;
      if (managed) {
        const iat = Date.now();
        headers[IDENTITY_HEADER] = sign(secret, { v: 1, sid: 'sid-00000001-abcdefghij', ...relay.who, iat, exp: iat + 30_000, jti: randomBytes(16).toString('base64url'), m: req.method, p: asked });
      }
      const forwarded = http.request({ host: target.hostname, port: target.port, method: req.method, path: asked, headers }, (up) => {
        // The session cookie Relay gave at sign-in, here with the Studio's page.
        const cookie = asked === '/' ? { 'set-cookie': [...[up.headers['set-cookie'] ?? []].flat(), 'ctd_session=relay-session; Path=/; HttpOnly; SameSite=Strict'] } : {};
        res.writeHead(up.statusCode, { ...up.headers, ...cookie });
        up.pipe(res);
      });
      forwarded.on('error', () => res.destroy());
      req.pipe(forwarded);
      return;
    }
    if (/^\/(o|sdk|media)\//.test(at)) {
      const forwarded = http.request({ host: target.hostname, port: target.port, method: req.method, path: req.url, headers: { ...req.headers, host: target.host, 'x-forwarded-for': CLIENT } }, (up) => {
        res.writeHead(up.statusCode, up.headers);
        up.pipe(res);
      });
      forwarded.on('error', () => res.destroy());
      req.pipe(forwarded);
      return;
    }
    req.resume();
    if (at === '/api/pro/shell' && req.method === 'GET') {
      if (typeof relay.shell === 'function') relay.shell(req, res);
      else if (relay.shell === undefined) json(res, 404, { error: 'Not found' });
      else if (!relay.signedIn) json(res, 401, { error: 'Not logged in', code: 'unauthenticated' });
      else json(res, 200, relay.shell);
    } else if (at === '/api/pro/status' && req.method === 'GET') {
      // relay.status: the answer's body, or a function that answers; undefined is a 404.
      if (typeof relay.status === 'function') relay.status(req, res);
      else if (relay.status === undefined) json(res, 404, { error: 'Not found' });
      else if (!relay.signedIn) json(res, 401, { error: 'Not logged in', code: 'unauthenticated' });
      else json(res, 200, relay.status);
    } else if (at === '/api/auth/me' && req.method === 'GET') {
      if (relay.signedIn) json(res, 200, { user: { username: 'juan', role: 'admin' }, csrfToken: CSRF });
      else json(res, 401, { error: 'Not logged in', code: 'unauthenticated' });
    } else if (at === '/api/auth/logout' && req.method === 'POST') {
      if (relay.logoutStatus !== 200) json(res, relay.logoutStatus, { error: 'Relay is busy' });
      else if (relay.signedIn && req.headers['x-csrf-token'] !== CSRF) json(res, 403, { error: 'Invalid or missing CSRF token', code: 'csrf' });
      else {
        relay.signedIn = false;
        json(res, 200, {}, { 'set-cookie': 'ctd_session=; Path=/; Max-Age=0' });
      }
    } else if (at === '/login' && relay.signedIn && url.searchParams.get('next')?.startsWith(`${PREFIX}/`)) {
      // Signed in already: Relay's sign-in page goes on to where the person was going.
      res.writeHead(302, { location: url.searchParams.get('next') }).end();
    } else if (['/', '/login', '/chat', '/profile', '/profiles', '/settings'].includes(at)) {
      page(res, at === '/login' ? 'Relay sign-in' : `Relay ${at}`);
    } else if (at === '/favicon.svg' || at === '/favicon.ico') { // .ico: what a browser asks for until the page names an icon
      res.writeHead(200, { 'content-type': 'image/svg+xml' }).end(MARK);
    } else if (/^\/fonts\/[\w-]+\.woff2$/.test(at)) {
      const font = path.join(FONTS, path.basename(at));
      res.writeHead(200, { 'content-type': 'font/woff2' }).end(existsSync(font) ? readFileSync(font) : '');
    } else {
      res.writeHead(404).end();
    }
  }
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  defer(t, () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  relay.url = `http://127.0.0.1:${server.address().port}`;
  relay.asked = (p, method = 'GET') => relay.requests.filter((r) => r.path === p && r.method === method);
  return relay;
}

// The Studio's page drawn (not loading) at a route, with one of the two headers shown.
const drawn = (page, route = '/live') => page.waitFor(`location.pathname === "/studio/" && location.hash.startsWith(${JSON.stringify(`#${route}`)}) && !document.querySelector("[data-view] > .loading") && document.querySelector("[data-view] h1") && (document.querySelector("[data-pro-shell]:not([hidden])") || !document.querySelector("[data-shell]").hidden)`, 20000);
const go = async (page, route) => {
  await page.eval(`location.hash = ${JSON.stringify(`#${route}`)}`);
  await drawn(page, route);
};
// Which header is shown, and what is in it.
const headerOf = (page) => page.eval(`(() => {
  const pro = document.querySelector('header[data-pro-shell]');
  const own = document.querySelector('[data-shell]');
  const links = pro ? [...pro.querySelectorAll('.pro-nav-link')] : [];
  return {
    pro: Boolean(pro) && !pro.hidden,
    own: !own.hidden,
    flagged: document.documentElement.dataset.header === 'pro',
    title: document.title,
    icons: ['icon', 'apple-touch-icon'].map((rel) => document.querySelector('link[rel="' + rel + '"]')?.getAttribute('href')),
    brand: pro?.querySelector('.pro-brand')?.textContent,
    brandHref: pro?.querySelector('.pro-brand')?.getAttribute('href'),
    labels: links.map((a) => a.textContent),
    hrefs: links.map((a) => a.getAttribute('href')),
    current: links.filter((a) => a.getAttribute('aria-current') === 'page').map((a) => a.textContent),
    ownCurrent: [...own.querySelectorAll('[data-nav] a[aria-current="page"]')].map((a) => a.textContent),
  };
})()`);
const click = (page, selector, text) => page.eval(`(() => {
  const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((b) => b.textContent.trim() === ${JSON.stringify(text)} || b.getAttribute('aria-label') === ${JSON.stringify(text)});
  if (!el) throw new Error('nothing to click: ' + ${JSON.stringify(`${selector} ${text}`)});
  el.click();
})()`);
const scheme = (page, value) => page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });

test('the names in the pages\' own words: CTD Overlay fed by CTD Relay on its own, Relay Pro for both under its header', () => {
  assert.deepEqual([relayName(), overlayName()], ['CTD Relay', 'CTD Overlay']);
  setRelayPro(true);
  try {
    assert.deepEqual([relayName(), overlayName()], ['Relay Pro', 'Relay Pro']);
    assert.equal(profileWords('missing'), 'Not in Relay Pro any more');
  } finally {
    setRelayPro(false);
  }
  assert.equal(profileWords('missing'), 'Not in CTD Relay any more');
  assert.equal(profileWords('live'), 'Live');
});

test('the product has two editions: the pages say the name the header\'s answer gave, Relay Pro or Relay Max', () => {
  assert.equal(productName(), 'Relay Pro');
  setRelayPro(true, 'Relay Max');
  try {
    assert.deepEqual([relayName(), overlayName(), productName()], ['Relay Max', 'Relay Max', 'Relay Max']);
    assert.equal(profileWords('missing'), 'Not in Relay Max any more');
    // What readShell hands on is what is said: an answer with no usable name is Relay Pro's.
    setRelayPro(true, readShell({ ...SHELL, brand: 'Relay Max' }).brand);
    assert.equal(productName(), 'Relay Max');
    setRelayPro(true, readShell({ ...SHELL, brand: '  ' }).brand);
    assert.equal(productName(), 'Relay Pro');
    setRelayPro(true);
    assert.deepEqual([relayName(), productName()], ['Relay Pro', 'Relay Pro']);

    // Relay Max sends its word for the page the picture is put together in; Relay Pro sends none.
    assert.equal(switcherName(), null);
    const max = readShell({ ...SHELL, brand: 'Relay Max', edition: 'max', words: { switcher: 'OBS', video: 'video' } });
    assert.deepEqual([max.edition, max.words], ['max', { switcher: 'OBS' }]);
    setRelayPro(true, max.brand, max.words);
    assert.equal(switcherName(), 'OBS');
    // Relay Pro's answer is read as it always was: no edition, no words, whatever else it carries.
    const pro = readShell({ ...SHELL, edition: 'pro', words: { switcher: 'OBS' } });
    assert.deepEqual([Object.hasOwn(pro, 'edition'), Object.hasOwn(pro, 'words')], [false, false]);
    setRelayPro(true, pro.brand, pro.words);
    assert.equal(switcherName(), null);
    setRelayPro(false, 'Relay Max', { switcher: 'OBS' });
    assert.equal(switcherName(), null);
  } finally {
    setRelayPro(false);
  }
  // On its own, at its own address, the names are its own again and the product it can be built into is Relay Pro.
  assert.deepEqual([relayName(), overlayName(), productName()], ['CTD Relay', 'CTD Overlay', 'Relay Pro']);
});

test('safePath: only a path of this origin', () => {
  for (const ok of ['/', '/chat', '/studio/#/live', '/settings?tab=api#x', '/a%2F%2Fb']) assert.equal(safePath(ok), ok, ok);
  for (const bad of ['', 'chat', '//evil.example', '//evil.example/x', 'https://evil.example/', 'http:/x', 'javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'data:text/html,x', '/\\evil.example', '/x\\y', '\\\\evil.example', '/a\nb', '/\t/evil.example', '/a\u0000', '/a\u007f', `/${'a'.repeat(2048)}`, undefined, null, 5, {}, ['/chat']]) {
    assert.equal(safePath(bad), undefined, JSON.stringify(bad));
  }
});

test('readShell: Relay\'s answer checked; items with another origin\'s address, no id or no label are left out', () => {
  assert.deepEqual(readShell(SHELL), { brand: 'Relay Pro', user: { username: 'juan', role: 'admin' }, nav: NAV, account: [], settings: SETTINGS, files: FILES, logout: LOGOUT, live: LIVE, version: VERSION });
  assert.deepEqual(readShell(OPERATOR_SHELL).account, OPERATOR_SHELL.account);
  assert.deepEqual(readShell(OPERATOR_SHELL).live, { ...LIVE, profiles: undefined, pairings: undefined });
  const shell = readShell({
    brand: '  ',
    user: { username: ' sam ', role: 'operator' },
    nav: [
      { id: 'dashboard', label: 'Dashboard', href: '/' },
      { id: 'a', label: 'Elsewhere', href: '//evil.example/x' },
      { id: 'b', label: 'Script', href: 'javascript:alert(1)' },
      { id: 'c', label: 'Absolute', href: 'https://evil.example/' },
      { id: 'd', label: 'Backslash', href: '/\\evil.example' },
      { id: 'e', label: 'Tab', href: '/\t/evil.example' },
      { id: 'f', label: '', href: '/f' },
      { id: 'g g', label: 'Bad id', href: '/g' },
      { label: 'No id', href: '/h' },
      { id: 'dashboard', label: 'Twice', href: '/twice' },
      { id: 'live', label: '<b>Live</b>', href: '/studio/#/live', adminOnly: true, onclick: 'alert(1)' },
      null, 'chat', 7, ['x'],
    ],
    logout: { method: 'post', path: '/api/auth/logout' },
  });
  assert.deepEqual(shell, {
    brand: 'Relay Pro',
    user: { username: 'sam', role: 'operator' },
    nav: [{ id: 'dashboard', label: 'Dashboard', href: '/' }, { id: 'live', label: '<b>Live</b>', href: '/studio/#/live' }],
    account: [],
    settings: [],
    files: [],
    logout: { method: 'POST', path: '/api/auth/logout', next: undefined },
    live: undefined,
    version: undefined,
  });
  // The account menu's links are checked like the menu's; the live side and the build are used
  // only as far as they can be: a path of this origin, a commit of hex digits, a date that is one.
  assert.deepEqual(readShell({ ...SHELL, account: [{ id: 'a', label: 'Elsewhere', href: 'https://evil.example/' }, { id: 'b', label: 'Script', href: 'javascript:alert(1)' }, { id: 'studio-settings', label: 'Overlay settings', href: '/studio/#/settings' }, 'x', null] }).account, [{ id: 'studio-settings', label: 'Overlay settings', href: '/studio/#/settings' }]);
  assert.equal(readShell({ ...SHELL, account: 'x' }).account.length, 0);
  // So are the tabs of the Settings page and of Media.
  for (const of of ['settings', 'files']) {
    assert.deepEqual(readShell({ ...SHELL, [of]: [{ id: 'a', label: 'Elsewhere', href: 'https://evil.example/' }, { id: 'b', label: 'Script', href: 'javascript:alert(1)' }, FILES[1], null] })[of], [FILES[1]], of);
    assert.deepEqual(readShell({ ...SHELL, [of]: 'x' })[of], [], of);
  }
  for (const live of [undefined, null, 'x', {}, { ...LIVE, path: '//evil.example/status' }, { ...LIVE, path: 'https://evil.example/status' }]) assert.equal(readShell({ ...SHELL, live }).live, undefined, JSON.stringify(live));
  assert.deepEqual(readShell({ ...SHELL, live: { path: '/api/pro/status', everyMs: 1, profileKey: 'a b<script>', home: '//evil.example', profiles: 'javascript:alert(1)', pairings: 'https://evil.example/' } }).live,
    { path: '/api/pro/status', everyMs: 2000, profileKey: undefined, home: '/', profiles: undefined, pairings: undefined });
  assert.equal(readShell({ ...SHELL, live: { ...LIVE, everyMs: 'soon' } }).live.everyMs, 5000);
  assert.equal(readShell({ ...SHELL, live: { ...LIVE, everyMs: 9e9 } }).live.everyMs, 60000);
  for (const version of [undefined, null, 'x', {}, { ...VERSION, version: '<b>1</b>' }, { ...VERSION, version: '' }]) assert.equal(readShell({ ...SHELL, version }).version, undefined, JSON.stringify(version));
  assert.deepEqual(readShell({ ...SHELL, version: { version: '0.2.120', commit: '../../evil?x=<script>', buildDate: 'never', apiRevision: '<i>1</i>' } }).version, { version: '0.2.120', commit: null, buildDate: null, apiRevision: '' });
  // No way to sign out that can be used as described: none offered.
  for (const logout of [undefined, null, 'x', { method: 'GET', path: '/api/auth/logout' }, { method: 'POST', path: '//evil.example/logout' }, { method: 'POST', path: 'https://evil.example/logout' }, { ...LOGOUT, csrf: { ...LOGOUT.csrf, from: '//evil.example/me' } }, { ...LOGOUT, csrf: { ...LOGOUT.csrf, header: 'x csrf\r\nx-evil: 1' } }, { ...LOGOUT, csrf: { header: 'x-csrf-token' } }]) {
    assert.equal(readShell({ ...SHELL, logout }).logout, undefined, JSON.stringify(logout));
  }
  assert.equal(readShell({ ...SHELL, logout: { ...LOGOUT, next: '//evil.example/' } }).logout.next, undefined, 'nowhere else after signing out');
  // Nothing to draw a header from.
  for (const bad of [undefined, null, 'Relay Pro', 5, [], {}, { ...SHELL, user: undefined }, { ...SHELL, user: { username: '' } }, { ...SHELL, user: { username: 7 } }, { ...SHELL, nav: 'x' }, { ...SHELL, nav: [] }, { ...SHELL, nav: [{ id: 'x', label: 'X', href: '//evil.example' }] }]) {
    assert.equal(readShell(bad), undefined, JSON.stringify(bad));
  }
});

test('readStatus: the live side checked; a profile or a pairing request that can\'t be used is left out', () => {
  assert.deepEqual(readStatus(STATUS), STATUS);
  const club = { id: 'club', name: 'Miami or Bust', color: '#E11D48', status: 'live', startedAt: '2026-12-10T21:30:00.000Z', testMode: true };
  const pair = { id: 'p-1', appName: 'CTD OBS plugin', code: 'KQ7-2MX', expiresAt: '2026-12-10T21:40:00.000Z' };
  assert.deepEqual(readStatus({ profiles: [MAIN, club], pairings: [pair] }), { profiles: [MAIN, club], pairings: [pair] });
  const odd = readStatus({
    profiles: [
      { id: 'default', name: ' Main ', color: 'red; background: url(//evil.example)', status: 'on fire', startedAt: 'yesterday', testMode: 'yes', destinations: 4 },
      { id: 'a b', name: 'Bad id' }, { id: 'x', name: '' }, { id: 'default', name: 'Twice' }, { name: 'No id' }, null, 'x', 7,
      { id: 'c', name: '<b>Club</b>', color: '#12abEF', status: 'starting' },
    ],
    pairings: [{ id: '../x', code: 'A' }, { id: 'p-2', code: '' }, { id: 'p-3', appName: 7, code: ' ZZ9 ', expiresAt: 5 }, null],
  });
  assert.deepEqual(odd, {
    profiles: [{ id: 'default', name: 'Main', color: null, status: 'offline', startedAt: null, testMode: false }, { id: 'c', name: '<b>Club</b>', color: '#12abEF', status: 'starting', startedAt: null, testMode: false }],
    pairings: [{ id: 'p-3', appName: '', code: 'ZZ9', expiresAt: '' }],
  });
  assert.deepEqual(readStatus({ profiles: [] }), { profiles: [], pairings: [] });
  // Relay Max's Video chip: a word, a tone of ours, an address of this origin; no word, no chip.
  const video = { label: 'Running', tone: 'success', pulse: false, quiet: true, href: '/settings?tab=health' };
  assert.deepEqual(readStatus({ profiles: [], video }).video, video);
  assert.deepEqual(readStatus({ profiles: [], video: { label: ' Problem ', tone: 'x" onload', pulse: 1, href: '//evil.example' } }).video, { label: 'Problem', tone: 'neutral', pulse: false, quiet: false });
  for (const bad of [null, 'Running', {}, { label: 7 }, { label: '' }]) assert.equal(Object.hasOwn(readStatus({ profiles: [], video: bad }), 'video'), false);
  for (const bad of [undefined, null, 'x', 5, [], {}, { profiles: 'x' }, { pairings: [] }]) assert.equal(readStatus(bad), undefined, JSON.stringify(bad));
});

test('the live side in words, as Relay\'s web UI says them: the profile on screen, who is live, the timer, a pairing request, the build', () => {
  const p = (id, status = 'offline', name = id) => ({ id, name, color: null, status, startedAt: null, testMode: false });
  // The profile on screen: the one remembered in this browser when it exists, else the default one.
  assert.equal(currentProfileId([p('default'), p('club')], 'club'), 'club');
  assert.equal(currentProfileId([p('default'), p('club')], 'gone'), 'default');
  assert.equal(currentProfileId([p('default'), p('club')], undefined), 'default');
  assert.equal(currentProfileId([p('default'), p('club')], 'x"><script>'), 'default');
  assert.equal(currentProfileId([], 'club'), 'default');
  assert.equal(currentProfileId([p('a'), p('b')], null), 'a');
  // Who is live.
  assert.equal(liveProfilesText([p('default'), p('club')]), '');
  assert.equal(liveProfilesText([p('default', 'offline', 'Main'), p('club', 'live', 'DPRTMNT')]), 'DPRTMNT is live');
  assert.equal(liveProfilesText([p('a', 'live', 'Miami or Bust'), p('b', 'live', 'DPRTMNT'), p('c', 'starting')]), '2 live: Miami or Bust · DPRTMNT');
  assert.equal(showLiveSummary([p('default', 'live'), p('club')], 'default'), false, 'the one on screen: its own pill says so');
  assert.equal(showLiveSummary([p('default'), p('club', 'live')], 'default'), true);
  assert.equal(showLiveSummary([p('default', 'live'), p('club', 'live')], 'default'), true);
  assert.equal(showLiveSummary([p('default'), p('club')], 'default'), false);
  // The timer.
  assert.deepEqual([0, 75, 3599, 3725, -4, NaN].map(formatDuration), ['00:00', '01:15', '59:59', '1:02:05', '00:00', '00:00']);
  // A pairing request.
  const now = Date.parse('2026-12-10T21:35:00.000Z');
  const pairs = [{ id: 'a', appName: 'CTD OBS plugin', code: 'KQ7-2MX', expiresAt: '2026-12-10T21:40:00.000Z' }, { id: 'b', appName: '', code: 'AAA-111', expiresAt: '2026-12-10T21:30:00.000Z' }, { id: 'c', appName: '', code: 'BBB-222', expiresAt: '' }];
  assert.deepEqual(pendingPairings(pairs, now).map((x) => x.id), ['a', 'c']);
  assert.equal(pairingText([], 'Relay Pro'), '');
  assert.equal(pairingText([pairs[0]], 'Relay Pro'), 'CTD OBS plugin wants to connect to Relay Pro (code KQ7-2MX).');
  assert.equal(pairingText([pairs[2]], 'Relay Pro'), 'An app wants to connect to Relay Pro (code BBB-222).');
  assert.equal(pairingText([pairs[0], pairs[2]], 'Relay Pro'), '2 apps want to connect to Relay Pro.');
  // The build.
  assert.deepEqual(versionLabel({ version: '0.2.120', commit: null, buildDate: null, apiRevision: '1.22' }), { version: 'v0.2.120', build: 'dev build' });
  assert.equal(versionLabel({ version: '0.2.120', commit: 'd6b0c9e', buildDate: null }).build, 'build d6b0c9e');
  assert.match(versionLabel(VERSION).build, /^build d6b0c9e \(.*\d.*\)$/);
});

test('the footer\'s build link goes to Relay Pro\'s repository, the one Relay\'s own footer names', { skip: existsSync(RELAY_SHELL) ? false : 'Relay\'s shell is not beside overlay/ (not Relay Pro\'s checkout)' }, () => {
  const theirs = /export const REPO_URL = '([^']+)';/.exec(readFileSync(RELAY_SHELL, 'utf8'))?.[1];
  assert.equal(REPO_URL, theirs);
  assert.match(REPO_URL, /^https:\/\/github\.com\/[\w-]+\/[\w-]+$/);
  // And the key the current profile is remembered under is the one Relay serves.
  assert.match(readFileSync(RELAY_SHELL, 'utf8'), new RegExp(`export const PROFILE_STORAGE_KEY = '${LIVE.profileKey}';`));
});

test('the item of the page shown: its own, its section\'s, Settings for the Studio\'s Settings and Connections', () => {
  assert.equal(routeOf('/studio/#/live', '/studio/'), '/live');
  assert.equal(routeOf('/studio/#/shows?tab=lineup', '/studio/'), '/shows');
  for (const [href, pathname] of [['/chat', '/studio/'], ['/', '/studio/'], ['/studio/#/live', '/'], ['/studio/#/live', '/other/'], ['/studio/#live', '/studio/'], ['/studio/#', '/studio/'], ['/studio/#//x', '/studio/']]) {
    assert.equal(routeOf(href, pathname), undefined, `${href} at ${pathname}`);
  }
  const at = (route, nav = NAV) => currentItem(nav, route, '/studio/');
  assert.equal(at('/live'), 'live');
  assert.equal(at('/overlays'), 'overlays');
  assert.equal(at('/overlays/takeover-h'), 'overlays');
  assert.equal(at('/templates/dev.skp.diagnostic'), 'templates');
  assert.equal(at('/shows/sho_1'), 'shows');
  assert.equal(at('/media'), 'media');
  assert.equal(at('/settings'), 'settings');
  assert.equal(at('/settings/account'), 'settings');
  assert.equal(at('/connections'), 'settings');
  assert.equal(at('/connections/new/ctd-multistream'), 'settings');
  assert.equal(at('/livestream'), undefined, 'a whole segment, not its start');
  assert.equal(at('/login'), undefined);
  // An operator has no Settings item in Relay: none to mark.
  assert.equal(at('/settings', NAV.filter((item) => item.id !== 'settings')), undefined);
  // Opened somewhere that isn't the items' own page: none of them is this app's.
  assert.equal(currentItem(NAV, '/live', '/'), undefined);
  assert.equal(signInAddress(LOGOUT, '/studio/', '#/shows/sho_1?tab=lineup'), '/login?next=%2Fstudio%2F%23%2Fshows%2Fsho_1%3Ftab%3Dlineup');
  assert.equal(signInAddress({ ...LOGOUT, next: '/login?from=studio#top' }, '/studio/', '#/live'), '/login?from=studio&next=%2Fstudio%2F%23%2Flive');
  assert.equal(signInAddress({ method: 'POST', path: '/api/auth/logout' }, '/studio/', '#/live'), undefined);
});

test('through Relay Pro the header is Relay Pro\'s: its name, its menu in order, the item of the page shown, at desktop and phone width', opts, async (t) => {
  const relay = await relayPro(t);
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}/studio/`, { width: 1280, height: 900 });
  await drawn(page);
  const first = await headerOf(page);
  assert.deepEqual([first.pro, first.own, first.flagged], [true, false, true], 'one header, Relay Pro\'s');
  assert.equal(first.brand, 'Relay Pro');
  assert.equal(first.brandHref, '/');
  assert.equal(first.title, 'Live · Relay Pro');
  // The tab's icon is Relay Pro's too, the one every page of Relay's has; exactly one of each.
  assert.deepEqual(first.icons, ['/favicon.svg', '/apple-touch-icon.png']);
  assert.deepEqual(await page.eval('["icon", "apple-touch-icon"].map((rel) => document.querySelectorAll(\'link[rel="\' + rel + \'"]\').length)'), [1, 1]);
  // Until the app has drawn, the page as served names no product: not "CTD Overlay" in a Relay Pro tab.
  const served = await (await fetch(`${relay.url}/studio/`)).text();
  assert.match(served, /<title>Loading…<\/title>/);
  // Nor its mark: CTD Overlay's icon would show in the tab until the header is drawn.
  assert.doesNotMatch(served, /rel="(?:icon|apple-touch-icon)"/);
  assert.deepEqual(first.labels, ['Dashboard', 'Live', 'Chat', 'Shows', 'Overlays', 'Templates', 'Media', 'Destinations', 'Accounts', 'Reports', 'Settings', 'My account']);
  // Relay's pages by their paths (a page load), this app's own by their routes (the router's links).
  assert.deepEqual(first.hrefs, ['/', '#/live', '/chat', '#/shows', '#/overlays', '#/templates', '#/media', '/destinations', '/accounts', '/reports', '/settings', '/profile']);
  assert.deepEqual(first.current, ['Live']);
  assert.equal(await page.eval('[...document.querySelectorAll("[data-pro-shell] a")].every((a) => new URL(a.href).origin === location.origin)'), true);
  assert.equal(relay.asked('/api/pro/shell').length, 1);
  assert.equal(relay.asked('/api/pro/shell')[0].headers.cookie, 'ctd_session=relay-session', 'asked with the Relay session');

  // The item of each page; the Studio's own Settings and Connections are under Relay's Settings.
  relay.platform.overlays.create({ slug: 'tk-h', template: TESTBED, settings: {} });
  for (const [route, item] of [['/overlays', 'Overlays'], ['/overlays/tk-h', 'Overlays'], ['/templates', 'Templates'], ['/shows', 'Shows'], ['/media', 'Media'], ['/settings', 'Settings'], ['/settings/account', 'Settings'], ['/connections', 'Settings'], ['/live', 'Live']]) {
    await go(page, route);
    const now = await headerOf(page);
    assert.deepEqual(now.current, [item], route);
    assert.match(now.title, / · Relay Pro$/, route);
    assert.deepEqual([now.pro, now.own], [true, false], route);
  }
  // The pages' own words name one product too (names.js): not "CTD Overlay" or "CTD Relay" here.
  await go(page, '/settings/templates');
  await page.waitFor('/The templates that come with/.test(document.querySelector("[data-view]").innerText)', 10000);
  assert.match(await page.eval('document.querySelector("[data-view]").innerText'), /The templates that come with Relay Pro, and whether/);
  const show = await page.eval(`fetch('/studio/api/v1/auth/session').then((r) => r.json()).then((s) => fetch('/studio/api/v1/shows', { method: 'POST', headers: { 'content-type': 'application/json', 'x-skp-csrf': s.csrf }, body: JSON.stringify({ name: 'Friday', overlays: [], date: '2026-12-05', timezone: 'UTC', goLive: '21:30' }) })).then((r) => r.json())`);
  assert.ok(show.id, JSON.stringify(show));
  await go(page, `/shows/${show.id}?tab=details`);
  await page.waitFor('/REC starts when/.test(document.querySelector("[data-view]").innerText)', 10000);
  const details = await page.eval('document.querySelector("[data-view]").innerText');
  assert.match(details, /REC starts when Relay Pro goes live/i);
  assert.match(details, /Find its stream: when Relay Pro goes live near the go-live/i);
  assert.doesNotMatch(details, /CTD Relay|CTD Overlay/);
  // A template's preview image is the API's: asked for under /studio/ like the rest of it.
  await go(page, '/templates');
  await page.waitFor('[...document.querySelectorAll("[data-view] img.thumb")].some((i) => i.complete && i.naturalWidth > 0)', 15000);
  assert.ok(relay.requests.some((r) => /^\/studio\/api\/v1\/templates\/[^/]+\/versions\/[^/]+\/previews\//.test(r.path)));
  // A link of the menu to a page of this app is the router's: no page load.
  await page.eval('window.__same = true');
  await click(page, '[data-pro-shell] .pro-nav-link', 'Shows');
  await drawn(page, '/shows');
  assert.equal(await page.eval('window.__same'), true);
  assert.deepEqual((await headerOf(page)).current, ['Shows']);

  // Relay's header, measured: the top bar and the menu row under it, every item on that row.
  const box = await page.eval(`(() => {
    const r = (sel) => { const b = document.querySelector(sel).getBoundingClientRect(); return { top: Math.round(b.top), height: Math.round(b.height), left: Math.round(b.left), right: Math.round(b.right) }; };
    const links = [...document.querySelectorAll('.pro-nav-link')].map((a) => a.getBoundingClientRect());
    const inner = document.querySelector('.pro-nav-inner');
    const link = getComputedStyle(document.querySelector('.pro-nav-link'));
    return {
      header: r('.pro-topbar'), bar: r('.pro-topbar-inner'), nav: r('.pro-nav'),
      tops: [...new Set(links.map((b) => Math.round(b.top)))].length, linkHeight: Math.round(links[0].height),
      fits: inner.scrollWidth <= inner.clientWidth, sideways: document.documentElement.scrollWidth > innerWidth + 1,
      position: getComputedStyle(document.querySelector('.pro-topbar')).position,
      toggle: getComputedStyle(document.querySelector('.pro-nav-toggle')).display,
      type: [link.fontSize, link.fontWeight, link.textTransform, link.fontFamily.split(',')[0].replace(/["']/g, '')],
      brandType: getComputedStyle(document.querySelector('.pro-brand')).fontFamily.split(',')[0].replace(/["']/g, ''),
      userName: document.querySelector('.pro-user-name').textContent, avatar: document.querySelector('.pro-avatar').textContent,
      scrollPadding: getComputedStyle(document.documentElement).scrollPaddingTop,
    };
  })()`);
  assert.deepEqual([box.header.top, box.header.height, box.bar.height, box.nav.height, box.nav.top], [0, 96, 55, 40, 55], 'a 56 px top bar (its line under the menu row) and a 40 px menu row: 96 px');
  assert.deepEqual([box.tops, box.linkHeight, box.fits, box.sideways], [1, 30, true, false], 'twelve items on one row at 1280 px');
  assert.deepEqual([box.position, box.toggle], ['sticky', 'none']);
  assert.deepEqual(box.type, ['11.2px', '700', 'uppercase', 'Space Mono']);
  assert.equal(box.brandType, 'Chakra Petch');
  assert.deepEqual([box.userName, box.avatar], ['juan', 'j']);
  assert.equal(box.scrollPadding, '104px', 'a control scrolled to stops below the header');
  // Relay's fonts, from its origin's root.
  const until = Date.now() + 10000;
  while (!relay.asked('/fonts/SpaceMono-Bold.woff2').length && Date.now() < until) await sleep(50);
  assert.ok(relay.asked('/fonts/SpaceMono-Bold.woff2').length, 'the menu\'s font');
  assert.ok(relay.asked('/favicon.svg').length, 'Relay\'s mark');

  // Night by default and Paper when the system is light, as Relay; the look chosen here stays out.
  const colours = () => page.eval(`(() => {
    const css = (sel, prop) => getComputedStyle(document.querySelector(sel))[prop];
    return [css('.pro-topbar', 'color'), css('.pro-nav-link[aria-current="page"]', 'color'), css('.pro-nav-link[aria-current="page"]', 'backgroundColor'), css('.pro-nav-link:not([aria-current])', 'color'), css('.pro-topbar', 'borderBottomColor')];
  })()`);
  await scheme(page, 'dark');
  assert.deepEqual(await colours(), ['rgb(242, 251, 255)', 'rgb(57, 231, 255)', 'rgb(13, 43, 51)', 'rgb(139, 163, 175)', 'rgb(26, 33, 39)'], 'Night');
  await scheme(page, 'light');
  assert.deepEqual(await colours(), ['rgb(4, 7, 12)', 'rgb(0, 112, 138)', 'rgb(212, 248, 255)', 'rgb(79, 100, 112)', 'rgb(207, 219, 226)'], 'Paper');
  await page.eval('document.documentElement.dataset.theme = "dark", document.documentElement.style.setProperty("--accent", "#ff8800")');
  assert.deepEqual(await colours(), ['rgb(4, 7, 12)', 'rgb(0, 112, 138)', 'rgb(212, 248, 255)', 'rgb(79, 100, 112)', 'rgb(207, 219, 226)'], 'a theme and accent chosen in the Studio don\'t reach the header');
  await page.eval('delete document.documentElement.dataset.theme, document.documentElement.style.removeProperty("--accent")');

  // The account menu: who it is, Relay's profile page, Log out; Escape closes it.
  assert.equal(await page.eval('document.querySelector(".pro-user-menu .pro-menu").hidden'), true);
  await page.eval('document.querySelector(".pro-user-button").click()');
  const menu = await page.eval(`(() => {
    const m = document.querySelector('.pro-user-menu .pro-menu');
    const b = m.getBoundingClientRect();
    return { hidden: m.hidden, expanded: document.querySelector('.pro-user-button').getAttribute('aria-expanded'), header: m.querySelector('.pro-menu-header').innerText.split('\\n').map((s) => s.trim()).filter(Boolean), items: [...m.querySelectorAll('[role=menuitem]')].map((i) => [i.textContent, i.getAttribute('href')]), onScreen: b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight };
  })()`);
  assert.deepEqual(menu, { hidden: false, expanded: 'true', header: ['juan', 'Administrator'], items: [['Account & security', '/profile'], ['Log out', null]], onScreen: true }, 'an admin: Profile and Log out (Relay\'s Settings page has the Studio\'s)');
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  assert.deepEqual(await page.eval('[document.querySelector(".pro-user-menu .pro-menu").hidden, document.activeElement === document.querySelector(".pro-user-button")]'), [true, true]);

  // Between the two: the row a little tighter, still every item on it.
  await page.resize(1110, 800);
  assert.deepEqual(await page.eval('(() => { const i = document.querySelector(".pro-nav-inner"); return [i.scrollWidth <= i.clientWidth, document.documentElement.scrollWidth > innerWidth + 1, getComputedStyle(document.querySelector(".pro-nav-toggle")).display]; })()'), [true, false, 'none']);

  // A small screen: the top bar alone, the menu behind its button.
  await page.resize(390, 844);
  const phone = () => page.eval(`(() => {
    const nav = document.querySelector('.pro-nav');
    const links = [...nav.querySelectorAll('.pro-nav-link')].map((a) => a.getBoundingClientRect());
    const toggle = document.querySelector('.pro-nav-toggle');
    return {
      header: Math.round(document.querySelector('.pro-topbar').getBoundingClientRect().height), nav: getComputedStyle(nav).display, navTop: Math.round(nav.getBoundingClientRect().top),
      toggle: getComputedStyle(toggle).display, expanded: toggle.getAttribute('aria-expanded'), label: toggle.getAttribute('aria-label'),
      stacked: new Set(links.map((b) => Math.round(b.top))).size, sideways: document.documentElement.scrollWidth > innerWidth + 1,
      footer: nav.querySelector('.pro-nav-mobile-footer').textContent, footerShown: getComputedStyle(nav.querySelector('.pro-nav-mobile-footer')).display,
      scrollPadding: getComputedStyle(document.documentElement).scrollPaddingTop,
    };
  })()`);
  let small = await phone();
  assert.deepEqual([small.header, small.nav, small.toggle, small.expanded, small.label, small.sideways, small.scrollPadding], [56, 'none', 'flex', 'false', 'Open menu', false, '64px']);
  await page.eval('document.querySelector(".pro-nav-toggle").click()');
  small = await phone();
  assert.deepEqual([small.nav, small.navTop, small.expanded, small.label, small.stacked, small.sideways], ['block', 56, 'true', 'Close menu', 12, false]);
  assert.deepEqual([small.footerShown, small.footer], ['flex', 'Signed in as juan (admin)Log out']);
  // Choosing a page closes it.
  await click(page, '[data-pro-shell] .pro-nav-link', 'Overlays');
  await drawn(page, '/overlays');
  small = await phone();
  assert.deepEqual([small.nav, small.expanded, small.sideways], ['none', 'false', false]);
  assert.deepEqual((await headerOf(page)).current, ['Overlays']);
  // Escape closes it too, the focus back on its button.
  await page.eval('document.querySelector(".pro-nav-toggle").click()');
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  assert.deepEqual(await page.eval('[getComputedStyle(document.querySelector(".pro-nav")).display, document.activeElement === document.querySelector(".pro-nav-toggle")]'), ['none', true]);

  assert.deepEqual(problems(page), [], 'no console error or CSP violation');
  const outside = relay.requests.map((r) => r.path).filter((p) => !p.startsWith('/studio/') && !/^\/(o|sdk|media|fonts)\//.test(p) && !['/api/pro/shell', '/api/pro/status', '/favicon.svg', '/favicon.ico'].includes(p));
  assert.deepEqual(outside, [], 'of Relay, the UI asks only for the shell, the live side of its header, the mark and the fonts');
});

test('a template\'s live preview through Relay Pro is asked for under /studio/, where Relay says who is signed in', opts, async (t) => {
  const relay = await relayPro(t);
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}/studio/#/templates/${TESTBED.id}`, { width: 1280, height: 900 });
  await drawn(page, `/templates/${TESTBED.id}`);
  await page.waitFor('document.querySelector("[data-view] .preview iframe")', 15000);
  const srcs = await page.eval('[...document.querySelectorAll("[data-view] .preview iframe")].map((f) => f.getAttribute("src"))');
  const slug = encodeURIComponent(`~p.${TESTBED.id}@${TESTBED.version}`);
  for (const src of srcs) assert.ok(src.startsWith(`/studio/o/${slug}?mock=1`), src);
  // The page answers there, and not at the root /o/, which Relay forwards as for OBS: nobody signed in.
  const status = (address) => page.eval(`fetch(${JSON.stringify(address)}, { credentials: 'same-origin' }).then((r) => r.status)`);
  assert.equal(await status(srcs[0]), 200);
  assert.equal(await status(srcs[0].slice(PREFIX.length)), 401);
  // The preview ran: its page asked for the runtime and the template's files, at the root as in OBS.
  const until = Date.now() + 15000;
  const asked = () => relay.requests.some((r) => r.path === '/sdk/v1/sk.js') && relay.requests.some((r) => r.path.startsWith(`/o/${slug}/t/`) || r.path.startsWith(`/o/~p.${TESTBED.id}@${TESTBED.version}/t/`));
  while (!asked() && Date.now() < until) await sleep(50);
  assert.ok(asked(), 'the preview page loaded its runtime and files');
  // Another scene: the address stays under /studio/.
  const scenes = await page.eval('document.querySelector("[data-view] select[name=scene]")?.options.length ?? 0');
  if (scenes > 1) {
    await page.eval('(() => { const s = document.querySelector("[data-view] select[name=scene]"); s.selectedIndex = (s.selectedIndex + 1) % s.options.length; s.dispatchEvent(new Event("change")); })()');
    assert.equal(await page.eval(`[...document.querySelectorAll("[data-view] .preview iframe")].every((f) => f.getAttribute("src").startsWith(${JSON.stringify(`/studio/o/${slug}?`)}))`), true);
  }
  // Nothing failed but the root address this test asked for itself.
  assert.deepEqual(problems(page).filter((p) => !(p.includes('401') && p.includes(`${relay.url}/o/`))), []);
});

test('an operator\'s menu is Relay\'s for them: no Settings item to mark, their Settings, with its two tabs, in the account menu', opts, async (t) => {
  const relay = await relayPro(t);
  relay.shell = OPERATOR_SHELL;
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}/studio/`, { width: 1280, height: 900 });
  await drawn(page);
  const header = await headerOf(page);
  assert.deepEqual(header.labels, ['Dashboard', 'Live', 'Chat', 'Shows', 'Overlays', 'Templates', 'Media', 'Reports', 'My account']);
  assert.deepEqual(header.current, ['Live']);
  // The way to their settings (the Studio's two tabs), for someone with no Settings page in Relay:
  // the account menu, on every page of both halves. A link of this app: no page load.
  const accountMenu = () => page.eval('(() => { const m = document.querySelector(".pro-user-menu .pro-menu"); return { hidden: m.hidden, items: [...m.querySelectorAll("[role=menuitem]")].map((i) => [i.textContent, i.getAttribute("href")]) }; })()');
  await page.eval('window.__same = true; document.querySelector(".pro-user-button").click()');
  assert.deepEqual(await accountMenu(), { hidden: false, items: [['Account & security', '/profile'], ['Settings', '#/settings'], ['Log out', null]] });
  await click(page, '.pro-user-menu .pro-menu [role=menuitem]', 'Settings');
  await drawn(page, '/settings');
  const tabRow = () => page.eval('[...document.querySelectorAll("[data-view] nav.tabs a")].map((a) => [a.textContent, a.getAttribute("href"), a.getAttribute("aria-current")])');
  assert.deepEqual(await tabRow(), [['Overlays', '#/settings', 'page'], ['Connections', '#/connections', null]]);
  assert.equal((await accountMenu()).hidden, true, 'closed as it goes');
  await click(page, '[data-view] nav.tabs a', 'Connections');
  await drawn(page, '/connections');
  assert.deepEqual(await tabRow(), [['Overlays', '#/settings', null], ['Connections', '#/connections', 'page']]);
  assert.equal(await page.eval('window.__same'), true, 'no page load');
  assert.deepEqual((await headerOf(page)).current, [], 'no Settings item in their menu to mark');
  await go(page, '/settings/account');
  assert.deepEqual((await headerOf(page)).current, []);
  await page.eval('document.querySelector(".pro-user-button").click()');
  assert.deepEqual(await page.eval('document.querySelector(".pro-user-menu .pro-menu-header").innerText.split("\\n").map((s) => s.trim()).filter(Boolean)'), ['alex', 'Operator']);
  // The old address of the Account tab says where the account is; signing out is the header's.
  await page.waitFor('document.querySelector("[data-part=account] a")', 10000);
  assert.deepEqual(await page.eval('[...document.querySelectorAll("[data-part=account] a")].map((a) => [a.textContent, a.getAttribute("href")])'), [['Open My account', '/profile']]);
  assert.equal(await page.eval('[...document.querySelectorAll("[data-view] button")].some((b) => /sign out/i.test(b.textContent))'), false);
  assert.deepEqual(page.problems, []);
});

// The live side of the header, as it is on screen.
const liveOf = (page) => page.eval(`(() => {
  const pro = document.querySelector('header[data-pro-shell]');
  const bar = pro.querySelector('.pro-topbar-inner');
  const pill = (el) => (el ? { tag: el.tagName, text: el.textContent.trim(), cls: [...el.classList].filter((c) => c.startsWith('is-')), href: el.getAttribute('href'), title: el.getAttribute('title'), label: el.getAttribute('aria-label'), role: el.getAttribute('role') } : null);
  const button = pro.querySelector('.pro-profile-button');
  const banner = document.querySelector('.pro-pairing-banner');
  const shown = (el) => Boolean(el) && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height > 0;
  return {
    bar: [...bar.children].map((c) => c.className.split(' ')[0].replace('pro-', '')),
    profile: { name: button.querySelector('.pro-profile-button-name').textContent, label: button.getAttribute('aria-label'), othersLive: Boolean(button.querySelector('.pro-profile-button-live')), dot: [button.querySelector('.pro-profile-dot').classList.contains('is-empty'), button.querySelector('.pro-profile-dot').style.background] },
    underline: [pro.classList.contains('has-profile-color'), getComputedStyle(pro).boxShadow],
    summary: pill(pro.querySelector('.pro-live-summary')),
    test: pill(pro.querySelector('.pro-live-pill.is-test')),
    status: pill(pro.querySelector('[data-pro-status]')),
    banner: shown(banner) ? { text: banner.querySelector('.pro-pairing-banner-text').textContent, review: banner.querySelector('a').getAttribute('href'), role: banner.getAttribute('role') } : null,
  };
})()`);
const profileMenuOf = (page) => page.eval(`(() => {
  const m = document.querySelector('.pro-profile-menu');
  return {
    hidden: m.hidden,
    head: m.querySelector('.pro-menu-header').innerText.split('\\n').map((x) => x.trim()).filter(Boolean),
    items: [...m.querySelectorAll('[role=menuitemradio]')].map((i) => [i.querySelector('.pro-profile-menu-name').textContent, i.getAttribute('aria-checked'), i.getAttribute('aria-label'), i.querySelector('.pro-profile-menu-status')?.textContent ?? null]),
    manage: m.querySelector('.pro-profile-menu-manage')?.getAttribute('href') ?? null,
    focus: document.activeElement?.querySelector?.('.pro-profile-menu-name')?.textContent ?? null,
  };
})()`);
// What Relay says now, shown without waiting for the next time the header asks.
const askNow = async (page, ready) => {
  await page.eval('document.dispatchEvent(new Event("visibilitychange"))');
  await page.waitFor(ready, 10000);
};
const CLUB = { id: 'club', name: 'Miami or Bust', color: '#E11D48', status: 'offline', startedAt: null, testMode: false };

test('the header has what Relay\'s has from its live socket: the profile switcher, who is live, test mode, the stream\'s status with its timer, the pairing banner; and Relay\'s footer', opts, async (t) => {
  const relay = await relayPro(t);
  relay.status = { profiles: [MAIN, CLUB], pairings: [] };
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}/studio/`, { width: 1280, height: 900 });
  await drawn(page);
  await page.waitFor('document.querySelector("[data-pro-status]")?.textContent.trim() === "Offline"', 10000);
  assert.equal(relay.asked('/api/pro/status')[0].headers.cookie, 'ctd_session=relay-session', 'asked with the Relay session');

  // Nothing on air: Relay's top bar, item for item.
  const idle = await liveOf(page);
  assert.deepEqual(idle.bar, ['icon-btn', 'brand', 'profile-switcher', 'spacer', 'live-pill', 'user-menu']);
  assert.deepEqual(idle.profile, { name: 'Main', label: 'Streaming profile: Main. Switch profile', othersLive: false, dot: [true, ''] });
  assert.deepEqual(idle.underline, [false, 'none']);
  assert.deepEqual([idle.summary, idle.test, idle.banner], [null, null, null]);
  assert.deepEqual(idle.status, { tag: 'A', text: 'Offline', cls: [], href: '/', title: 'Stream status (Main)', label: 'Stream status (Main): Offline', role: null });

  // Relay's bottom line, at the foot of the page: the product, its version, the build linked to its commit.
  const footer = await page.eval(`(() => {
    const f = document.querySelector('footer[data-pro-footer]');
    const a = f.querySelector('a');
    const box = f.getBoundingClientRect();
    return { text: f.textContent, link: [a.textContent, a.href, a.target, a.rel], after: Boolean(document.querySelector('[data-view]').compareDocumentPosition(f) & Node.DOCUMENT_POSITION_FOLLOWING), atFoot: Math.round(box.bottom) >= innerHeight - 1, sideways: document.documentElement.scrollWidth > innerWidth + 1 };
  })()`);
  assert.match(footer.text, /^Relay Pro v0\.2\.120 · build d6b0c9e \(.+\) · API 1\.22$/);
  assert.match(footer.link[0], /^build d6b0c9e \(.+\)$/);
  assert.deepEqual(footer.link.slice(1), ['https://github.com/ItsLimitlezz/Relay-Pro/commit/d6b0c9e', '_blank', 'noreferrer']);
  assert.deepEqual([footer.after, footer.atFoot, footer.sideways], [true, true, false]);

  // Another profile goes live, and an app asks to pair: a pill says who is live, the switcher has
  // its dot, the banner is over the page.
  const since = new Date(Date.now() - 75_000).toISOString();
  relay.status = { profiles: [MAIN, { ...CLUB, status: 'live', startedAt: since }], pairings: [{ id: 'p-1', appName: 'CTD OBS plugin', code: 'KQ7-2MX', expiresAt: new Date(Date.now() + 600_000).toISOString() }] };
  await askNow(page, 'document.querySelector(".pro-live-summary")');
  const other = await liveOf(page);
  assert.deepEqual(other.bar, ['icon-btn', 'brand', 'profile-switcher', 'spacer', 'live-pill', 'live-pill', 'user-menu']);
  assert.deepEqual(other.summary, { tag: 'A', text: '1 liveMiami or Bust is live', cls: ['is-live'], href: '/profiles', title: 'Miami or Bust is live', label: 'Miami or Bust is live', role: null });
  assert.equal(other.profile.othersLive, true);
  assert.equal(other.profile.label, 'Streaming profile: Main. Miami or Bust is live. Switch profile');
  assert.equal(other.status.text, 'Offline', 'the profile on screen is not the one on air');
  assert.deepEqual(other.banner, { text: 'CTD OBS plugin wants to connect to Relay Pro (code KQ7-2MX).', review: '/settings?tab=api&pair=p-1', role: 'status' });
  const bannerBox = await page.eval('(() => { const b = document.querySelector(".pro-pairing-banner").getBoundingClientRect(); const h = document.querySelector(".pro-topbar").getBoundingClientRect(); const m = document.querySelector("[data-view] > *").getBoundingClientRect(); return [Math.round(b.top - h.bottom), Math.round(m.top - b.bottom)]; })()');
  assert.deepEqual(bannerBox, [20, 16], 'as in Relay: 20 px under the header, 16 px over the page');

  // The switcher's menu: every profile with its status, the one on screen ticked; arrow keys move.
  await page.eval('document.querySelector(".pro-profile-button").click()');
  const menu = await profileMenuOf(page);
  assert.deepEqual(menu, {
    hidden: false, head: ['Streaming profile', 'Miami or Bust is live'],
    items: [['Main', 'true', 'Main', null], ['Miami or Bust', 'false', 'Miami or Bust (live)', 'LIVE']],
    manage: '/profiles', focus: 'Main',
  });
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
  assert.equal((await profileMenuOf(page)).focus, 'Miami or Bust');
  // The account menu opening closes it: one menu at a time.
  await page.eval('document.querySelector(".pro-user-button").click()');
  assert.deepEqual(await page.eval('[document.querySelector(".pro-profile-menu").hidden, document.querySelector(".pro-user-menu .pro-menu").hidden]'), [true, false]);
  await page.eval('document.querySelector(".pro-profile-button").click()');
  assert.deepEqual(await page.eval('[document.querySelector(".pro-profile-menu").hidden, document.querySelector(".pro-user-menu .pro-menu").hidden]'), [false, true]);
  // Escape closes it, the focus back on its button.
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  assert.deepEqual(await page.eval('[document.querySelector(".pro-profile-menu").hidden, document.activeElement === document.querySelector(".pro-profile-button")]'), [true, true]);

  // The other profile chosen: remembered where Relay's pages read it, its colour under the
  // header, and the stream's status is LIVE with the time on air, counting.
  await page.eval('document.querySelector(".pro-profile-button").click()');
  await page.eval('[...document.querySelectorAll(".pro-profile-menu [role=menuitemradio]")].find((i) => i.textContent.includes("Miami")).click()');
  assert.equal(await page.eval('localStorage.getItem("ctd.profile")'), 'club');
  const club = await liveOf(page);
  assert.deepEqual(club.profile, { name: 'Miami or Bust', label: 'Streaming profile: Miami or Bust. Miami or Bust is live. Switch profile', othersLive: false, dot: [false, 'rgb(225, 29, 72)'] });
  assert.deepEqual(club.underline, [true, 'rgb(225, 29, 72) 0px -2px 0px 0px inset']);
  assert.equal(club.summary, null, 'the one on air is the one on screen: its own pill says so');
  assert.deepEqual([club.status.tag, club.status.cls, club.status.href, club.status.label], ['A', ['is-live'], '/', 'Stream status (Miami or Bust): LIVE']);
  assert.match(club.status.text, /^LIVE0[12]:\d\d$/);
  const first = club.status.text;
  await page.waitFor(`document.querySelector("[data-pro-status]").textContent.trim() !== ${JSON.stringify(first)}`, 5000);
  assert.deepEqual(await page.eval('(() => { const p = getComputedStyle(document.querySelector("[data-pro-status]")); return [p.backgroundColor, p.color]; })()'), ['rgb(255, 0, 184)', 'rgb(4, 7, 12)'], 'the solid magenta LIVE pill');
  assert.deepEqual((await profileMenuOf(page)).items.map((i) => i[1]), ['false', 'true']);

  // A page load later (as coming back from a page of Relay's): the same profile, from the browser.
  await page.goto(`${relay.url}/studio/?again#/shows`);
  await drawn(page, '/shows');
  await page.waitFor('document.querySelector("[data-pro-status]")?.classList.contains("is-live")', 10000);
  assert.equal((await liveOf(page)).profile.name, 'Miami or Bust');

  // Test mode on that profile: Relay's orange pill, before the status.
  relay.status = { profiles: [MAIN, { ...CLUB, testMode: true }], pairings: [] };
  await askNow(page, 'document.querySelector(".pro-live-pill.is-test")');
  const testing = await liveOf(page);
  assert.deepEqual(testing.bar, ['icon-btn', 'brand', 'profile-switcher', 'spacer', 'live-pill', 'live-pill', 'user-menu']);
  assert.deepEqual([testing.test.tag, testing.test.text, testing.test.href, testing.test.label], ['A', 'TEST MODE', '/', 'Test mode is on']);
  assert.deepEqual([testing.status.text, testing.status.cls, testing.banner], ['Offline', [], null], 'off air again, the request answered');
  assert.deepEqual(page.problems, []);

  // Relay not answering: said, as Relay's own header says it; what it last said stays.
  relay.status = undefined;
  await askNow(page, 'document.querySelector("[data-pro-status]")?.classList.contains("is-warn")');
  const lost = await liveOf(page);
  assert.deepEqual(lost.status, { tag: 'SPAN', text: 'Reconnecting…', cls: ['is-warn'], href: null, title: 'Live updates from the server are unavailable', label: null, role: 'status' });
  assert.equal(lost.profile.name, 'Miami or Bust');
  relay.status = { profiles: [MAIN, CLUB], pairings: [] };
  await askNow(page, 'document.querySelector("[data-pro-status]")?.textContent.trim() === "Offline"');

  // Phone width: the same items, nothing sideways.
  await page.resize(390, 844);
  const phone = await page.eval('({ sideways: document.documentElement.scrollWidth > innerWidth + 1, pill: getComputedStyle(document.querySelector("[data-pro-status]")).display, switcher: document.querySelector(".pro-profile-button").getBoundingClientRect().width > 0 })');
  assert.deepEqual(phone, { sideways: false, pill: 'flex', switcher: true });
});

test('the live side for someone who is not an admin, and when Relay\'s answer is not to be trusted', opts, async (t) => {
  const relay = await relayPro(t);
  const MARKUP = '<img src=x onerror="window.__pwned=1"><b>Club</b>';
  relay.shell = OPERATOR_SHELL;
  relay.status = {
    profiles: [MAIN, { id: 'club', name: MARKUP, color: 'red;background:url(//evil.example/x)', status: 'live', startedAt: new Date(Date.now() - 5000).toISOString(), testMode: false }, { id: 'x y', name: 'Bad id', status: 'live' }],
    // Not theirs to see: Relay sends an operator none, and the shell names no place to review them.
    pairings: [{ id: 'p-1', appName: MARKUP, code: 'KQ7-2MX', expiresAt: new Date(Date.now() + 600_000).toISOString() }],
  };
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}/studio/`, { width: 1280, height: 900 });
  await drawn(page);
  await page.waitFor('document.querySelector(".pro-live-summary")', 10000);
  const seen = await liveOf(page);
  assert.deepEqual(seen.summary, { tag: 'SPAN', text: `1 live${MARKUP} is live`, cls: ['is-live'], href: null, title: `${MARKUP} is live`, label: `${MARKUP} is live`, role: 'status' }, 'no page of profiles for them: not a link');
  assert.equal(seen.banner, null);
  await page.eval('document.querySelector(".pro-profile-button").click()');
  const menu = await profileMenuOf(page);
  assert.deepEqual(menu.items.map((i) => i[0]), ['Main', MARKUP], 'markup in a name shows as text; a profile with an id that isn\'t one is left out');
  assert.equal(menu.manage, null, 'no "Manage profiles" for them');
  await page.eval('[...document.querySelectorAll(".pro-profile-menu [role=menuitemradio]")][1].click()');
  const chosen = await liveOf(page);
  assert.deepEqual(chosen.profile.dot, [true, ''], 'a colour that isn\'t six hex digits is no colour');
  assert.deepEqual(chosen.underline, [false, 'none']);
  assert.equal(await page.eval('document.querySelectorAll("header[data-pro-shell] img:not(.pro-brand img), header[data-pro-shell] b, .pro-banners b, .pro-banners img").length'), 0);
  assert.equal(await page.eval('window.__pwned'), undefined);

  // A shell that names no place to ask (an older Relay): the header without the live side, and
  // without a footer when it names no build. Nothing asked.
  // (As on a first visit: the header this browser remembers from the page before did name one,
  // and would ask it once before Relay's answer takes its place.)
  await page.eval(`localStorage.removeItem(${JSON.stringify(FRAME_KEY)})`);
  const asked = relay.asked('/api/pro/status').length;
  relay.shell = { ...OPERATOR_SHELL, live: undefined, version: undefined };
  await page.goto(`${relay.url}/studio/?older`);
  await drawn(page);
  await sleep(500);
  assert.deepEqual(await page.eval('[...document.querySelector(".pro-topbar-inner").children].map((c) => c.className.split(" ")[0])'), ['pro-icon-btn', 'pro-brand', 'pro-spacer', 'pro-user-menu']);
  assert.equal(await page.eval('document.querySelector("footer[data-pro-footer]")'), null);
  assert.equal(relay.asked('/api/pro/status').length, asked);
  assert.deepEqual(page.problems, []);
});

test('the menu is read again when the session is: a change made in Relay shows, and a read that fails keeps the header', opts, async (t) => {
  const relay = await relayPro(t);
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}/studio/`, { width: 1280, height: 900 });
  await drawn(page);
  await go(page, '/settings');
  await page.waitFor('document.querySelector("[data-part=appearance] button")', 10000);
  assert.equal((await headerOf(page)).labels.length, 12);
  // Made an operator in Relay meanwhile; a look saved here reads the session, and the menu, again.
  relay.shell = { ...SHELL, user: { username: 'juan', role: 'operator' }, nav: NAV.filter((item) => !['destinations', 'accounts', 'settings'].includes(item.id)) };
  await click(page, '[data-view] button', 'Compact');
  await page.waitFor('document.querySelectorAll("header[data-pro-shell] .pro-nav-link").length === 9', 10000);
  assert.deepEqual((await headerOf(page)).current, [], 'no Settings item left to mark');
  // Relay not answering the next time: the header stays as it is.
  relay.shell = undefined;
  const asked = relay.asked('/api/pro/shell').length;
  await click(page, '[data-view] button', 'Comfortable');
  const until = Date.now() + 10000;
  while (relay.asked('/api/pro/shell').length === asked && Date.now() < until) await sleep(50);
  await sleep(300);
  const header = await headerOf(page);
  assert.deepEqual([header.pro, header.own, header.labels.length, header.title], [true, false, 9, 'Settings · Overlays · Relay Pro']);
});

test('Relay\'s answer is untrusted: an address of another origin or with a script is left out, markup in a label or a name shows as text', opts, async (t) => {
  const relay = await relayPro(t);
  const MARKUP = '<img src=x onerror="window.__pwned=1"><b>Live</b>';
  relay.shell = {
    brand: '<script>window.__pwned=1</script><i>Relay Pro</i>',
    user: { username: '<u onclick="window.__pwned=1">juan</u>', role: '<s>admin</s>' },
    nav: [
      { id: 'dashboard', label: 'Dashboard', href: '/' },
      { id: 'e1', label: 'Elsewhere', href: '//evil.example/x' },
      { id: 'e2', label: 'Script', href: 'javascript:window.__pwned=1' },
      { id: 'e3', label: 'Absolute', href: 'https://evil.example/' },
      { id: 'e4', label: 'Backslash', href: '/\\evil.example' },
      { id: 'e5', label: 'Tab', href: '/\t/evil.example' },
      { id: 'e6', label: 'Data', href: 'data:text/html,<script>window.__pwned=1</script>' },
      { id: 'e7', label: 'Line', href: '/a\njavascript:window.__pwned=1' },
      { id: 'live', label: MARKUP, href: '/studio/#/live' },
      { id: 'chat', label: 'Chat', href: '/chat' },
      { id: 'profile', label: 'My account', href: 'javascript:window.__pwned=1' },
    ],
    logout: { method: 'POST', path: '//evil.example/logout', next: 'https://evil.example/' },
    studio: { enabled: true },
  };
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}/studio/`, { width: 1280, height: 900 });
  await drawn(page);
  const header = await headerOf(page);
  assert.deepEqual([header.pro, header.own], [true, false]);
  assert.deepEqual(header.labels, ['Dashboard', MARKUP, 'Chat']);
  assert.deepEqual(header.hrefs, ['/', '#/live', '/chat']);
  assert.deepEqual(header.current, [MARKUP]);
  assert.equal(header.brand, '<script>window.__pwned=1</script><i>Relay Pro</i>');
  assert.equal(header.title, 'Live · <script>window.__pwned=1</script><i>Relay Pro</i>');
  await page.eval('document.querySelector(".pro-user-button").click()');
  const seen = await page.eval(`(() => {
    const pro = document.querySelector('header[data-pro-shell]');
    return {
      // Nothing of the answer became an element: the mark is the only image, the icon the only drawing.
      made: [...pro.querySelectorAll('img:not(.pro-brand img), b, i, u, s, script, iframe, [onclick], [onerror]')].length,
      origins: [...pro.querySelectorAll('a')].every((a) => new URL(a.href).origin === location.origin),
      name: pro.querySelector('.pro-user-name').textContent,
      role: pro.querySelector('.pro-user-menu .pro-menu-header').innerText,
      items: [...pro.querySelectorAll('.pro-user-menu .pro-menu [role=menuitem]')].map((i) => i.textContent),
      footer: pro.querySelector('.pro-nav-mobile-footer').textContent,
      pwned: window.__pwned,
    };
  })()`);
  assert.equal(seen.made, 0);
  assert.equal(seen.origins, true);
  assert.equal(seen.name, '<u onclick="window.__pwned=1">juan</u>');
  assert.match(seen.role, /Operator/, 'a role that isn\'t Relay\'s admin reads as the lesser one');
  assert.deepEqual(seen.items, [], 'no profile page and no sign-out it could use: neither offered');
  assert.match(seen.footer, /Signed in as <u onclick="window.__pwned=1">juan<\/u> \(<s>admin<\/s>\)$/);
  assert.equal(seen.pwned, undefined);
  assert.deepEqual(page.problems, []);
  assert.equal(relay.requests.some((r) => /evil/.test(r.path)), false);
});

test('with no shell to be had the admin UI keeps its own header', opts, async (t) => {
  const relay = await relayPro(t);
  const browser = await launchBrowser(t);
  const page = await browser.open('about:blank', { width: 1280, height: 900 });
  const answers = {
    'not there (404)': undefined,
    'an error (500)': (req, res) => res.writeHead(500, { 'content-type': 'application/json' }).end('{"error":"boom"}'),
    'not signed in to Relay (401)': (req, res) => res.writeHead(401, { 'content-type': 'application/json' }).end('{"code":"unauthenticated"}'),
    'a page, not JSON': (req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Relay Pro</title>'),
    'JSON that doesn\'t parse': (req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end('{"brand":'),
    'no menu in it': { brand: 'Relay Pro', user: { username: 'juan', role: 'admin' } },
    'no item that can be used': { ...SHELL, nav: [{ id: 'x', label: 'X', href: 'https://evil.example/' }] },
    'nobody named': { ...SHELL, user: {} },
    'a connection cut': (req, res) => res.destroy(),
  };
  for (const [what, answer] of Object.entries(answers)) {
    relay.shell = answer;
    const asked = relay.asked('/api/pro/shell').length;
    await page.goto(`${relay.url}/studio/?${encodeURIComponent(what)}`);
    await drawn(page);
    assert.ok(relay.asked('/api/pro/shell').length > asked, what); // a browser may ask again when the connection is cut
    const header = await headerOf(page);
    assert.deepEqual([header.pro, header.own, header.flagged], [false, true, false], what);
    assert.equal(await page.eval('document.querySelector("[data-pro-shell]")'), null, what);
    assert.equal(header.title, 'Live · CTD Overlay', what);
    assert.deepEqual(header.icons, ['ui/icon.svg', 'ui/icon-1024.png'], what);
    assert.deepEqual(header.ownCurrent, ['Live'], what);
    assert.equal(await page.eval('document.querySelector("[data-brand-name]").textContent'), 'CTD Overlay', what);
  }
  // And its own words, as on its own port.
  await go(page, '/settings/templates');
  await page.waitFor('/The templates that come with/.test(document.querySelector("[data-view]").innerText)', 10000);
  assert.match(await page.eval('document.querySelector("[data-view]").innerText'), /The templates that come with CTD Overlay, and whether/);
  await go(page, '/live');
  // Its own menu works as it always did.
  await click(page, '[data-nav] a', 'Settings');
  await drawn(page, '/settings');
  assert.deepEqual((await headerOf(page)).ownCurrent, ['Settings']);

  // Relay answering again: the next load has Relay Pro's header.
  relay.shell = SHELL;
  await page.goto(`${relay.url}/studio/?again`);
  await drawn(page);
  assert.deepEqual((({ pro, own, title, icons }) => [pro, own, title, icons[0]])(await headerOf(page)), [true, false, 'Live · Relay Pro', '/favicon.svg']);
});

test('a Relay that never answers doesn\'t hold the page: its own header after a few seconds', opts, async (t) => {
  const relay = await relayPro(t);
  const held = [];
  relay.shell = (req, res) => { held.push(res); };
  defer(t, () => { for (const res of held) res.destroy(); });
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}/studio/`, { width: 1280, height: 900 });
  await drawn(page);
  const header = await headerOf(page);
  assert.deepEqual([header.pro, header.own, header.title], [false, true, 'Live · CTD Overlay']);
});

test('outside managed mode nothing is asked of Relay and nothing changes, behind a proxy at /studio/ too', opts, async (t) => {
  const relay = await relayPro(t, { managed: false });
  const { platform } = relay;
  await platform.auth.createOwner({ code: platform.auth.setupCode, username: 'juan', password: PASSWORD }, { ip: '127.0.0.1' });
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}/studio/`, { width: 1280, height: 900 });
  await page.waitFor('location.hash.startsWith("#/login") && document.querySelector("input[name=username]")', 15000);
  assert.equal(await page.eval('document.title'), 'Sign in · CTD Overlay');
  await page.eval(`(() => {
    document.querySelector('input[name=username]').value = 'juan';
    document.querySelector('input[name=password]').value = ${JSON.stringify(PASSWORD)};
    document.querySelector('form').requestSubmit();
  })()`);
  await drawn(page);
  const before = page.problems.length; // the signed-out session check before it (a 401) is expected
  for (const route of ['/overlays', '/settings', '/connections', '/live']) await go(page, route);
  const header = await headerOf(page);
  assert.deepEqual([header.pro, header.own, header.flagged, header.title], [false, true, false, 'Live · CTD Overlay']);
  assert.deepEqual(header.ownCurrent, ['Live']);
  assert.equal(await page.eval('document.querySelector("[data-pro-shell]")'), null);
  assert.deepEqual(await page.eval('[...document.querySelectorAll("[data-nav] a")].map((a) => a.textContent)'), ['Live', 'Overlays', 'Templates', 'Shows', 'Connections', 'Media', 'Settings']);
  assert.equal(await page.eval('getComputedStyle(document.documentElement).scrollPaddingTop'), '64px', 'its own header\'s height');
  assert.deepEqual(page.problems.slice(before), []);
  assert.deepEqual(relay.requests.map((r) => r.path).filter((p) => !p.startsWith('/studio/') && p !== '/favicon.ico'), [], 'nothing outside /studio/: no shell, no font, no mark');
  // Its own sign-out is where it was.
  await go(page, '/settings/account');
  await page.waitFor('[...document.querySelectorAll("[data-view] button")].some((b) => b.textContent === "Sign out")', 10000);

  // And on its own port, as CTD Overlay always was.
  const direct = await browser.open(`${platform.url}/`, { width: 1280, height: 900 });
  await direct.waitFor('document.querySelector("input[name=username]") || !document.querySelector("[data-shell]").hidden', 15000);
  assert.equal(await direct.eval(`fetch('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'juan', password: ${JSON.stringify(PASSWORD)} }) }).then((r) => r.status)`), 200);
  const from = direct.problems.length;
  await direct.goto(`${platform.url}/?signed=1#/live`);
  await direct.waitFor('location.hash === "#/live" && !document.querySelector("[data-view] > .loading") && !document.querySelector("[data-shell]").hidden', 15000);
  assert.deepEqual(await direct.eval('[document.querySelector("[data-pro-shell]"), document.title, document.documentElement.dataset.header ?? null]'), [null, 'Live · CTD Overlay', null]);
  assert.deepEqual(direct.problems.slice(from), [], 'no request for a shell that isn\'t there');
});

test('managed mode on Overlay\'s own port (the owner\'s break-glass sign-in): its own header, Relay not asked', opts, async (t) => {
  const relay = await relayPro(t);
  const { platform } = relay;
  // The owner, seen through Relay once; their break-glass password set on the machine.
  assert.equal((await fetch(`${relay.url}/studio/api/v1/auth/session`)).status, 200);
  const users = (await (await fetch(`${platform.url}/api/v1/users`, { headers: signedIn(platform) })).json()).items;
  const owner = users.find((u) => u.role === 'owner');
  assert.equal((await fetch(`${platform.url}/api/v1/users/${owner.id}`, { method: 'PATCH', headers: signedIn(platform, { 'content-type': 'application/json' }), body: JSON.stringify({ password: PASSWORD }) })).status, 200);

  const browser = await launchBrowser(t);
  const page = await browser.open(`${platform.url}/`, { width: 1280, height: 900 });
  await page.waitFor('location.hash.startsWith("#/login") && document.querySelector("input[name=username]")', 15000);
  await page.eval(`(() => {
    document.querySelector('input[name=username]').value = 'juan';
    document.querySelector('input[name=password]').value = ${JSON.stringify(PASSWORD)};
    document.querySelector('form').requestSubmit();
  })()`);
  await page.waitFor('location.hash === "#/live" && !document.querySelector("[data-view] > .loading") && !document.querySelector("[data-shell]").hidden', 15000);
  const before = page.problems.length;
  assert.deepEqual(await page.eval('fetch("api/v1/auth/session").then((r) => r.json()).then((s) => [s.managed, s.via])'), [true, 'session']);
  await page.goto(`${platform.url}/?again=1#/overlays`);
  await page.waitFor('location.hash === "#/overlays" && !document.querySelector("[data-view] > .loading") && !document.querySelector("[data-shell]").hidden', 15000);
  assert.deepEqual(await page.eval('[document.querySelector("[data-pro-shell]"), document.title]'), [null, 'Overlays · CTD Overlay']);
  assert.deepEqual(page.problems.slice(before), [], 'no request for a shell this port doesn\'t have');
});

test('Log out in Relay Pro\'s header signs out of Relay and lands on its sign-in page; edits not saved are asked about first', opts, async (t) => {
  const relay = await relayPro(t);
  relay.platform.overlays.create({ slug: 'tk-h', template: TESTBED, settings: {} });
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}/studio/#/overlays/tk-h?tab=settings`, { width: 1280, height: 900 });
  await page.waitFor('document.querySelector("[data-pro-shell]:not([hidden])") && document.querySelector("[data-view] .form-actions .btn.primary")', 20000);
  const logOut = async () => {
    await page.eval('document.querySelector(".pro-user-button").click()');
    await click(page, '.pro-user-menu .pro-menu [role=menuitem]', 'Log out');
  };
  const question = async () => {
    await page.waitFor('document.querySelector("dialog[open]")', 5000);
    return page.eval('document.querySelector("dialog[open]").innerText');
  };
  const answer = async (label) => {
    await click(page, 'dialog[open] button', label);
    await page.waitFor('!document.querySelector("dialog")', 5000);
  };

  // An edit not saved: a page of the menu asks, as any link here does; so does Log out.
  await page.eval(`(() => {
    const l = [...document.querySelectorAll('[data-view] label')].find((x) => x.textContent.trim() === 'Accent');
    const i = document.getElementById(l.htmlFor);
    i.value = '#ff0000';
    i.dispatchEvent(new Event('input', { bubbles: true }));
    i.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await click(page, '[data-pro-shell] .pro-nav-link', 'Shows');
  assert.match(await question(), /^LEAVE WITHOUT SAVING\?\s+Your changes to its settings are lost/);
  await answer('Cancel');
  assert.equal(await page.eval('location.hash'), '#/overlays/tk-h?tab=settings');
  await logOut();
  assert.match(await question(), /^LEAVE WITHOUT SAVING\?\s+Your changes to its settings are lost/);
  await answer('Cancel');
  assert.deepEqual([relay.asked('/api/auth/logout', 'POST').length, relay.signedIn, await page.eval('location.pathname')], [0, true, '/studio/'], 'still here, still signed in');

  // Relay not doing it: said, and the person stays signed in, on the page.
  relay.logoutStatus = 500;
  await logOut();
  await answer('Leave');
  await page.waitFor('[...document.querySelectorAll(".toast span")].some((s) => s.textContent.startsWith("Relay Pro could not sign you out"))', 10000);
  assert.deepEqual([relay.signedIn, await page.eval('location.pathname'), await page.eval('document.querySelector("[data-pro-shell]").hidden')], [true, '/studio/', false]);
  const failed = problems(page).length; // the 500 itself

  // Log out: Relay's CSRF token read, the sign-out sent with it and the session cookie, then Relay's sign-in page.
  relay.logoutStatus = 200;
  await logOut();
  await answer('Leave');
  await page.waitFor('location.pathname === "/login" && document.title === "Relay sign-in"', 15000);
  assert.equal(await page.eval('location.search + location.hash'), '');
  assert.equal(relay.signedIn, false);
  const sent = relay.asked('/api/auth/logout', 'POST').at(-1);
  assert.equal(sent.headers['x-csrf-token'], CSRF);
  assert.equal(sent.headers.cookie, 'ctd_session=relay-session');
  assert.ok(relay.asked('/api/auth/me').length >= 1, 'the token asked of Relay');
  assert.deepEqual(problems(page).slice(failed), []);
  // Signed out of Relay is signed out of the Studio: its page goes to Relay's sign-in.
  await page.goto(`${relay.url}/studio/`);
  assert.equal(await page.eval('location.pathname + location.search'), '/login?next=%2Fstudio%2F');
});

test('Log out from the small-screen menu; signed out of Relay already, it still lands on the sign-in page', opts, async (t) => {
  const relay = await relayPro(t);
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}/studio/`, { width: 390, height: 844 });
  await drawn(page);
  relay.signedIn = false; // signed out in another tab
  await page.eval('document.querySelector(".pro-nav-toggle").click()');
  await click(page, '.pro-nav-mobile-footer button', 'Log out');
  await page.waitFor('location.pathname === "/login" && document.title === "Relay sign-in"', 15000);
  assert.equal(relay.asked('/api/auth/logout', 'POST').length, 0, 'nothing left to sign out of');
});

test('the small-screen menu closes on a press outside it, on Escape with the focus back on its button, and when the focus leaves the header', opts, async (t) => {
  const relay = await relayPro(t);
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}/studio/`, { width: 390, height: 844 });
  await drawn(page);
  const isOpen = () => page.eval('document.querySelector("#pro-nav").classList.contains("is-open")');
  const openIt = async () => {
    await page.eval('document.querySelector(".pro-nav-toggle").click()');
    assert.equal(await isOpen(), true);
  };
  await openIt();
  await page.eval('document.querySelector("[data-view]").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))');
  assert.equal(await isOpen(), false);
  await openIt();
  await page.eval('document.querySelector("#pro-nav a").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))');
  assert.equal(await isOpen(), true, 'a press in it is the menu\'s own');
  await page.eval('document.querySelector("#pro-nav a").focus(); document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))');
  assert.deepEqual([await isOpen(), await page.eval('document.activeElement.className.includes("pro-nav-toggle")')], [false, true]);
  await openIt();
  await page.eval('document.querySelector("[data-view]").focus()');
  assert.equal(await isOpen(), false);
});

test('a session that ends under Relay Pro\'s header goes to Relay\'s sign-in and back to the page; never round in circles', opts, async (t) => {
  const relay = await relayPro(t);
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}/studio/`, { width: 1280, height: 900 });
  await drawn(page);
  // Relay's session over (signed out elsewhere, expired): the next request finds out.
  relay.signedIn = false;
  await page.eval('location.hash = "#/shows"');
  await page.waitFor('location.pathname === "/login" && document.title === "Relay sign-in"', 15000);
  assert.equal(await page.eval('new URLSearchParams(location.search).get("next")'), '/studio/#/shows', 'back to the page after signing in');
  assert.equal(await page.eval('location.hash'), '');
  // Signed in again: Relay's sign-in page goes on to it.
  relay.signedIn = true;
  await page.goto(`${relay.url}/login?next=${encodeURIComponent('/studio/#/shows')}`);
  await drawn(page, '/shows');
  assert.deepEqual((await headerOf(page)).current, ['Shows']);

  // The Studio refusing someone Relay has signed in: Relay's sign-in sends them straight back, so
  // the second time the page stays and says the session ended.
  relay.refuse = (at) => at === '/studio/api/v1/overlays';
  await page.eval('sessionStorage.clear()'); // as if the sign-in before was long ago
  await page.eval('location.hash = "#/overlays"');
  await page.waitFor('location.pathname === "/studio/" && location.hash.startsWith("#/login") && document.querySelector("input[name=username]")', 20000);
  await sleep(1000);
  assert.equal(await page.eval('location.pathname + location.hash.split("?")[0]'), '/studio/#/login', 'and stays there');
  assert.equal(relay.asked('/login').length, 3, 'sent to Relay\'s sign-in once for it');
});

// (Relay Max's menu, and the lists beside its pages: ui-sections.test.js.)
test('the menu Relay serves is the menu it defines', { skip: existsSync(RELAY_SHELL) ? false : 'Relay\'s shell is not beside overlay/ (not Relay Pro\'s checkout)' }, () => {
  const source = readFileSync(RELAY_SHELL, 'utf8');
  // The menu's definition, in its order: relay('id', 'Label', '/href'…) and studio('id', 'Label').
  const from = source.indexOf('export const SHELL_NAV:');
  const defined = [...source.slice(from, source.indexOf('];', from)).matchAll(/^\s+(?:relay\((?:'([\w-]+)'|SHELL_ASSETS_ID), '([^']+)', '([^']+)'|studio\('([\w-]+)', '([^']+)'\))/gm)]
    .map((m) => (m[2] ? { id: m[1] ?? 'assets', label: m[2], href: m[3] } : { id: m[4], label: m[5], href: `/studio/#/${m[4]}` }));
  // Assets is an item only while the Studio is off: with it on it is a tab of Media.
  assert.deepEqual(defined.filter((item) => item.id === 'assets').map((item) => item.href), ['/assets']);
  assert.deepEqual(defined.filter((item) => item.id !== 'assets'), NAV, 'an admin\'s menu with the Studio on');
});

// Relay's own page frame, as its web UI draws it (relay/web/src/components/AppShell.tsx,
// ProfileSwitcher.tsx, PairingBanner.tsx: the same elements and classes): an admin's menu with the
// Studio on, Live the page shown; two profiles on air, the one on screen (with a colour, in test
// mode) and another; an app asking to pair; the footer. `open`: which menu is open. `max`: Relay
// Max's, whose menu of five stands in the top bar, after the brand, and which has the Video chip.
const ICON_PATHS = {
  menu: ['M4 7h16M4 12h16M4 17h16'], chevron: ['m6 9 6 6 6-6'], check: ['m5 12.5 4.5 4.5L19 7.5'],
  flask: ['M9 3h6M10 3v6.5L4.6 18.4A1.7 1.7 0 0 0 6 21h12a1.7 1.7 0 0 0 1.4-2.6L14 9.5V3M7.5 15h9'],
  layers: ['m12 3 9 5-9 5-9-5 9-5Z', 'm3 13 9 5 9-5'], plug: ['M9 2v5M15 2v5M6 7h12v4a6 6 0 0 1-12 0V7ZM12 17v5'],
};
const svg = (name, size = 20, cls = '') => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"${cls ? ` class="${cls}"` : ''}>${ICON_PATHS[name].map((d) => `<path d="${d}"/>`).join('')}</svg>`;
const LOOK_COLOR = '#E11D48';
function relayHeaderPage(open = 'account', max = false) {
  const brand = max ? 'Relay Max' : 'Relay Pro';
  const links = (max ? maxShell(SHELL).nav : NAV).map((item) => `<a class="nav-link" href="${item.href}"${item.id === (max ? 'obs' : 'live') ? ' aria-current="page"' : ''}>${item.label}</a>`).join('');
  const nav = `<nav id="main-nav" class="nav" aria-label="Main"><div class="nav-inner">${links}<div class="nav-mobile-footer"><span class="muted small truncate">Signed in as <strong>juan</strong> (admin)</span><button type="button" class="btn btn-secondary btn-sm">Log out</button></div></div></nav>`;
  const liveStatus = '<span class="profile-menu-status tone-live"><span class="dot tone-live dot-pulse" aria-hidden="true"></span>LIVE</span>';
  const profileMenu = `<div class="menu profile-menu" role="menu" aria-label="Streaming profiles"><div class="menu-header"><div class="small muted">Streaming profile</div><div class="profile-menu-live">2 live: Main · Miami or Bust</div></div>
<button type="button" role="menuitemradio" aria-checked="false" class="menu-item profile-menu-item"><span class="profile-dot is-empty" aria-hidden="true"></span><span class="profile-menu-name truncate">Main</span>${liveStatus}<span class="profile-menu-check"></span></button>
<button type="button" role="menuitemradio" aria-checked="true" class="menu-item profile-menu-item is-current"><span class="profile-dot" style="background:${LOOK_COLOR}" aria-hidden="true"></span><span class="profile-menu-name truncate">Miami or Bust</span><span class="profile-menu-test" title="Test mode">${svg('flask', 14)}<span class="sr-only">test mode</span></span>${liveStatus}<span class="profile-menu-check">${svg('check', 16)}</span></button>
<a class="menu-item profile-menu-manage" role="menuitem" href="/profiles">${svg('layers', 16)}Manage profiles</a></div>`;
  const accountMenu = '<div class="menu" role="menu"><div class="menu-header"><div class="truncate"><strong>juan</strong></div><div class="muted small">Administrator</div></div><a class="menu-item" role="menuitem" href="/profile">Account &amp; security</a><button type="button" class="menu-item is-danger" role="menuitem">Log out</button></div>';
  return `<!doctype html><html lang="en"${max ? ' data-edition="max"' : ''}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${brand}</title>
<link rel="stylesheet" href="/styles.css"><link rel="icon" href="/favicon.svg"></head><body><div class="app has-profile-color" style="--profile-color:${LOOK_COLOR}">
<header class="topbar"><div class="topbar-inner">
<button type="button" class="icon-btn nav-toggle" aria-label="Open menu" aria-expanded="false" aria-controls="main-nav">${svg('menu')}</button>
<a class="brand" href="/" aria-label="${brand} home"><img src="/favicon.svg" alt="" width="26" height="26"><span class="brand-text">${brand}</span></a>
${max ? nav : ''}
<div class="profile-switcher"><button type="button" class="profile-button" aria-haspopup="menu" aria-expanded="${open === 'profile'}"><span class="profile-dot" style="background:${LOOK_COLOR}" aria-hidden="true"></span><span class="profile-button-name truncate">Miami or Bust</span><span class="dot tone-live dot-pulse profile-button-live" aria-hidden="true"></span>${svg('chevron', 14, 'profile-button-chevron')}</button>${open === 'profile' ? profileMenu : ''}</div>
<div class="spacer"></div>
<a href="/profiles" class="live-pill is-live live-summary"><span class="dot tone-live dot-pulse" aria-hidden="true"></span><span class="live-summary-short">2<span class="live-summary-word"> live</span></span><span class="live-summary-long truncate">2 live: Main · Miami or Bust</span></a>
<a href="/" class="live-pill is-test">${svg('flask', 14)}<span>TEST<span class="test-pill-long"> MODE</span></span></a>
${max ? '<a href="/settings?tab=health" class="live-pill video-chip is-quiet"><span class="dot tone-success" aria-hidden="true"></span><span class="video-chip-name">Video</span><span class="video-chip-state">Running</span></a>' : ''}
<a href="/" class="live-pill is-live" data-status><span class="dot tone-live dot-pulse" aria-hidden="true"></span>LIVE<span class="live-elapsed">01:15</span></a>
<div class="user-menu"><button type="button" class="user-button" aria-haspopup="menu" aria-expanded="${open === 'account'}" aria-label="Account menu for juan"><span class="avatar" aria-hidden="true">j</span><span class="user-name truncate">juan</span></button>
${open === 'account' ? accountMenu : ''}</div>
</div>
${max ? '' : nav}
</header><main class="main" id="main"><div class="pairing-banner" role="status">${svg('plug', 18)}<span class="pairing-banner-text">CTD OBS plugin wants to connect to ${brand} (code KQ7-2MX).</span><a class="btn btn-primary btn-sm" href="/settings?tab=api&amp;pair=p-1">Review</a></div><h1>Live</h1></main>
<footer class="app-footer muted small">${brand} v0.2.120 · <a href="https://github.com/ItsLimitlezz/Relay-Pro/commit/d6b0c9e" target="_blank" rel="noreferrer">build d6b0c9e</a> · API 1.22</footer></div></body></html>`;
}
// The same on the Studio's side: what Relay serves for it.
const LOOK_SHELL = { ...SHELL, version: { ...VERSION, buildDate: null } };
const lookStatus = () => ({
  profiles: [{ ...MAIN, status: 'live', startedAt: new Date(Date.now() - 3600_000).toISOString() }, { id: 'club', name: 'Miami or Bust', color: LOOK_COLOR, status: 'live', startedAt: new Date(Date.now() - 75_000).toISOString(), testMode: true }],
  pairings: [{ id: 'p-1', appName: 'CTD OBS plugin', code: 'KQ7-2MX', expiresAt: new Date(Date.now() + 3600_000).toISOString() }],
});

// Each part of the page frame: Relay's selector; the Studio's is the same with "pro-" before each
// class (STUDIO_PARTS: where it isn't).
const PARTS = {
  header: '.topbar', bar: '.topbar-inner', toggle: '.nav-toggle', toggleIcon: '.nav-toggle svg', brand: '.brand', mark: '.brand img', brandText: '.brand-text', spacer: '.spacer',
  switcher: '.profile-switcher', profileButton: '.profile-button', profileDot: '.profile-button .profile-dot', profileName: '.profile-button-name', othersLive: '.profile-button-live', chevron: '.profile-button-chevron',
  summary: '.live-summary', summaryDot: '.live-summary .dot', summaryShort: '.live-summary-short', summaryWord: '.live-summary-word', summaryLong: '.live-summary-long',
  testPill: '.live-pill.is-test', testIcon: '.live-pill.is-test svg', testLong: '.test-pill-long',
  status: '.live-pill[data-status]', statusDot: '.live-pill[data-status] .dot', elapsed: '.live-elapsed',
  account: '.user-menu', accountButton: '.user-button', avatar: '.avatar', userName: '.user-name',
  nav: '.nav', navRow: '.nav-inner', first: '.nav-link', current: '.nav-link[aria-current="page"]', last: '.nav-link:last-of-type',
  footer: '.nav-mobile-footer', footerWho: '.nav-mobile-footer span', footerLogOut: '.nav-mobile-footer button',
  banner: '.pairing-banner', bannerIcon: '.pairing-banner > svg', bannerText: '.pairing-banner-text', review: '.pairing-banner a',
  foot: '.app-footer', footLink: '.app-footer a',
};
// Relay Max only.
const VIDEO_PARTS = { video: '.video-chip', videoDot: '.video-chip .dot', videoName: '.video-chip-name', videoState: '.video-chip-state' };
// With one of the two menus open.
const ACCOUNT_PARTS = { menu: '.user-menu .menu', menuHeader: '.user-menu .menu-header', menuName: '.user-menu .menu-header strong', menuRole: '.user-menu .menu-header .muted', menuLink: '.user-menu a.menu-item', menuLogOut: '.user-menu button.menu-item' };
const PROFILE_PARTS = {
  profileMenu: '.profile-menu', profileMenuHead: '.profile-menu .menu-header', profileMenuTitle: '.profile-menu .menu-header .muted', profileMenuLive: '.profile-menu-live',
  item: '.profile-menu-item', itemDot: '.profile-menu-item .profile-dot', itemName: '.profile-menu-name', itemStatus: '.profile-menu-status', itemStatusDot: '.profile-menu-status .dot', itemCheck: '.profile-menu-check',
  chosen: '.profile-menu-item.is-current', chosenDot: '.profile-menu-item.is-current .profile-dot', chosenTest: '.profile-menu-test', chosenTestIcon: '.profile-menu-test svg', chosenCheck: '.profile-menu-item.is-current .profile-menu-check svg',
  manage: '.profile-menu-manage', manageIcon: '.profile-menu-manage svg',
};
const STUDIO_PARTS = {
  status: '.pro-live-pill[data-pro-status]', statusDot: '.pro-live-pill[data-pro-status] .pro-dot', review: '.pro-pairing-banner a',
  videoName: '.pro-video-name', videoState: '.pro-video-state',
};
const studioOf = (parts) => Object.fromEntries(Object.entries(parts).map(([name, selector]) => [name, STUDIO_PARTS[name] ?? selector.replace(/\.(?!is-)/g, '.pro-')]));
const LOOK = ['display', 'position', 'zIndex', 'boxSizing', 'marginTop', 'marginRight', 'marginBottom', 'marginLeft', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
  'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'borderTopStyle', 'borderBottomStyle', 'borderTopColor', 'borderBottomColor', 'borderLeftColor', 'borderTopLeftRadius', 'borderBottomRightRadius',
  'backgroundColor', 'backgroundImage', 'backdropFilter', 'boxShadow', 'color', 'opacity', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight', 'textTransform', 'textDecorationLine', 'textAlign', 'whiteSpace', 'textOverflow',
  'flexDirection', 'flexGrow', 'flexShrink', 'flexBasis', 'alignItems', 'justifyContent', 'columnGap', 'rowGap', 'overflowX', 'overflowY', 'maxWidth', 'maxHeight', 'minWidth', 'minHeight', 'cursor', 'stroke', 'fill'];
const lookOf = (page, parts) => page.eval(`(async () => {
  await document.fonts.ready;
  // Colours on their way to the theme are there: a busy machine draws no frame for a while. A
  // link's follows its text's, so again until nothing moves.
  for (let i = 0; i < 10; i += 1) {
    const moving = document.getAnimations().filter((a) => a instanceof CSSTransition && a.playState !== 'finished');
    if (i && !moving.length) break;
    for (const a of moving) a.finish();
  }
  const out = {};
  for (const [name, selector] of Object.entries(${JSON.stringify(parts)})) {
    const el = document.querySelector(selector);
    if (!el) { out[name] = 'missing'; continue; }
    const css = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    out[name] = { box: [box.left, box.top, box.width, box.height].map((n) => Math.round(n * 10) / 10), ...Object.fromEntries(${JSON.stringify(LOOK)}.map((p) => [p, css[p]])) };
  }
  return out;
})()`);

const LOOK_OPTS = { ...opts, timeout: 300000, skip: browserSkip || (existsSync(RELAY_CSS) ? false : 'Relay\'s stylesheet is not beside overlay/ (not Relay Pro\'s checkout)') };
test('the page frame has Relay\'s look: every part of the header, the banner and the footer the same box and the same computed style as Relay\'s own stylesheet gives it, Night and Paper, wide to phone', LOOK_OPTS, (t) => sameLook(t, false));
test('so has Relay Max\'s, with its menu in the top bar: one row, part by part, at every width where a part of it steps back', LOOK_OPTS, (t) => sameLook(t, true));
async function sameLook(t, max) {
  // Relay's side: its stylesheet as it is in relay/, on the structure its web UI draws.
  const own = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://relay.invalid');
    const at = url.pathname;
    if (at === '/') res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(relayHeaderPage(url.searchParams.get('open') ?? 'account', max));
    else if (at === '/styles.css') res.writeHead(200, { 'content-type': 'text/css; charset=utf-8' }).end(readFileSync(RELAY_CSS));
    else if (at === '/favicon.svg') res.writeHead(200, { 'content-type': 'image/svg+xml' }).end(MARK);
    else if (/^\/fonts\/[\w-]+\.woff2$/.test(at) && existsSync(path.join(FONTS, path.basename(at)))) res.writeHead(200, { 'content-type': 'font/woff2' }).end(readFileSync(path.join(FONTS, path.basename(at))));
    else res.writeHead(404).end();
  });
  await new Promise((resolve) => own.listen(0, '127.0.0.1', resolve));
  defer(t, () => new Promise((resolve) => { own.close(resolve); own.closeAllConnections(); }));
  const relay = await relayPro(t);
  relay.shell = max ? maxShell(LOOK_SHELL) : LOOK_SHELL;
  relay.status = { ...lookStatus(), ...(max ? { video: { label: 'Running', tone: 'success', pulse: false, quiet: true, href: '/settings?tab=health' } } : {}) };
  const browser = await launchBrowser(t);
  const theirs = await browser.open(`http://127.0.0.1:${own.address().port}/`, { width: 1440, height: 900 });
  const ours = await browser.open(`${relay.url}/studio/`, { width: 1440, height: 900 });
  await drawn(ours);
  // The profile on screen is the second one, as on Relay's side.
  await ours.waitFor('document.querySelectorAll(".pro-profile-menu [role=menuitemradio]").length === 2', 10000);
  await ours.eval('document.querySelector(".pro-profile-button").click(); document.querySelectorAll(".pro-profile-menu [role=menuitemradio]")[1].click()');
  await ours.waitFor('document.querySelector(".pro-live-elapsed") && document.querySelector(".pro-pairing-banner-text")', 10000);
  for (const page of [theirs, ours]) await page.send('Emulation.setScrollbarsHidden', { hidden: true });
  // Still: a dot's pulse is a shadow that changes by the moment. Both stylesheets stop it here.
  const media = (page, value) => page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
  // A button's colours move to the other theme's over 80 ms, and only in the tab in front.
  const look = async (page, parts, value) => {
    await page.send('Page.bringToFront');
    await media(page, value);
    await sleep(250);
    return lookOf(page, parts);
  };
  const same = (want, got, parts, where) => {
    // Relay's header is an item of its page's column, as the Studio's is of its body; what "auto"
    // computes to for its least size is the one thing that may differ, and lays out the same.
    for (const part of [want.header, got.header]) if (part) { delete part.minWidth; delete part.minHeight; }
    // The footer is under the page, and the two pages are not the same height: not its top.
    for (const side of [want, got]) for (const name of ['foot', 'footLink']) if (side[name]?.box) side[name].box[1] = 0;
    // The time on air counts on the Studio's side: the same width (the same number of figures).
    for (const name of Object.keys(parts)) {
      assert.notEqual(want[name], 'missing', `${name}: Relay's side has it`);
      assert.deepEqual(got[name], want[name], `${name} ${where}`);
    }
  };

  // The account menu open on both sides, nothing focused (a focus ring is a shadow).
  await ours.eval('document.querySelector(".pro-user-button").click(); document.activeElement?.blur()');
  for (const [width, height] of [...(max ? [[1920, 1080]] : []), [1600, 900], [1440, 900], [1280, 800], [1180, 800], [1000, 800], [700, 800], [390, 844]]) {
    for (const page of [theirs, ours]) await page.resize(width, height);
    // Below the menu button's breakpoint: the menu open on both sides, as its button leaves it.
    const small = width <= 1100;
    await theirs.eval(`document.querySelector('.nav').classList.toggle('is-open', ${small})`);
    if (small !== await ours.eval('document.querySelector(".pro-nav").classList.contains("is-open")')) await ours.eval('document.querySelector(".pro-nav-toggle").click()');
    for (const value of ['dark', 'light']) {
      const parts = { ...PARTS, ...(max ? VIDEO_PARTS : {}), ...ACCOUNT_PARTS };
      const want = await look(theirs, parts, value);
      assert.equal(want.header.box[3], small ? 56 : max ? 48 : 96, `the header's height at ${width}px`);
      same(want, await look(ours, studioOf(parts), value), parts, `at ${width}px, ${value}`);
    }
  }

  // The profile menu open on both sides.
  await theirs.goto(`http://127.0.0.1:${own.address().port}/?open=profile`);
  await theirs.send('Emulation.setScrollbarsHidden', { hidden: true });
  await ours.eval('if (document.querySelector(".pro-nav").classList.contains("is-open")) document.querySelector(".pro-nav-toggle").click(); document.querySelector(".pro-profile-button").click(); document.activeElement?.blur()');
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    for (const page of [theirs, ours]) await page.resize(width, height);
    for (const value of ['dark', 'light']) {
      const parts = { profileButton: PARTS.profileButton, ...PROFILE_PARTS };
      same(await look(theirs, parts, value), await look(ours, studioOf(parts), value), parts, `at ${width}px, ${value}, the profile menu open`);
    }
  }
  assert.deepEqual(ours.problems, []);
}

test('under Relay Pro\'s header the page has Relay\'s look: its faces, and Night or Paper as the system is, whatever theme was chosen here', opts, async (t) => {
  const relay = await relayPro(t);
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}/studio/#/settings/appearance`, { width: 1280, height: 900 });
  await drawn(page, '/settings/appearance');
  await page.waitFor('document.querySelector("[data-part=appearance] .card button")', 10000);
  const look = () => page.eval(`(async () => {
    await document.fonts.ready;
    const css = (sel, prop) => getComputedStyle(document.querySelector(sel))[prop];
    return {
      page: css('body', 'backgroundColor'), ink: css('body', 'color'), bar: css('.pro-topbar', 'color'),
      faces: [css('body', 'fontFamily'), css('[data-view] h1', 'fontFamily'), css('[data-view] .card h2', 'fontFamily')].map((f) => f.split(',')[0].replace(/["']/g, '')),
    };
  })()`);
  await scheme(page, 'dark');
  const night = await look();
  assert.deepEqual([night.page, night.ink, night.bar], ['rgb(4, 7, 12)', 'rgb(242, 251, 255)', 'rgb(242, 251, 255)'], 'Night, the page as its header');
  assert.deepEqual(night.faces, ['Space Mono', 'Chakra Petch', 'Space Grotesk'], 'text, the page title, a card\'s title');
  // Relay's fonts, from its origin's root: the text's and the headings', beside the header's.
  const until = Date.now() + 10000;
  const fonts = ['/fonts/SpaceMono-Regular.woff2', '/fonts/SpaceGrotesk-Bold.woff2', '/fonts/ChakraPetch-Bold.woff2'];
  while (!fonts.every((f) => relay.asked(f).length) && Date.now() < until) await sleep(50);
  assert.deepEqual(fonts.filter((f) => !relay.asked(f).length), [], 'asked of Relay');
  await scheme(page, 'light');
  const paper = await look();
  assert.deepEqual([paper.page, paper.ink, paper.bar], ['rgb(242, 251, 255)', 'rgb(4, 7, 12)', 'rgb(4, 7, 12)'], 'Paper, the page as its header');

  // A theme chosen in the Studio (kept from its own port): the page stays with the system, as its
  // header and Relay's pages do, so the two never disagree.
  await page.eval('document.documentElement.dataset.theme = "dark"');
  const chosenDark = await look();
  assert.deepEqual([chosenDark.page, chosenDark.ink, chosenDark.bar], [paper.page, paper.ink, paper.bar], 'Dark chosen, the system light: Paper');
  await scheme(page, 'dark');
  await page.eval('document.documentElement.dataset.theme = "light"');
  const chosenLight = await look();
  assert.deepEqual([chosenLight.page, chosenLight.ink, chosenLight.bar], [night.page, night.ink, night.bar], 'Light chosen, the system dark: Night');
  await page.eval('delete document.documentElement.dataset.theme');
  // So Settings → Appearance offers neither a theme nor an accent here; the density stays.
  const offered = await page.eval('({ buttons: [...document.querySelectorAll("[data-part=appearance] .card button")].map((b) => b.textContent), text: document.querySelector("[data-part=appearance] .card").innerText, accent: !!document.querySelector("[data-view] input[type=color]") })');
  assert.deepEqual(offered.buttons.filter((b) => ['System', 'Light', 'Dark', 'Default'].includes(b)), [], 'no theme and no accent to choose');
  assert.match(offered.text, /Light or dark follows this device's setting\./);
  assert.doesNotMatch(offered.text, /Theme|Accent colour/i, 'only what works here is shown');
  assert.equal(offered.accent, false);
  assert.ok(offered.buttons.includes('Comfortable') && offered.buttons.includes('Compact'), offered.buttons.join(', '));

  // An accent chosen on Overlay's own port is kept, and not applied here: a button, a tab and the
  // header are Relay Pro's cyan, as on Relay's pages.
  const accents = () => page.eval(`(() => {
    const css = (el) => getComputedStyle(el);
    const root = document.documentElement;
    return {
      own: root.dataset.accent ?? null, inline: root.style.getPropertyValue('--accent'),
      token: css(root).getPropertyValue('--accent').trim(),
      chosen: css(document.querySelector('[data-part=appearance] button.btn[aria-pressed="true"]')).backgroundColor,
      current: css(document.querySelector('.pro-nav-link[aria-current="page"]')).color,
    };
  })()`);
  const cyan = await accents();
  assert.deepEqual(cyan, { own: null, inline: '', token: '#39e7ff', chosen: 'rgb(57, 231, 255)', current: 'rgb(57, 231, 255)' });
  assert.equal(await page.eval(`fetch('/studio/api/v1/auth/session').then((r) => r.json()).then((s) => fetch('/studio/api/v1/auth/preferences', { method: 'PUT', headers: { 'content-type': 'application/json', 'x-skp-csrf': s.csrf }, body: JSON.stringify({ accent: '#ff8800' }) })).then((r) => r.status)`), 200);
  await page.goto(`${relay.url}/studio/?accent#/settings/appearance`);
  await drawn(page, '/settings/appearance');
  await page.waitFor('document.querySelector("[data-part=appearance] button.btn[aria-pressed]")', 10000);
  assert.equal(await page.eval('fetch("/studio/api/v1/auth/session").then((r) => r.json()).then((s) => s.user.preferences.accent)'), '#ff8800', 'kept');
  assert.deepEqual(await accents(), cyan, 'not applied under Relay Pro\'s header');
  assert.deepEqual(page.problems, []);
  // With no shell to be had (its own header), the same person's accent is theirs again.
  relay.shell = undefined;
  await page.goto(`${relay.url}/studio/?own#/settings/appearance`);
  await drawn(page, '/settings/appearance');
  await page.waitFor('document.querySelector("[data-view] input[type=color]")', 10000);
  assert.deepEqual(await page.eval('[document.documentElement.dataset.accent, document.documentElement.style.getPropertyValue("--accent"), document.querySelector("[data-view] input[type=color]").value]'), ['own', '#ff8800', '#ff8800']);
  // The installation's name and logo stay away: the person still came through Relay Pro.
  assert.deepEqual(await page.eval('[...document.querySelectorAll("[data-view] section.card h2")].map((h) => h.textContent)'), ['How the admin looks']);
  // Nothing failed but the shell this test took away.
  assert.deepEqual(page.problems.filter((p) => !p.includes('/api/pro/shell')), []);
});

// ---- the frame from the first paint ------------------------------------------------------------
// Going between Relay's pages and the Studio's is a page load. The Studio remembers Relay's last
// answer in this browser and draws the frame from it before anything is asked (pro-shell.js:
// recall, remember, forget; first-paint.js; app.js start()).
const FIRST_PAINT = fileURLToPath(new URL('../src/ui/first-paint.js', import.meta.url));
const RELAY_FRAME = fileURLToPath(new URL('../../relay/web/src/state/frame.ts', import.meta.url));
const STUDIO = '/studio/';
function memoryStorage(initial = {}) {
  const items = new Map(Object.entries(initial));
  return { items, getItem: (k) => (items.has(k) ? items.get(k) : null), setItem: (k, v) => { items.set(k, String(v)); }, removeItem: (k) => { items.delete(k); } };
}
const blockedStorage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } };

test('the frame this browser remembers: Relay\'s answer as checked, whose it is and which product; only under a path, and nothing secret', () => {
  const shell = readShell(SHELL);
  const storage = memoryStorage();
  const at = { storage, pathname: STUDIO };
  assert.equal(recall(at), undefined, 'a first visit');
  remember(shell, { id: 'usr_1', role: 'owner', csrf: 'a-csrf-token', token: 'a-session-token' }, at);
  assert.deepEqual([...storage.items.keys()].sort(), [BRAND_KEY, FRAME_KEY].sort());
  assert.equal(storage.getItem(BRAND_KEY), 'Relay Pro');
  const stored = JSON.parse(storage.getItem(FRAME_KEY));
  assert.deepEqual(Object.keys(stored).sort(), ['id', 'role', 'shell', 'v']);
  assert.doesNotMatch(storage.getItem(FRAME_KEY), /a-csrf-token|a-session-token/, 'of the session, only whose it is');
  const back = recall(at);
  assert.deepEqual(back, { brand: 'Relay Pro', who: { id: 'usr_1', role: 'owner' }, shell });
  // What Relay then answers with is the same frame: nothing is drawn again (app.js).
  assert.equal(sameShell(back.shell, readShell(SHELL)), true);
  assert.equal(sameShell(back.shell, readShell({ ...SHELL, nav: NAV.slice(0, -1) })), false);
  assert.equal(sameShell(back.shell, readShell(OPERATOR_SHELL)), false);
  assert.equal(sameShell(undefined, shell), false);
  assert.equal(sameShell(undefined, undefined), false);
  // What Relay's answer has beyond the frame is not kept: readShell() leaves it out.
  remember(readShell({ ...SHELL, token: 'tok-in-the-answer', user: { ...SHELL.user, more: 'more-about-the-user' } }), { id: 'usr_1', role: 'owner' }, at);
  assert.doesNotMatch(storage.getItem(FRAME_KEY), /tok-in-the-answer|more-about-the-user/);

  // The Studio's own port ("/"): nothing read, nothing written.
  assert.equal(recall({ storage, pathname: '/' }), undefined);
  const own = memoryStorage();
  remember(shell, { id: 'usr_1', role: 'owner' }, { storage: own, pathname: '/' });
  assert.equal(own.items.size, 0);
  // Any path under one is Relay Pro's place for it.
  assert.equal(recall({ storage, pathname: '/studio/index.html' })?.brand, 'Relay Pro');

  // A sign-out forgets whose frame it was; which product this is stays, so the next person's page
  // still has the frame's place from its first paint.
  forget({ storage });
  assert.deepEqual([...storage.items.keys()], [BRAND_KEY]);
  assert.deepEqual(recall(at), { brand: 'Relay Pro' });
  forget({ product: true, storage });
  assert.equal(storage.items.size, 0);
  assert.equal(recall(at), undefined);

  // Relay Max is the other product; any other name is nobody's frame to draw.
  remember(readShell({ ...SHELL, brand: 'Relay Max' }), { id: 'usr_1', role: 'owner' }, at);
  assert.equal(recall(at).brand, 'Relay Max');
  assert.deepEqual(BRANDS, ['Relay Pro', 'Relay Max']);
  const other = memoryStorage();
  remember(readShell({ ...SHELL, brand: 'Some Other Thing' }), { id: 'usr_1', role: 'owner' }, { storage: other, pathname: STUDIO });
  assert.equal(other.getItem(BRAND_KEY), null);
  assert.equal(recall({ storage: other, pathname: STUDIO }), undefined);
  // The server changed over to the other product since: its name, and not that person's frame under it.
  storage.setItem(BRAND_KEY, 'Relay Pro');
  assert.deepEqual(recall(at), { brand: 'Relay Pro' });
  // Without whose it is, nothing is kept.
  const nobody = memoryStorage();
  remember(shell, undefined, { storage: nobody, pathname: STUDIO });
  remember(shell, { role: 'owner' }, { storage: nobody, pathname: STUDIO });
  remember(undefined, { id: 'usr_1', role: 'owner' }, { storage: nobody, pathname: STUDIO });
  assert.equal(nobody.items.size, 0);

  // Storage that can't be used (blocked, private): as on a first visit, and nothing throws.
  assert.equal(recall({ storage: blockedStorage, pathname: STUDIO }), undefined);
  assert.equal(recall({ storage: undefined, pathname: STUDIO }), undefined);
  assert.doesNotThrow(() => remember(shell, { id: 'usr_1', role: 'owner' }, { storage: blockedStorage, pathname: STUDIO }));
  assert.doesNotThrow(() => forget({ product: true, storage: blockedStorage }));
});

test('what is remembered is untrusted when read back: checked as Relay\'s answer is, or not used at all', () => {
  const shell = readShell(SHELL);
  const kept = (over = {}) => JSON.stringify({ v: 1, id: 'usr_1', role: 'owner', shell, ...over });
  assert.deepEqual(readKept(kept()), { id: 'usr_1', role: 'owner', shell });
  // Checking what was checked changes nothing: the frame drawn from memory is the frame Relay's
  // answer draws, so the answer finds nothing to redraw.
  for (const answer of [SHELL, OPERATOR_SHELL, maxShell(SHELL), maxShell(OPERATOR_SHELL)]) assert.deepEqual(readShell(readShell(answer)), readShell(answer));
  const junk = {
    'nothing': null, 'not text': { v: 1 }, 'not JSON': '{"v":1,', 'a list': '[]', 'a word': '"frame"', 'empty': '',
    'another version': kept({ v: 2 }), 'no version': kept({ v: undefined }),
    'nobody': kept({ id: undefined }), 'an id that is not one': kept({ id: 'usr 1<script>' }), 'an id too long': kept({ id: 'u'.repeat(81) }),
    'no role': kept({ role: undefined }), 'a role that is not one': kept({ role: 'Owner!' }),
    'no shell': kept({ shell: undefined }), 'a shell with no menu': kept({ shell: { ...shell, nav: [] } }), 'a shell with nobody': kept({ shell: { ...shell, user: {} } }),
    'far too long': kept({ pad: 'x'.repeat(20000) }),
  };
  for (const [what, raw] of Object.entries(junk)) {
    assert.equal(readKept(raw), undefined, what);
    assert.deepEqual(recall({ storage: memoryStorage({ [BRAND_KEY]: 'Relay Pro', ...(typeof raw === 'string' ? { [FRAME_KEY]: raw } : {}) }), pathname: STUDIO }), { brand: 'Relay Pro' }, what);
  }
  // Written by something else on this origin: an address that leaves it or runs a script is left
  // out, as from Relay's answer; the rest is still only text and paths.
  const planted = readKept(kept({
    shell: {
      ...SHELL,
      nav: [...NAV, { id: 'x', label: 'X', href: 'javascript:alert(1)' }, { id: 'y', label: 'Y', href: 'https://evil.example/' }, { id: 'z', label: 'Z', href: '//evil.example/' }],
      account: [{ id: 'a', label: 'A', href: 'data:text/html,<script>alert(1)</script>' }],
      logout: { ...LOGOUT, path: 'https://evil.example/logout', next: 'https://evil.example/' },
    },
  }));
  assert.deepEqual(planted?.shell.nav, shell.nav);
  assert.deepEqual(planted.shell.account, []);
  assert.doesNotMatch(JSON.stringify(planted), /evil\.example|javascript:|data:/);
  // The product's name is one of the two, or nothing is drawn: never a name someone wrote there.
  assert.equal(recall({ storage: memoryStorage({ [BRAND_KEY]: '<img src=x onerror=alert(1)>', [FRAME_KEY]: kept() }), pathname: STUDIO }), undefined);
});

test('the three places that name what this browser remembers agree: pro-shell.js, first-paint.js, Relay\'s web UI', { skip: existsSync(RELAY_FRAME) ? false : 'Relay\'s web UI is not beside overlay/ (not Relay Pro\'s checkout)' }, () => {
  const firstPaint = readFileSync(FIRST_PAINT, 'utf8');
  const relay = readFileSync(RELAY_FRAME, 'utf8');
  assert.ok(firstPaint.includes(`localStorage.getItem('${BRAND_KEY}')`), 'first-paint.js reads the product under the same key');
  for (const brand of BRANDS) assert.ok(firstPaint.includes(`'${brand}'`), `first-paint.js knows ${brand}`);
  assert.match(relay, new RegExp(`BRAND_STORAGE_KEY = '${BRAND_KEY.replace('.', '\\.')}'`));
  assert.match(relay, new RegExp(`STUDIO_FRAME_STORAGE_KEY = '${FRAME_KEY.replaceAll('.', '\\.')}'`));

  // The header's faces, asked for with the page (first-paint.js here, <link rel="preload"> in
  // Relay's page): the files the header's own stylesheet names, the same on both sides.
  const css = readFileSync(fileURLToPath(new URL('../src/ui/styles.css', import.meta.url)), 'utf8');
  const header = css.slice(css.indexOf('RELAY PRO HEADER: BEGIN'));
  const faces = [...header.matchAll(/@font-face \{[^}]*url\('(\/fonts\/[\w-]+\.woff2)'\)/g)].map((m) => m[1]).sort();
  assert.equal(faces.length, 3);
  assert.deepEqual([...firstPaint.matchAll(/'(\/fonts\/[\w-]+\.woff2)'/g)].map((m) => m[1]).sort(), faces);
  const page = readFileSync(fileURLToPath(new URL('../../relay/web/index.html', import.meta.url)), 'utf8');
  assert.deepEqual([...page.matchAll(/<link rel="preload" href="(\/fonts\/[\w-]+\.woff2)" as="font" type="font\/woff2" crossorigin \/>/g)].map((m) => m[1]).sort(), faces);
  for (const text of [firstPaint, page]) assert.ok(text.includes('/favicon.svg'), 'and its mark');
});

// Every frame the page draws, from the first: what a person sees as it loads. Put in the page
// before its own scripts; a row is kept when it differs from the one before. header: 'pro' (the
// header with someone's menu), 'bare' (the frame alone), 'held' (its place only), null (none);
// el: which header element it is (1 for the first one seen); top: where the page's content starts.
const WATCH = `(() => {
  const rows = [];
  window.__frames = rows;
  let last = '';
  let seen = 0;
  const tick = () => {
    if (document.body) {
      const root = document.documentElement;
      const head = document.querySelector('header.pro-topbar');
      const view = document.querySelector('[data-view]');
      const ring = document.querySelector('[data-view] > .loading .loading-ring');
      const box = ring && getComputedStyle(ring).display !== 'none' ? ring.getBoundingClientRect() : null;
      const own = document.querySelector('[data-shell]');
      if (head && !head.__n) head.__n = ++seen;
      const row = {
        title: document.title,
        header: head ? (head.hasAttribute('data-pro-shell') ? 'pro' : head.dataset.proFrame || '?') : (root.dataset.frame === 'held' ? 'held' : null),
        el: head ? head.__n : null,
        shown: head ? !head.hidden && getComputedStyle(head).display !== 'none' : false,
        height: head ? Math.round(head.getBoundingClientRect().height) : (root.dataset.frame === 'held' ? Math.round(parseFloat(getComputedStyle(document.body, '::before').height)) : 0),
        links: head ? [...head.querySelectorAll('.pro-nav-link')].map((a) => a.textContent) : [],
        user: head?.querySelector('.pro-user-name')?.textContent ?? null,
        own: own ? !own.hidden : false,
        top: view ? Math.round(view.getBoundingClientRect().top) : null,
        page: getComputedStyle(document.body).backgroundColor,
        ring: box ? [box.left + box.width / 2, box.top + box.height / 2, ring.offsetWidth] : null, // it turns: its centre stays
        wide: root.clientWidth,
        scroll: document.documentElement.scrollHeight > innerHeight,
      };
      const text = JSON.stringify(row);
      if (text !== last && rows.length < 400) rows.push(row);
      last = text;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})()`;
const watch = (page) => page.send('Page.addScriptToEvaluateOnNewDocument', { source: WATCH });
// Read after the next frame: what a test has just waited for may be in the document and in no frame yet.
const frames = (page) => page.eval('new Promise((done) => requestAnimationFrame(() => done(window.__frames)))');
const remembered = (page) => page.eval(`[localStorage.getItem(${JSON.stringify(BRAND_KEY)}), localStorage.getItem(${JSON.stringify(FRAME_KEY)})]`);
const LABELS = NAV.map((item) => item.label);
const tops = (rows) => [...new Set(rows.map((r) => r.top))];
// app.js is asked for with blocking="render": the browser draws nothing until it has it. It runs it
// a task after that, so once in a while a frame comes in between: the frame's place held (the bar,
// its height, Relay's colours: first-paint.js) and nothing in it yet. Those frames, checked (the
// place is the header's, the page under it where it stays), and the frames after them.
function afterHeld(rows, height = 96) {
  const n = Math.max(rows.findIndex((r) => r.header !== 'held'), 0);
  for (const r of rows.slice(0, n)) assert.deepEqual([r.height, r.top, r.own, /^Relay (Pro|Max)$/.test(r.title)], [height, height, false, true], 'the frame\'s place, held');
  return rows.slice(n);
}

test('back in the Studio from a page of Relay\'s, the header is there from the first frame: drawn from what this browser remembers, the same element when Relay answers, nothing moving, everything asked for at once', opts, async (t) => {
  const relay = await relayPro(t);
  const browser = await launchBrowser(t);
  const page = await browser.open('about:blank', { width: 1280, height: 900 });
  await scheme(page, 'light');
  await watch(page);

  // The first time in this browser: nothing is remembered, so the frame comes with Relay's answer,
  // and is remembered then: Relay's answer as checked, for this session's person.
  await page.goto(`${relay.url}/studio/`);
  await drawn(page);
  const first = await frames(page);
  assert.equal(first[0].header, null, 'nothing to draw it from yet');
  assert.equal(first[0].title, 'Loading…');
  assert.equal(first.at(-1).header, 'pro');
  const session = await page.eval('fetch("/studio/api/v1/auth/session").then((r) => r.json())');
  const [brand, raw] = await remembered(page);
  assert.equal(brand, 'Relay Pro');
  assert.deepEqual(readKept(raw), { id: session.user.id, role: session.role, shell: readShell(SHELL) });
  assert.ok(!raw.includes(session.csrf) && !raw.includes(CSRF), 'no token of the session');

  // A theme of the person's own, chosen on the Studio's port: not applied under Relay Pro's
  // header, and not for a moment while the page loads either.
  assert.equal(await page.eval(`fetch('/studio/api/v1/auth/preferences', { method: 'PUT', headers: { 'content-type': 'application/json', 'x-skp-csrf': ${JSON.stringify(session.csrf)} }, body: JSON.stringify({ theme: 'dark' }) }).then((r) => r.status)`), 200);

  // Back from a page of Relay's (a page load), every answer far away: the header is in the first
  // frame, with the menu, the page's item marked and its name in the tab; the page's content
  // starts where it will stay; the spinner is in the middle of the room under it.
  const SLOW = 700;
  relay.slow = (at) => (['/studio/api/v1/auth/session', '/api/pro/shell', '/api/pro/status', '/studio/api/v1/system/settings', '/studio/ui/pages/shows.js'].includes(at) ? SLOW : 0);
  // (Up to three times for the very first frame: see afterHeld.)
  let from;
  let all;
  for (let n = 1; n <= 3 && all?.[0].header !== 'pro'; n += 1) {
    from = relay.requests.length;
    await page.goto(`${relay.url}/studio/?back=${n}#/shows`);
    all = await frames(page);
    assert.ok(afterHeld(all).length, 'app.js has drawn the header by the time the page has loaded');
  }
  assert.equal(all[0].header, 'pro', 'the very first frame the browser draws has the header in it');
  const served = await (await fetch(`${relay.url}/studio/`)).text();
  assert.match(served, /<script src="ui\/first-paint\.js"><\/script>\s*<link rel="stylesheet"/, 'the frame\'s place is held before anything is drawn');
  assert.match(served, /<script type="module" src="ui\/app\.js" blocking="render"><\/script>/);
  for (const file of ['api', 'dom', 'names', 'pro-shell']) assert.ok(served.includes(`<link rel="modulepreload" href="ui/${file}.js">`), `${file}.js is asked for with the page`);
  const early = afterHeld(all);
  assert.deepEqual([early[0].header, early[0].shown, early[0].el, early[0].own], ['pro', true, 1, false], 'the first frame');
  assert.deepEqual(early[0].links, LABELS);
  assert.equal(early[0].user, 'juan');
  assert.equal(early[0].title, 'Shows · Relay Pro');
  assert.equal(early[0].page, 'rgb(242, 251, 255)', 'Paper, as the system is');
  // The spinner, where Relay's own pages have theirs (relay/web/src/styles.css, .main > .full-center):
  // the middle of the room between the header and the bottom line. 96: the header; 20 and 40: the
  // page's own padding; 55: the bottom line.
  const [ringX, ringY, ringSize] = early[0].ring;
  assert.equal(ringSize, 32);
  assert.ok(Math.abs(ringX - early[0].wide / 2) <= 1 && Math.abs(ringY - (96 + 20 + (900 - 96 - 60 - 55) / 2)) <= 1, `the spinner is at ${ringX}, ${ringY}`);
  assert.equal(early[0].scroll, false, 'the page is no taller than the window while it loads');
  assert.equal(await page.eval('document.querySelector("[data-view] > .loading").textContent'), 'Loading…', 'in words for a screen reader');
  assert.equal(await page.eval('document.querySelector(".pro-nav-link[aria-current=page]").textContent'), 'Shows');
  await drawn(page, '/shows');
  await page.waitFor('document.querySelector("[data-pro-status]") && !/Connecting/.test(document.querySelector("[data-pro-status]").textContent)', 10000);
  const back = afterHeld(await frames(page));
  assert.deepEqual(back.filter((r) => r.header !== 'pro' || !r.shown || r.el !== 1 || r.own), [], 'one header, the same element from the first frame to the last: Relay\'s answer found nothing to redraw');
  assert.deepEqual(back.filter((r) => r.links.join() !== LABELS.join() || r.user !== 'juan'), []);
  assert.deepEqual(tops(back), [early[0].top], 'the content never moves');
  assert.deepEqual([...new Set(back.map((r) => r.page))], ['rgb(242, 251, 255)'], 'never another theme, the person\'s own neither');
  assert.deepEqual([...new Set(back.map((r) => r.title))], ['Shows · Relay Pro'], 'the tab never says "Loading…"');
  assert.deepEqual([...new Set(back.map((r) => r.height))], [early[0].height]);
  // Asked for at once, not one after the other: each was on its way before the first was answered.
  const sent = (at) => relay.requests.slice(from).find((r) => r.path === at)?.at;
  const start = sent('/studio/api/v1/auth/session');
  for (const at of ['/api/pro/shell', '/api/pro/status', '/studio/api/v1/system/settings', '/studio/ui/pages/shows.js']) {
    assert.ok(sent(at) - start < SLOW, `${at} asked for ${sent(at) - start} ms after the session, which took ${SLOW} ms to answer`);
  }
  assert.equal(relay.requests.slice(from).filter((r) => r.path === '/api/pro/shell').length, 1, 'Relay asked once');
  assert.deepEqual(page.problems, []);

  // Relay's menu changed since (an item gone): the remembered one is on screen until Relay
  // answers, then the answer's; still nothing moves, and the answer is what is remembered now.
  relay.slow = (at) => (at === '/api/pro/shell' ? SLOW : 0);
  relay.shell = { ...SHELL, nav: NAV.filter((item) => item.id !== 'reports') };
  await page.goto(`${relay.url}/studio/?changed#/shows`);
  await drawn(page, '/shows');
  await page.waitFor('document.querySelectorAll("[data-pro-shell] .pro-nav-link").length === 11', 10000);
  // The frames are written down once a frame: the one with the answer's menu in it may be a frame away still.
  await page.waitFor('window.__frames.at(-1).links.length === 11', 10000);
  const changed = afterHeld(await frames(page));
  assert.deepEqual(changed[0].links, LABELS, 'what was remembered, first');
  assert.deepEqual(changed.at(-1).links, LABELS.filter((l) => l !== 'Reports'));
  assert.deepEqual(changed.filter((r) => r.header !== 'pro' || !r.shown || r.own), [], 'a header in every frame');
  assert.deepEqual(tops(changed), [early[0].top]);
  assert.deepEqual(readKept((await remembered(page))[1])?.shell, readShell(relay.shell));
  assert.deepEqual(page.problems, []);

  // Night, when the system is: from the first frame too.
  await scheme(page, 'dark');
  // And the header's faces and mark are asked for with the page, before app.js is even here: there
  // when the header is first drawn, so its words don't change face a moment later.
  relay.slow = (at) => (['/studio/api/v1/auth/session', '/api/pro/shell'].includes(at) ? 300 : at === '/studio/ui/app.js' ? SLOW : 0);
  from = relay.requests.length;
  await page.goto(`${relay.url}/studio/?night#/shows`);
  await drawn(page, '/shows');
  for (const at of ['/fonts/ChakraPetch-Bold.woff2', '/fonts/SpaceMono-Regular.woff2', '/fonts/SpaceMono-Bold.woff2', '/favicon.svg']) {
    assert.ok(sent(at) - sent('/studio/ui/app.js') < SLOW, `${at} asked for ${sent(at) - sent('/studio/ui/app.js')} ms after app.js, which took ${SLOW} ms to come`);
  }
  const night = await frames(page);
  assert.deepEqual([...new Set(night.map((r) => r.page))], ['rgb(4, 7, 12)'], 'the frame\'s place too, when only that is drawn');
  assert.deepEqual(tops(night), [96]);
});

test('Relay Max\'s header is one row from the first frame on: its place, the frame alone and the header are 48 px high, the menu stays where it is, and a server changed over to Relay Pro has two rows again', opts, async (t) => {
  const relay = await relayPro(t);
  relay.shell = maxShell(SHELL);
  relay.status = { ...STATUS, video: { label: 'Running', tone: 'success', pulse: false, quiet: true, href: '/settings?tab=health' } };
  const browser = await launchBrowser(t);
  const page = await browser.open('about:blank', { width: 1440, height: 900 });
  await watch(page);
  const menuAt = () => page.eval('Math.round(document.querySelector(".pro-topbar-inner > .pro-nav .pro-nav-link").getBoundingClientRect().left)');
  const edition = () => page.eval('document.documentElement.dataset.edition ?? null');
  const connected = () => page.waitFor('document.querySelector("[data-pro-status]") && !/Connecting/.test(document.querySelector("[data-pro-status]").textContent)', 10000);
  await page.goto(`${relay.url}/studio/#/shows`);
  await drawn(page, '/shows');
  await connected();
  assert.equal(await edition(), 'max');
  assert.deepEqual(await page.eval('[...document.querySelector(".pro-topbar-inner").children].map((el) => el.className.split(" ").at(el.className.includes("pill") ? -1 : 0).replace("pro-", "")).filter((c) => c !== "icon-btn")'), ['brand', 'nav', 'profile-switcher', 'spacer', 'is-quiet', 'live-pill', 'user-menu'], 'in the order of the document, which is the Tab key\'s');
  const at = await menuAt();

  // Remembered, and every answer far away: the same from the first frame, and the profile and the
  // chips that come later move neither the menu nor the page.
  relay.slow = (path) => (['/studio/api/v1/auth/session', '/api/pro/shell', '/api/pro/status'].includes(path) ? 500 : 0);
  await page.goto(`${relay.url}/studio/?again#/shows`);
  await page.waitFor('document.querySelector(".pro-topbar-inner > .pro-nav .pro-nav-link")', 10000);
  assert.equal(await menuAt(), at);
  await drawn(page, '/shows');
  await connected();
  assert.equal(await menuAt(), at);
  const rows = afterHeld(await frames(page), 48);
  assert.deepEqual([[...new Set(rows.map((r) => r.height))], tops(rows)], [[48], [48]]);

  // Only the product remembered (somebody signed out here): the frame alone has the same one row.
  await page.eval(`localStorage.removeItem(${JSON.stringify(FRAME_KEY)})`);
  await page.goto(`${relay.url}/studio/?bare#/shows`);
  await page.waitFor('document.querySelector("[data-pro-frame=bare]")', 10000);
  assert.deepEqual(await page.eval('[document.querySelector("[data-pro-frame=bare] .pro-topbar-inner > .pro-nav") !== null, document.documentElement.dataset.edition]'), [true, 'max']);
  await drawn(page, '/shows');
  await connected();
  const bare = afterHeld(await frames(page), 48);
  assert.ok(bare.some((r) => r.header === 'bare') && bare.at(-1).header === 'pro', 'the frame alone, then the header');
  assert.deepEqual([[...new Set(bare.map((r) => r.height))], tops(bare)], [[48], [48]]);

  // The server is Relay Pro now (changed over): its answer has the two rows, and nothing of the one is left.
  relay.slow = undefined;
  relay.shell = SHELL;
  relay.status = STATUS;
  await page.goto(`${relay.url}/studio/?pro#/shows`);
  await page.waitFor('document.querySelector("[data-pro-shell] .pro-brand")?.textContent === "Relay Pro"', 10000);
  await drawn(page, '/shows');
  assert.deepEqual([await edition(), await page.eval('[document.querySelector(".pro-topbar").getBoundingClientRect().height, document.querySelector(".pro-topbar-inner > .pro-nav") === null]')], [null, [96, true]]);
  assert.deepEqual(page.problems, []);
});

test('a remembered menu is never someone else\'s to use: at the session\'s answer it goes, the frame alone stays until Relay says what theirs is; signing out forgets it', opts, async (t) => {
  const relay = await relayPro(t);
  const browser = await launchBrowser(t);
  const page = await browser.open('about:blank', { width: 1280, height: 900 });
  await watch(page);
  await page.goto(`${relay.url}/studio/`);
  await drawn(page);
  assert.equal(readKept((await remembered(page))[1])?.shell.user.role, 'admin', 'the owner\'s frame, remembered');

  // Someone else signs in to Relay in this browser, an operator: no Destinations, Accounts or
  // Settings for them. Relay's answer is far away; the session's comes first.
  const operator = { uid: '6f1c3a2e-0000-4000-8000-000000000002', name: 'alex', role: 'operator', owner: false };
  relay.who = operator;
  relay.shell = OPERATOR_SHELL;
  relay.slow = (at) => (at === '/api/pro/shell' ? 2500 : at === '/studio/api/v1/auth/session' ? 300 : 0);
  await page.goto(`${relay.url}/studio/?other`);
  await page.waitFor('document.querySelector("header.pro-topbar[data-pro-frame=bare]")', 10000);
  // The session has answered and Relay hasn't: the frame alone, nothing in it to press.
  assert.equal(relay.asked('/api/pro/shell').length, 2);
  const alone = await page.eval(`(() => {
    const head = document.querySelector('header.pro-topbar');
    return {
      brand: head.querySelector('.pro-brand').textContent, links: document.querySelectorAll('.pro-nav-link').length, busy: head.querySelector('.pro-nav').getAttribute('aria-busy'),
      account: Boolean(document.querySelector('.pro-user-button, .pro-user-menu, .pro-profile-button')), toggle: head.querySelector('.pro-nav-toggle').disabled,
      height: Math.round(head.getBoundingClientRect().height), footer: Boolean(document.querySelector('.pro-app-footer')),
    };
  })()`);
  assert.deepEqual(alone, { brand: 'Relay Pro', links: 0, busy: 'true', account: false, toggle: true, height: 96, footer: false });
  assert.deepEqual(await remembered(page), ['Relay Pro', null], 'the owner\'s frame is no longer remembered');
  await drawn(page);
  await page.waitFor('document.querySelector("header[data-pro-shell] .pro-user-button")', 10000);
  await page.waitFor('window.__frames.at(-1).user === "alex"', 10000); // written down once a frame
  const other = afterHeld(await frames(page));
  const operatorLabels = OPERATOR_SHELL.nav.map((item) => item.label);
  // In order: what was remembered (until the session answered), the frame alone, their own menu.
  const phases = other.map((r) => (r.header === 'bare' ? 'alone' : r.links.join() === LABELS.join() ? 'remembered' : r.links.join() === operatorLabels.join() ? 'theirs' : `? ${r.links.join()}`));
  assert.deepEqual(phases.filter((p, i) => p !== phases[i - 1]), ['remembered', 'alone', 'theirs']);
  assert.deepEqual(other.filter((r) => r.header === 'bare' && (r.links.length || r.user)), []);
  assert.deepEqual(other.filter((r) => !r.shown || r.own), [], 'a frame in every frame');
  assert.deepEqual(tops(other).length, 1, 'and nothing moves as one takes the other\'s place');
  assert.deepEqual([...new Set(other.map((r) => r.height))], [96]);
  assert.equal(other.at(-1).user, 'alex');
  const mine = readKept((await remembered(page))[1]);
  assert.deepEqual([mine?.shell.user.username, mine?.role], ['alex', (await page.eval('fetch("/studio/api/v1/auth/session").then((r) => r.json())')).role], 'theirs is remembered now');
  assert.deepEqual(page.problems, []);

  // Log out: the frame is forgotten with the session; which product this is stays.
  relay.slow = undefined;
  await page.eval('document.querySelector(".pro-user-button").click()');
  await click(page, '.pro-user-menu .pro-menu [role=menuitem]', 'Log out');
  await page.waitFor('location.pathname === "/login" && document.title === "Relay sign-in"', 15000);
  assert.deepEqual(await remembered(page), ['Relay Pro', null]);

  // The next person to sign in (the owner again): the frame alone from the first frame, the
  // product's name in the tab, then their menu; nothing moves.
  relay.signedIn = true;
  relay.who = OWNER;
  relay.shell = SHELL;
  relay.slow = (at) => (at === '/api/pro/shell' ? 500 : 0);
  await page.goto(`${relay.url}/studio/?next`);
  await drawn(page);
  // The frame alone counts as drawn: Relay's answer, and the frame it is written down in, come after.
  await page.waitFor('window.__frames.at(-1).user === "juan"', 10000);
  const next = afterHeld(await frames(page));
  assert.deepEqual([next[0].header, next[0].shown, next[0].links.length, next[0].user, next[0].title, next[0].height], ['bare', true, 0, null, 'Live · Relay Pro', 96]);
  assert.deepEqual([next.at(-1).header, next.at(-1).links.length, next.at(-1).user], ['pro', LABELS.length, 'juan']);
  assert.deepEqual(next.filter((r) => !r.shown || r.own || r.header === 'held' || r.header === null), []);
  assert.equal(tops(next).length, 1);

  // A session that ends while the page is open (signed out in another tab): forgotten when the
  // page finds out, before it leaves for Relay's sign-in.
  relay.slow = undefined;
  assert.equal(readKept((await remembered(page))[1])?.shell.user.username, 'juan');
  relay.signedIn = false;
  await page.eval('location.hash = "#/shows"');
  await page.waitFor('location.pathname === "/login" && document.title === "Relay sign-in"', 15000);
  assert.deepEqual(await remembered(page), ['Relay Pro', null]);
});

test('what is remembered is only a head start: without Relay\'s answer the admin UI\'s own header, and nothing drawn from memory the next time; markup planted there is text', opts, async (t) => {
  const relay = await relayPro(t);
  const browser = await launchBrowser(t);
  const page = await browser.open('about:blank', { width: 1280, height: 900 });
  await watch(page);
  await page.goto(`${relay.url}/studio/`);
  await drawn(page);
  const session = await page.eval('fetch("/studio/api/v1/auth/session").then((r) => r.json())');

  // Something on this origin wrote a frame of its own there: under this person's id, with markup
  // in every word and addresses that leave or run a script. Relay's answer is far away, so the
  // page is drawn from it for a while: text, and nothing that goes anywhere but this origin.
  const evil = '<img src=x onerror="window.__pwned=1">';
  const plantedShell = {
    ...SHELL, user: { username: evil, role: 'admin' },
    nav: [...NAV.map((item) => (item.id === 'live' ? { ...item, label: evil } : item)), { id: 'x', label: 'X', href: 'javascript:window.__pwned=1' }, { id: 'y', label: 'Y', href: 'https://evil.example/' }],
  };
  await page.eval(`localStorage.setItem(${JSON.stringify(FRAME_KEY)}, ${JSON.stringify(JSON.stringify({ v: 1, id: session.user.id, role: session.role, shell: plantedShell }))})`);
  relay.slow = (at) => (at === '/api/pro/shell' ? 1200 : 0);
  await page.goto(`${relay.url}/studio/?planted`);
  await page.waitFor(`[...document.querySelectorAll(".pro-nav-link")].some((a) => a.textContent === ${JSON.stringify(evil)})`, 5000);
  const plantedPage = await page.eval(`({
    labels: [...document.querySelectorAll('.pro-nav-link')].map((a) => a.textContent),
    away: [...document.querySelectorAll('header.pro-topbar a')].filter((a) => new URL(a.href).origin !== location.origin || !/^https?:$/.test(new URL(a.href).protocol)).length,
    made: document.querySelectorAll('header.pro-topbar img[src="x"], header.pro-topbar script').length,
    pwned: window.__pwned ?? null,
  })`);
  assert.deepEqual(plantedPage, { labels: LABELS.map((l) => (l === 'Live' ? evil : l)), away: 0, made: 0, pwned: null });
  await drawn(page);
  await page.waitFor('[...document.querySelectorAll(".pro-nav-link")].some((a) => a.textContent === "Live")', 10000);
  assert.deepEqual((await headerOf(page)).labels, LABELS, 'Relay\'s answer in its place');
  assert.equal(await page.eval('window.__pwned ?? null'), null);
  assert.deepEqual(page.problems, [], 'and nothing the page\'s policy had to stop');

  // Relay has no shell to give on this page load (an older Relay, an error): the header drawn
  // from memory goes, the admin UI's own is the one, as with nothing remembered; and nothing is
  // remembered any more, so the next page load starts as its own.
  // (Its "no" takes a moment, so the browser has drawn a frame from memory by then.)
  relay.slow = (at) => (at === '/api/pro/shell' ? 400 : 0);
  relay.shell = undefined;
  await page.goto(`${relay.url}/studio/?gone`);
  await page.waitFor('!document.querySelector("[data-pro-shell]") && !document.querySelector("[data-shell]").hidden', 20000);
  await drawn(page);
  relay.slow = undefined;
  const gone = afterHeld(await frames(page));
  assert.equal(gone[0].header, 'pro', 'a head start that turned out wrong');
  assert.deepEqual([gone.at(-1).header, gone.at(-1).own, gone.at(-1).title], [null, true, 'Live · CTD Overlay']);
  assert.deepEqual(await remembered(page), [null, null]);
  assert.deepEqual(await page.eval('[document.documentElement.dataset.header ?? null, document.documentElement.dataset.frame ?? null]'), [null, null]);
  const asked = relay.asked('/api/pro/shell').length;
  await page.goto(`${relay.url}/studio/?own`);
  await drawn(page);
  const own = await frames(page);
  assert.deepEqual(own.filter((r) => r.header !== null), [], 'no frame of Relay Pro\'s in any frame');
  assert.ok(['Loading…', 'Live · CTD Overlay'].includes(own[0].title), own[0].title); // a fast answer: named by the first frame
  assert.equal(relay.asked('/api/pro/shell').length, asked + 1, 'asked as on any first visit');

  // The Studio's own port is another origin and another page: what is written there under the
  // same names is never read. Its own words while it loads, no ring.
  const direct = await browser.open('about:blank', { width: 1280, height: 900 });
  await watch(direct);
  await direct.goto(`${relay.platform.url}/`);
  await direct.eval(`(() => {
    localStorage.setItem(${JSON.stringify(BRAND_KEY)}, 'Relay Pro');
    localStorage.setItem(${JSON.stringify(FRAME_KEY)}, ${JSON.stringify(JSON.stringify({ v: 1, id: session.user.id, role: session.role, shell: readShell(SHELL) }))});
  })()`);
  const before = direct.problems.length;
  await direct.goto(`${relay.platform.url}/?again`);
  await direct.waitFor('location.hash.startsWith("#/login") && document.querySelector("input[name=username]")', 15000);
  const port = await frames(direct);
  assert.deepEqual(port.filter((r) => r.header !== null || r.ring || /Relay/.test(r.title)), [], 'nothing of Relay Pro\'s in any frame');
  assert.ok(['Loading…', 'Sign in · CTD Overlay'].includes(port[0].title), port[0].title);
  assert.equal(await direct.eval('document.title'), 'Sign in · CTD Overlay');
  assert.deepEqual(await direct.eval(`(() => {
    const p = document.createElement('p');
    p.className = 'loading loading-page';
    const ring = document.createElement('span');
    ring.className = 'loading-ring';
    const words = document.createElement('span');
    words.className = 'loading-words';
    words.textContent = 'Loading…';
    p.append(ring, words);
    document.querySelector('[data-view]').append(p);
    const out = [getComputedStyle(ring).display, getComputedStyle(p).display, Math.round(words.getBoundingClientRect().width) > 20];
    p.remove();
    return out;
  })()`), ['none', 'block', true], 'a page loading there says so in words, as it did');
  assert.deepEqual(direct.problems.slice(before).filter((p) => /pro\/shell|pro\/status|fonts\//.test(p)), [], 'and nothing of Relay\'s is asked for');
  assert.deepEqual(await direct.eval(`[localStorage.getItem(${JSON.stringify(BRAND_KEY)}), JSON.parse(localStorage.getItem(${JSON.stringify(FRAME_KEY)})).id]`), ['Relay Pro', session.user.id], 'nor touched');
});

test('outside managed mode a frame planted in this browser\'s storage is dropped, and after it nothing is asked of Relay', opts, async (t) => {
  const relay = await relayPro(t, { managed: false });
  const { platform } = relay;
  await platform.auth.createOwner({ code: platform.auth.setupCode, username: 'juan', password: PASSWORD }, { ip: '127.0.0.1' });
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}/studio/`, { width: 1280, height: 900 });
  await page.waitFor('location.hash.startsWith("#/login") && document.querySelector("input[name=username]")', 15000);
  assert.equal(await page.eval(`fetch('/studio/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'juan', password: ${JSON.stringify(PASSWORD)} }) }).then((r) => r.status)`), 200);
  const session = await page.eval('fetch("/studio/api/v1/auth/session").then((r) => r.json())');
  assert.notEqual(session.managed, true);
  assert.equal(relay.asked('/api/pro/shell').length, 0);
  await page.eval(`(() => {
    localStorage.setItem(${JSON.stringify(BRAND_KEY)}, 'Relay Pro');
    localStorage.setItem(${JSON.stringify(FRAME_KEY)}, ${JSON.stringify(JSON.stringify({ v: 1, id: 'usr_someone', role: 'owner', shell: readShell(SHELL) }))});
  })()`);
  await page.goto(`${relay.url}/studio/?planted#/live`);
  await drawn(page);
  const header = await headerOf(page);
  assert.deepEqual([header.pro, header.own, header.flagged, header.title], [false, true, false, 'Live · CTD Overlay']);
  assert.equal(await page.eval('document.querySelector("header.pro-topbar")'), null);
  assert.deepEqual(await remembered(page), [null, null], 'dropped: this is not Relay Pro');
  const asked = relay.requests.filter((r) => !r.path.startsWith('/studio/') && r.path !== '/favicon.ico').length;
  const before = page.problems.length;
  await watch(page);
  await page.goto(`${relay.url}/studio/?after#/live`);
  await drawn(page);
  assert.deepEqual((await frames(page)).filter((r) => r.header !== null || /Relay/.test(r.title)), []);
  assert.equal(relay.requests.filter((r) => !r.path.startsWith('/studio/') && r.path !== '/favicon.ico').length, asked, 'nothing outside /studio/ any more');
  assert.deepEqual(page.problems.slice(before), []);
});
