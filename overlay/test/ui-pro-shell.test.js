// Relay Pro's header in the Studio (src/ui/pro-shell.js, app.js): through Relay Pro (managed mode)
// the admin UI draws Relay's header from GET /api/pro/shell, its name, its menu in order, the item
// of the page shown (Settings for the Studio's own Settings and Connections), Relay's account menu
// with a Log out that signs out of Relay; the answer is untrusted (only same-origin paths, labels
// as text); with no shell to be had it keeps its own header; outside managed mode nothing is asked
// and nothing changes. In a real browser, behind a stand-in for Relay at /studio/.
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
import { overlayName, relayName, setRelayPro } from '../src/ui/names.js';
import { currentItem, readShell, routeOf, safePath, signInAddress } from '../src/ui/pro-shell.js';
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

// The menu as Relay serves it to an admin with the Studio on (relay/shared/shell.ts).
const NAV = [
  ['dashboard', 'Dashboard', '/'],
  ['live', 'Live', '/studio/#/live'],
  ['shows', 'Shows', '/studio/#/shows'],
  ['overlays', 'Overlays', '/studio/#/overlays'],
  ['templates', 'Templates', '/studio/#/templates'],
  ['media', 'Media', '/studio/#/media'],
  ['chat', 'Chat', '/chat'],
  ['reports', 'Reports', '/reports'],
  ['destinations', 'Destinations', '/destinations'],
  ['accounts', 'Accounts', '/accounts'],
  ['assets', 'Assets', '/assets'],
  ['settings', 'Settings', '/settings'],
  ['profile', 'Profile', '/profile'],
].map(([id, label, href]) => ({ id, label, href }));
const LOGOUT = { method: 'POST', path: '/api/auth/logout', csrf: { header: 'x-csrf-token', from: '/api/auth/me', field: 'csrfToken' }, next: '/login' };
const SHELL = { brand: 'Relay Pro', user: { username: 'juan', role: 'admin' }, nav: NAV, logout: LOGOUT, studio: { enabled: true } };

// Relay's fonts and stylesheet, when this is Relay Pro's checkout (overlay/ beside relay/).
const FONTS = fileURLToPath(new URL('../../relay/web/public/fonts/', import.meta.url));
const RELAY_CSS = fileURLToPath(new URL('../../relay/web/src/styles.css', import.meta.url));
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
// at /, /login, /chat… relay.requests is every request it got.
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

  const relay = { platform, shell: SHELL, signedIn: true, logoutStatus: 200, refuse: undefined, requests: [] };
  const json = (res, status, body, headers = {}) => res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }).end(JSON.stringify(body));
  const page = (res, title) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><link rel="icon" href="/favicon.svg"></head><body><h1>${title}</h1></body></html>`);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://relay.invalid');
    const at = url.pathname;
    relay.requests.push({ method: req.method, path: at, headers: req.headers });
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
        headers[IDENTITY_HEADER] = sign(secret, { v: 1, sid: 'sid-00000001-abcdefghij', ...OWNER, iat, exp: iat + 30_000, jti: randomBytes(16).toString('base64url'), m: req.method, p: asked });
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
    } else if (['/', '/login', '/chat', '/profile', '/settings'].includes(at)) {
      page(res, at === '/login' ? 'Relay sign-in' : `Relay ${at}`);
    } else if (at === '/favicon.svg') {
      res.writeHead(200, { 'content-type': 'image/svg+xml' }).end(MARK);
    } else if (/^\/fonts\/[\w-]+\.woff2$/.test(at)) {
      const font = path.join(FONTS, path.basename(at));
      res.writeHead(200, { 'content-type': 'font/woff2' }).end(existsSync(font) ? readFileSync(font) : '');
    } else {
      res.writeHead(404).end();
    }
  });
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

test('safePath: only a path of this origin', () => {
  for (const ok of ['/', '/chat', '/studio/#/live', '/settings?tab=api#x', '/a%2F%2Fb']) assert.equal(safePath(ok), ok, ok);
  for (const bad of ['', 'chat', '//evil.example', '//evil.example/x', 'https://evil.example/', 'http:/x', 'javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'data:text/html,x', '/\\evil.example', '/x\\y', '\\\\evil.example', '/a\nb', '/\t/evil.example', '/a\u0000', '/a\u007f', `/${'a'.repeat(2048)}`, undefined, null, 5, {}, ['/chat']]) {
    assert.equal(safePath(bad), undefined, JSON.stringify(bad));
  }
});

test('readShell: Relay\'s answer checked; items with another origin\'s address, no id or no label are left out', () => {
  assert.deepEqual(readShell(SHELL), { brand: 'Relay Pro', user: { username: 'juan', role: 'admin' }, nav: NAV, logout: LOGOUT });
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
    logout: { method: 'POST', path: '/api/auth/logout', next: undefined },
  });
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
  assert.deepEqual(first.labels, ['Dashboard', 'Live', 'Shows', 'Overlays', 'Templates', 'Media', 'Chat', 'Reports', 'Destinations', 'Accounts', 'Assets', 'Settings', 'Profile']);
  // Relay's pages by their paths (a page load), this app's own by their routes (the router's links).
  assert.deepEqual(first.hrefs, ['/', '#/live', '#/shows', '#/overlays', '#/templates', '#/media', '/chat', '/reports', '/destinations', '/accounts', '/assets', '/settings', '/profile']);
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
  assert.deepEqual([box.tops, box.linkHeight, box.fits, box.sideways], [1, 30, true, false], 'thirteen items on one row at 1280 px');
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
  assert.equal(await page.eval('document.querySelector(".pro-menu").hidden'), true);
  await page.eval('document.querySelector(".pro-user-button").click()');
  const menu = await page.eval(`(() => {
    const m = document.querySelector('.pro-menu');
    const b = m.getBoundingClientRect();
    return { hidden: m.hidden, expanded: document.querySelector('.pro-user-button').getAttribute('aria-expanded'), header: m.querySelector('.pro-menu-header').innerText.split('\\n').map((s) => s.trim()).filter(Boolean), items: [...m.querySelectorAll('[role=menuitem]')].map((i) => [i.textContent, i.getAttribute('href')]), onScreen: b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight };
  })()`);
  assert.deepEqual(menu, { hidden: false, expanded: 'true', header: ['juan', 'Administrator'], items: [['Profile & security', '/profile'], ['Log out', null]], onScreen: true });
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  assert.deepEqual(await page.eval('[document.querySelector(".pro-menu").hidden, document.activeElement === document.querySelector(".pro-user-button")]'), [true, true]);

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
  assert.deepEqual([small.nav, small.navTop, small.expanded, small.label, small.stacked, small.sideways], ['block', 56, 'true', 'Close menu', 13, false]);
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

  assert.deepEqual(page.problems, [], 'no console error or CSP violation');
  const outside = relay.requests.map((r) => r.path).filter((p) => !p.startsWith('/studio/') && !/^\/(o|sdk|media|fonts)\//.test(p) && !['/api/pro/shell', '/favicon.svg', '/favicon.ico'].includes(p));
  assert.deepEqual(outside, [], 'of Relay, the UI asks only for the shell, the mark and the fonts');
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
  assert.deepEqual(page.problems.filter((p) => !(p.includes('401') && p.includes(`${relay.url}/o/`))), []);
});

test('an operator\'s menu is Relay\'s for them: the Studio\'s Settings pages mark nothing when Relay shows them no Settings', opts, async (t) => {
  const relay = await relayPro(t);
  relay.shell = { ...SHELL, user: { username: 'alex', role: 'operator' }, nav: NAV.filter((item) => !['destinations', 'accounts', 'settings'].includes(item.id)) };
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}/studio/`, { width: 1280, height: 900 });
  await drawn(page);
  const header = await headerOf(page);
  assert.deepEqual(header.labels, ['Dashboard', 'Live', 'Shows', 'Overlays', 'Templates', 'Media', 'Chat', 'Reports', 'Assets', 'Profile']);
  assert.deepEqual(header.current, ['Live']);
  await go(page, '/settings/account');
  assert.deepEqual((await headerOf(page)).current, []);
  await page.eval('document.querySelector(".pro-user-button").click()');
  assert.deepEqual(await page.eval('document.querySelector(".pro-menu-header").innerText.split("\\n").map((s) => s.trim()).filter(Boolean)'), ['alex', 'Operator']);
  // The Account tab leaves signing out to Relay Pro's header.
  assert.match(await page.eval('document.querySelector("[data-view]").innerText'), /signed in through Relay Pro[\s\S]*Log out is in the menu under your name/);
  assert.equal(await page.eval('[...document.querySelectorAll("[data-view] button")].some((b) => /sign out/i.test(b.textContent))'), false);
  assert.deepEqual(page.problems, []);
});

test('the menu is read again when the session is: a change made in Relay shows, and a read that fails keeps the header', opts, async (t) => {
  const relay = await relayPro(t);
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}/studio/`, { width: 1280, height: 900 });
  await drawn(page);
  await go(page, '/settings');
  assert.equal((await headerOf(page)).labels.length, 13);
  // Made an operator in Relay meanwhile; a look saved here reads the session, and the menu, again.
  relay.shell = { ...SHELL, user: { username: 'juan', role: 'operator' }, nav: NAV.filter((item) => !['destinations', 'accounts', 'settings'].includes(item.id)) };
  await click(page, '[data-view] button', 'Compact');
  await page.waitFor('document.querySelectorAll("header[data-pro-shell] .pro-nav-link").length === 10', 10000);
  assert.deepEqual((await headerOf(page)).current, [], 'no Settings item left to mark');
  // Relay not answering the next time: the header stays as it is.
  relay.shell = undefined;
  const asked = relay.asked('/api/pro/shell').length;
  await click(page, '[data-view] button', 'Comfortable');
  const until = Date.now() + 10000;
  while (relay.asked('/api/pro/shell').length === asked && Date.now() < until) await sleep(50);
  await sleep(300);
  const header = await headerOf(page);
  assert.deepEqual([header.pro, header.own, header.labels.length, header.title], [true, false, 10, 'Settings · Appearance · Relay Pro']);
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
      { id: 'profile', label: 'Profile', href: 'javascript:window.__pwned=1' },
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
      role: pro.querySelector('.pro-menu-header').innerText,
      items: [...pro.querySelectorAll('.pro-menu [role=menuitem]')].map((i) => i.textContent),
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
  assert.equal(await page.eval('[...document.querySelectorAll("[data-view] button")].some((b) => b.textContent === "Sign out")'), true);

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
    await click(page, '.pro-menu [role=menuitem]', 'Log out');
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
  const failed = page.problems.length; // the 500 itself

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
  assert.deepEqual(page.problems.slice(failed), []);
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

// Relay's own header, as its web UI draws it (relay/web/src/components/AppShell.tsx: the same
// elements and classes, an admin's menu with the Studio on, Live the page shown, the account menu
// open), on Relay's own stylesheet. Without what only Relay's pages have: the profile switcher and
// the live indicators.
function relayHeaderPage() {
  const icon = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4 7h16M4 12h16M4 17h16"/></svg>';
  const links = NAV.map((item) => `<a class="nav-link" href="${item.href}"${item.id === 'live' ? ' aria-current="page"' : ''}>${item.label}</a>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Relay Pro</title>
<link rel="stylesheet" href="/styles.css"><link rel="icon" href="/favicon.svg"></head><body><div class="app">
<header class="topbar"><div class="topbar-inner">
<button type="button" class="icon-btn nav-toggle" aria-label="Open menu" aria-expanded="false" aria-controls="main-nav">${icon}</button>
<a class="brand" href="/" aria-label="Relay Pro home"><img src="/favicon.svg" alt="" width="26" height="26"><span class="brand-text">Relay Pro</span></a>
<div class="spacer"></div>
<div class="user-menu"><button type="button" class="user-button" aria-haspopup="menu" aria-expanded="true" aria-label="Account menu for juan"><span class="avatar" aria-hidden="true">j</span><span class="user-name truncate">juan</span></button>
<div class="menu" role="menu"><div class="menu-header"><div class="truncate"><strong>juan</strong></div><div class="muted small">Administrator</div></div><a class="menu-item" role="menuitem" href="/profile">Profile &amp; security</a><button type="button" class="menu-item is-danger" role="menuitem">Log out</button></div></div>
</div>
<nav id="main-nav" class="nav" aria-label="Main"><div class="nav-inner">${links}<div class="nav-mobile-footer"><span class="muted small truncate">Signed in as <strong>juan</strong> (admin)</span><button type="button" class="btn btn-secondary btn-sm">Log out</button></div></div></nav>
</header><main class="main" id="main"><h1>Live</h1></main></div></body></html>`;
}

// Each part of the header: Relay's selector; the Studio's is the same with "pro-" before each class.
const PARTS = {
  header: '.topbar', bar: '.topbar-inner', toggle: '.nav-toggle', toggleIcon: '.nav-toggle svg', brand: '.brand', mark: '.brand img', brandText: '.brand-text', spacer: '.spacer',
  account: '.user-menu', accountButton: '.user-button', avatar: '.avatar', userName: '.user-name',
  menu: '.menu', menuHeader: '.menu-header', menuName: '.menu-header strong', menuRole: '.menu-header .muted', menuLink: 'a.menu-item', menuLogOut: 'button.menu-item',
  nav: '.nav', navRow: '.nav-inner', first: '.nav-link', current: '.nav-link[aria-current="page"]', last: '.nav-link:last-of-type',
  footer: '.nav-mobile-footer', footerWho: '.nav-mobile-footer span', footerLogOut: '.nav-mobile-footer button',
};
const LOOK = ['display', 'position', 'zIndex', 'boxSizing', 'marginTop', 'marginRight', 'marginBottom', 'marginLeft', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
  'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'borderTopStyle', 'borderBottomStyle', 'borderTopColor', 'borderBottomColor', 'borderLeftColor', 'borderTopLeftRadius', 'borderBottomRightRadius',
  'backgroundColor', 'backgroundImage', 'backdropFilter', 'boxShadow', 'color', 'opacity', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight', 'textTransform', 'textDecorationLine', 'textAlign', 'whiteSpace', 'textOverflow',
  'flexDirection', 'flexGrow', 'flexShrink', 'flexBasis', 'alignItems', 'justifyContent', 'columnGap', 'rowGap', 'overflowX', 'overflowY', 'maxWidth', 'maxHeight', 'minWidth', 'minHeight', 'cursor', 'stroke', 'fill'];
const lookOf = (page, parts) => page.eval(`(async () => {
  await document.fonts.ready;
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

test('the header has Relay\'s look: every part the same box and the same computed style as Relay\'s own stylesheet gives it, Night and Paper, wide to phone', { ...opts, skip: browserSkip || (existsSync(RELAY_CSS) ? false : 'Relay\'s stylesheet is not beside overlay/ (not Relay Pro\'s checkout)') }, async (t) => {
  // Relay's side: its stylesheet as it is in relay/, on the structure its web UI draws.
  const own = http.createServer((req, res) => {
    const at = new URL(req.url, 'http://relay.invalid').pathname;
    if (at === '/') res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(relayHeaderPage());
    else if (at === '/styles.css') res.writeHead(200, { 'content-type': 'text/css; charset=utf-8' }).end(readFileSync(RELAY_CSS));
    else if (at === '/favicon.svg') res.writeHead(200, { 'content-type': 'image/svg+xml' }).end(MARK);
    else if (/^\/fonts\/[\w-]+\.woff2$/.test(at) && existsSync(path.join(FONTS, path.basename(at)))) res.writeHead(200, { 'content-type': 'font/woff2' }).end(readFileSync(path.join(FONTS, path.basename(at))));
    else res.writeHead(404).end();
  });
  await new Promise((resolve) => own.listen(0, '127.0.0.1', resolve));
  defer(t, () => new Promise((resolve) => { own.close(resolve); own.closeAllConnections(); }));
  const relay = await relayPro(t);
  const browser = await launchBrowser(t);
  const theirs = await browser.open(`http://127.0.0.1:${own.address().port}/`, { width: 1440, height: 900 });
  const ours = await browser.open(`${relay.url}/studio/`, { width: 1440, height: 900 });
  await drawn(ours);
  await ours.eval('document.querySelector(".pro-user-button").click()'); // the account menu open, as on Relay's side
  const studioParts = Object.fromEntries(Object.entries(PARTS).map(([name, selector]) => [name, selector.replace(/\./g, '.pro-')]));
  for (const page of [theirs, ours]) await page.send('Emulation.setScrollbarsHidden', { hidden: true });

  for (const [width, height] of [[1440, 900], [1280, 800], [1180, 800], [1000, 800], [700, 800], [390, 844]]) {
    for (const page of [theirs, ours]) await page.resize(width, height);
    // Below the menu button's breakpoint: the menu open on both sides, as its button leaves it.
    const small = width <= 1100;
    await theirs.eval(`document.querySelector('.nav').classList.toggle('is-open', ${small})`);
    if (small !== await ours.eval('document.querySelector(".pro-nav").classList.contains("is-open")')) await ours.eval('document.querySelector(".pro-nav-toggle").click()');
    for (const value of ['dark', 'light']) {
      // A button's colours move to the other theme's over 80 ms, and only in the tab in front.
      const look = async (page, parts) => {
        await page.send('Page.bringToFront');
        await scheme(page, value);
        await sleep(250);
        return lookOf(page, parts);
      };
      const [want, got] = [await look(theirs, PARTS), await look(ours, studioParts)];
      // Relay's header is an item of its page's column, the Studio's a block of its body: the one
      // thing that differs is what "auto" computes to for its least size, which lays out the same.
      for (const part of [want.header, got.header]) { delete part.minWidth; delete part.minHeight; }
      for (const name of Object.keys(PARTS)) {
        assert.notEqual(want[name], 'missing', `${name}: Relay's side has it`);
        assert.deepEqual(got[name], want[name], `${name} at ${width}px, ${value}`);
      }
    }
  }
  assert.deepEqual(ours.problems, []);
});

test('under Relay Pro\'s header the page has Relay\'s look: its faces, and Night or Paper as the system is, whatever theme was chosen here', opts, async (t) => {
  const relay = await relayPro(t);
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}/studio/#/settings/appearance`, { width: 1280, height: 900 });
  await drawn(page, '/settings/appearance');
  await page.waitFor('document.querySelector("[data-view] .card h2")', 10000);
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
  const offered = await page.eval('({ buttons: [...document.querySelectorAll("[data-view] .card button")].map((b) => b.textContent), text: document.querySelector("[data-view] .card").innerText, accent: !!document.querySelector("[data-view] input[type=color]") })');
  assert.deepEqual(offered.buttons.filter((b) => ['System', 'Light', 'Dark', 'Default'].includes(b)), [], 'no theme and no accent to choose');
  assert.match(offered.text, /Light or dark follows this device's setting, as everywhere in Relay Pro\./);
  assert.match(offered.text, /Accent colour\s+Relay Pro's own, as everywhere in Relay Pro\./i);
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
      chosen: css(document.querySelector('[data-view] button.btn[aria-pressed="true"]')).backgroundColor,
      current: css(document.querySelector('.pro-nav-link[aria-current="page"]')).color,
    };
  })()`);
  const cyan = await accents();
  assert.deepEqual(cyan, { own: null, inline: '', token: '#39e7ff', chosen: 'rgb(57, 231, 255)', current: 'rgb(57, 231, 255)' });
  assert.equal(await page.eval(`fetch('/studio/api/v1/auth/session').then((r) => r.json()).then((s) => fetch('/studio/api/v1/auth/preferences', { method: 'PUT', headers: { 'content-type': 'application/json', 'x-skp-csrf': s.csrf }, body: JSON.stringify({ accent: '#ff8800' }) })).then((r) => r.status)`), 200);
  await page.goto(`${relay.url}/studio/?accent#/settings/appearance`);
  await drawn(page, '/settings/appearance');
  await page.waitFor('document.querySelector("[data-view] button.btn[aria-pressed]")', 10000);
  assert.equal(await page.eval('fetch("/studio/api/v1/auth/session").then((r) => r.json()).then((s) => s.user.preferences.accent)'), '#ff8800', 'kept');
  assert.deepEqual(await accents(), cyan, 'not applied under Relay Pro\'s header');
  assert.deepEqual(page.problems, []);
  // With no shell to be had (its own header), the same person's accent is theirs again.
  relay.shell = undefined;
  await page.goto(`${relay.url}/studio/?own#/settings/appearance`);
  await drawn(page, '/settings/appearance');
  await page.waitFor('document.querySelector("[data-view] input[type=color]")', 10000);
  assert.deepEqual(await page.eval('[document.documentElement.dataset.accent, document.documentElement.style.getPropertyValue("--accent"), document.querySelector("[data-view] input[type=color]").value]'), ['own', '#ff8800', '#ff8800']);
  // Nothing failed but the shell this test took away.
  assert.deepEqual(page.problems.filter((p) => !p.includes('/api/pro/shell')), []);
});
