// Relay Max in the admin UI (docs/relay-pro/ONE-SCREEN.md): the menu of five, the Library's tabs
// and the sections of the one Settings beside the overlay pages that are part of them
// (src/ui/sections.js), the old addresses, and the page that says there is nothing at an address.
// Relay Pro has the same with its own lists (seven items, no recordings, "OBS" for "Picture"). In a real browser, behind a stand-in for Relay at /studio/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { currentItem, currentOf, readShell, sameShell } from '../src/ui/pro-shell.js';
import { sectionsAt } from '../src/ui/sections.js';
import { browserSkip, launchBrowser } from './cdp.js';
import { MAX_SETTINGS, PRO_SETTINGS, maxShell, proShell } from './relay-max-shell.js';
import { ADMIN, OPERATOR, PREFIX, relayPro } from './relay-stand-in.js';

const opts = { skip: browserSkip, timeout: 180000 };
const AT = `${PREFIX}/`;
const SECTIONS = Object.values(MAX_SETTINGS).flat().length;
const PRO_SECTIONS = Object.values(PRO_SETTINGS).flat().length;
const PRO = { brand: 'Relay Pro', edition: 'pro', user: { username: 'juan', role: 'admin' }, nav: [{ id: 'settings', label: 'Settings', href: '/settings' }], account: [], live: { path: '/api/pro/status', home: '/' } };

test('Relay Max\'s answer is read with its sections, the addresses each item is marked on and where OBS is; Relay Pro\'s as it always was', () => {
  const max = readShell(maxShell(PRO));
  assert.deepEqual(max.nav.map((item) => item.label), ['Studio', 'Shows', 'Library', 'Reports', 'Settings']);
  assert.deepEqual(max.nav[0].covers, ['/status', '/chat', '/obs', '/studio/#/live']);
  assert.deepEqual(max.files.map((item) => item.label), ['Overlays', 'Templates', 'Media', 'Assets', 'Recordings']);
  assert.equal(max.settings.length, SECTIONS);
  assert.deepEqual(max.settings[0], { id: 'destinations', label: 'Destinations', href: '/destinations', group: 'Streaming' });
  assert.deepEqual(max.video, { href: '/obs/' });
  // What this browser remembers of it is read the same way again (pro-shell.js: recall()).
  assert.equal(sameShell(readShell(JSON.parse(JSON.stringify(max))), max), true);
  assert.ok(JSON.stringify(max).length < 10000, 'well under what is remembered');

  // An address that isn't a path of this origin is left out, wherever it is.
  const bad = readShell({ ...maxShell(PRO), video: { href: 'https://evil.example/' }, settings: [{ id: 'a', label: 'A', href: 'javascript:alert(1)' }, { id: 'b', label: 'B', href: '/b', covers: ['//evil.example', 5, '/c'], group: 7 }], files: 'x' });
  assert.equal(Object.hasOwn(bad, 'video'), false);
  assert.deepEqual([bad.settings, bad.files], [[{ id: 'b', label: 'B', href: '/b', covers: ['/c'] }], []]);

  // Relay Pro's says nothing of the Switcher, whatever it carries; its Library and its sections are read as Relay Max's are.
  const pro = readShell({ ...maxShell(PRO), edition: 'pro' });
  for (const field of ['video', 'edition']) assert.equal(Object.hasOwn(pro, field), false, field);
  const own = readShell(proShell(PRO));
  assert.deepEqual(own.nav.map((item) => item.label), ['Dashboard', 'Live', 'Chat', 'Shows', 'Library', 'Reports', 'Settings']);
  assert.deepEqual(own.files.map((item) => item.label), ['Overlays', 'Templates', 'Media', 'Assets']);
  assert.deepEqual([...new Set(own.settings.map((item) => item.group))], ['Streaming', 'OBS', 'Overlays', 'Server', 'You']);
  assert.equal(sectionsAt(own, '/media', AT)?.current?.label, 'Media');
  assert.equal(sectionsAt(own, '/connections/new/twitch', AT)?.current?.label, 'Connections');
  assert.equal(sectionsAt(own, '/live', AT), undefined);
});

test('every page here belongs to one of the five, and to one tab or section; Relay Pro\'s are where they were', () => {
  const shell = readShell(maxShell(PRO));
  const at = (route) => [shell.nav.find((item) => item.id === currentItem(shell.nav, route, AT))?.label, sectionsAt(shell, route, AT)?.kind, sectionsAt(shell, route, AT)?.current?.label];
  const pages = {
    '/live': ['Studio', undefined, undefined],
    '/shows': ['Shows', undefined, undefined],
    '/shows/djs': ['Shows', undefined, undefined],
    '/overlays': ['Library', 'library', 'Overlays'],
    '/overlays/takeover': ['Library', 'library', 'Overlays'],
    '/templates/com.dprtmnt.chat': ['Library', 'library', 'Templates'],
    '/media': ['Library', 'library', 'Media'],
    '/connections': ['Settings', 'settings', 'Connections'],
    '/connections/new/twitch': ['Settings', 'settings', 'Connections'],
    '/settings': ['Settings', 'settings', 'Overlays'],
    '/settings/appearance': ['Settings', 'settings', 'Overlays'],
    '/settings/users': ['Settings', 'settings', 'Overlays'],
    '/nope': [undefined, undefined, undefined],
  };
  for (const [route, want] of Object.entries(pages)) assert.deepEqual(at(route), want, route);
  assert.equal(currentOf(shell.settings, '/settings?tab=api')?.label, 'API');
  const pro = readShell(PRO);
  assert.equal(sectionsAt(pro, '/overlays', AT), undefined);
  assert.equal(sectionsAt(undefined, '/overlays', AT), undefined);
  assert.equal(currentItem(pro.nav, '/connections', AT), 'settings');
});

const RELAY_CSS = fileURLToPath(new URL('../../relay/web/src/components/section-frame.css', import.meta.url));
test('the sections look the same on both halves: one block of styles, word for word', { skip: existsSync(RELAY_CSS) ? false : 'Relay is not beside overlay/' }, () => {
  const block = (file) => /\/\* ==== SECTIONS: BEGIN ==== \*\/[\s\S]*\/\* ==== SECTIONS: END ==== \*\//.exec(readFileSync(file, 'utf8'))?.[0];
  const theirs = block(RELAY_CSS);
  assert.ok(theirs?.length > 1000);
  assert.equal(block(fileURLToPath(new URL('../src/ui/styles.css', import.meta.url))), theirs);
});

// The page as a person sees it: the menu, what is beside the page, the page's own title.
const seen = (page) => page.eval(`(() => {
  const text = (el) => el.textContent.trim();
  const marked = (all) => [...document.querySelectorAll(all)].filter((a) => a.getAttribute('aria-current') === 'page').map(text);
  const box = (el) => { const b = el?.getBoundingClientRect(); return b ? { left: Math.round(b.left), top: Math.round(b.top), bottom: Math.round(b.bottom) } : null; };
  return {
    menu: [...document.querySelectorAll('.pro-nav-link')].map(text), item: marked('.pro-nav-link'),
    list: [...document.querySelectorAll('.sections > nav a')].map(text), section: marked('.sections > nav a'),
    h1: [...document.querySelectorAll('[data-view] h1')].map(text), tabs: document.querySelectorAll('[data-view] [role=tab]').length,
    title: document.title, hash: location.hash, sideways: document.documentElement.scrollWidth > innerWidth,
    nav: box(document.querySelector('.sections > nav')), page: box(document.querySelector('.sections-page')),
  };
})()`);
const drawn = 'document.querySelector("header[data-pro-shell]:not([hidden])") && document.querySelector("[data-view] h1") && !document.querySelector("[data-view] .loading")';
const go = async (page, route, want = route) => {
  await page.eval(`location.hash = ${JSON.stringify(`#${route}`)}`);
  await page.waitFor(`location.hash.startsWith(${JSON.stringify(`#${want}`)}) && ${drawn}`, 20000);
  await new Promise((r) => setTimeout(r, 150));
  await page.waitFor(drawn, 20000);
  return seen(page);
};
// Relay's own pages, for a page load that leaves this app: a stand-in that says where it is.
const relaysPages = (req, res) => {
  if (req.method !== 'GET' || !['/', '/profile', '/settings', '/library'].includes(req.url.split('?')[0])) return false;
  req.resume();
  res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><link rel="icon" href="data:,"><title>Relay</title><h1>A page of Relay\'s</h1>');
  return true;
};

test('Relay Max, an admin: five items; the Library\'s tabs and Settings\' sections beside their pages; the old addresses; an address with no page', opts, async (t) => {
  const relay = await relayPro(t, ADMIN, { header: true, edition: 'max', routes: relaysPages });
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}${PREFIX}/#/live`, { width: 1280, height: 900 });
  await page.waitFor(drawn, 20000);
  const FIVE = ['Studio', 'Shows', 'Library', 'Reports', 'Settings'];

  const live = await seen(page);
  assert.deepEqual([live.menu, live.item, live.list], [FIVE, ['Studio'], []]);
  // A link to the Library goes to its first tab, a page of this app: no page load on the way.
  assert.deepEqual(await page.eval('[...document.querySelectorAll(".pro-nav-link")].map((a) => a.getAttribute("href"))'), ['/', '#/shows', '#/overlays', '/reports', '/settings']);
  // The account menu, and the status pill, which goes to the page with the feeds.
  assert.deepEqual(await page.eval('[...document.querySelectorAll(".pro-user-menu [role=menuitem]")].map((a) => [a.textContent, a.getAttribute("href")])'), [['Account & security', '/profile'], ['Log out', null]]);
  await page.waitFor('document.querySelector("a[data-pro-status]")', 10000);
  assert.equal(await page.eval('document.querySelector("a[data-pro-status]").getAttribute("href")'), '/status');
  // The bottom line links the build to its commit in Relay Max's own repository, where its image is built.
  assert.match(await page.eval('document.querySelector("footer[data-pro-footer] a").href'), /^https:\/\/github\.com\/ItsLimitlezz\/relay-max\/commit\/[0-9a-f]+$/);

  // The Library: its tabs above the page, one of them marked, and one title.
  for (const [route, tab] of [['/overlays', 'Overlays'], ['/templates', 'Templates'], ['/media', 'Media']]) {
    const at = await go(page, route);
    assert.deepEqual([at.item, at.list, at.section, at.h1], [['Library'], ['Overlays', 'Templates', 'Media', 'Assets', 'Recordings'], [tab], [tab]], route);
    assert.ok(at.nav.bottom <= at.page.top, 'the tabs are above the page');
    assert.equal(at.sideways, false);
  }
  assert.deepEqual(await page.eval('[...document.querySelectorAll(".sections > nav a")].map((a) => a.getAttribute("href"))'), ['#/overlays', '#/templates', '#/media', '/assets', '/recordings']);
  // The keyboard and a screen reader start at the page, as on every other.
  assert.equal(await page.eval('document.activeElement === document.querySelector("[data-view]")'), true);

  // Settings: the sections at the left, no row of tabs above the page, the section's name as the
  // title. What the overlays need is one of them, all on one page; an old address of a tab there is
  // a part of it, or says where Relay has it.
  for (const [route, section] of [['/connections', 'Connections'], ['/settings', 'Overlays'], ['/settings/appearance', 'Overlays'], ['/settings/templates', 'Overlays'], ['/settings/about', 'Overlays'], ['/settings/account', 'Overlays'], ['/settings/users', 'Overlays'], ['/settings/security', 'Overlays'], ['/settings/audit', 'Overlays']]) {
    const at = await go(page, route);
    assert.deepEqual([at.item, at.section, at.h1, at.tabs, at.list.length], [['Settings'], [section], [section], 0, SECTIONS], route);
    assert.equal(await page.eval('document.querySelectorAll("[data-view] .sections-page nav.tabs").length'), 0, 'the list is the only one');
    assert.ok(at.nav.left < at.page.left, `${route}: the list is beside the page`);
    // (An address of a part of the page scrolls to that part; the list stays in view.)
    if (['/connections', '/settings', '/settings/users'].includes(route)) assert.equal(at.nav.top, at.page.top, route);
    assert.ok(at.nav.top >= 0 && at.nav.top < 900, route);
    assert.equal(at.sideways, false);
  }
  await go(page, '/settings/users');
  assert.equal(await page.eval('[...document.querySelectorAll("[data-part=users] a")].some((a) => a.getAttribute("href") === "/settings?tab=users")'), true, 'where the users are');
  // The list stays as it was scrolled from one section to the next.
  await page.resize(1280, 420);
  await page.eval('document.querySelector(".sections-list").scrollTop = 200');
  await go(page, '/connections');
  assert.equal(await page.eval('document.querySelector(".sections-list").scrollTop'), 200);
  await page.resize(1280, 900);

  // An address with no page, and a section there is none of: said, with the way to the Studio.
  for (const [route, item, section] of [['/nope', [], []], ['/settings/nope', ['Settings'], ['Overlays']]]) {
    const at = await go(page, route);
    assert.deepEqual([at.h1, at.item, at.section, at.title], [['Page not found'], item, section, 'Page not found · Relay Max'], route);
    assert.equal(await page.eval('document.querySelector("[data-view] a.btn").getAttribute("href")'), '/');
  }
  assert.deepEqual(page.problems, []);
});

test('Relay Max, someone who is not an admin: the same five, the sections that are theirs, and a word at the others\' addresses', opts, async (t) => {
  const relay = await relayPro(t, OPERATOR, { header: true, edition: 'max', routes: relaysPages });
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}${PREFIX}/#/connections`, { width: 1280, height: 900 });
  await page.waitFor(drawn, 20000);
  const at = await seen(page);
  assert.deepEqual([at.menu, at.item, at.list, at.section], [['Studio', 'Shows', 'Library', 'Reports', 'Settings'], ['Settings'], ['Overlays', 'Connections', 'My account'], ['Connections']]);
  // Settings opens the first section they have, here.
  assert.equal(await page.eval('[...document.querySelectorAll(".pro-nav-link")].at(-1).getAttribute("href")'), '#/settings');
  // (The audit log is no part of theirs, wherever it is: the page as it is without it.)
  for (const [route, want] of [['/settings', '/settings'], ['/settings/audit', '/settings'], ['/settings/users', '/settings/users']]) {
    const there = await go(page, route, want);
    assert.deepEqual([there.h1, there.item, there.section], [['Overlays'], ['Settings'], ['Overlays']], route);
  }
  assert.match(await page.eval('document.querySelector("[data-part=users]").textContent'), /administrator/);
});

test('Relay Max on a phone: the Library\'s tabs scroll sideways in their row; Settings\' sections are behind one button that names the one shown', opts, async (t) => {
  const relay = await relayPro(t, ADMIN, { header: true, edition: 'max', routes: relaysPages });
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}${PREFIX}/#/overlays`, { width: 390, height: 844 });
  await page.waitFor(drawn, 20000);
  assert.equal((await seen(page)).sideways, false);
  const heights = () => page.eval('[...document.querySelectorAll(".sections > nav a, .sections-toggle")].map((a) => Math.round(a.getBoundingClientRect().height)).filter(Boolean)');
  assert.ok((await heights()).every((h) => h >= 44), 'each is a full touch target');

  await go(page, '/settings');
  const list = () => page.eval(`(() => {
    const toggle = document.querySelector('.sections-toggle');
    return { button: toggle.innerText.replace(/\\s+/g, ' ').trim(), open: toggle.getAttribute('aria-expanded'), links: [...document.querySelectorAll('.sections-link')].filter((a) => a.checkVisibility()).length, sideways: document.documentElement.scrollWidth > innerWidth };
  })()`);
  assert.deepEqual(await list(), { button: 'Settings Overlays', open: 'false', links: 0, sideways: false });
  await page.eval('document.querySelector(".sections-toggle").click()');
  assert.deepEqual(await list(), { button: 'Settings Overlays', open: 'true', links: SECTIONS, sideways: false });
  assert.ok((await heights()).every((h) => h >= 44));
  // Another section: its page, and the list out of the way again.
  await page.eval('[...document.querySelectorAll(".sections-link")].find((a) => a.textContent === "Connections").click()');
  await page.waitFor(`location.hash === "#/connections" && ${drawn}`, 20000);
  assert.deepEqual(await list(), { button: 'Settings Connections', open: 'false', links: 0, sideways: false });
  assert.deepEqual(page.problems, []);
});

test('Relay Max: the frame is whole from the first paint, the sections in it, and nothing moves when the page is drawn', opts, async (t) => {
  const relay = await relayPro(t, ADMIN, { header: true, edition: 'max', routes: relaysPages });
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}${PREFIX}/#/settings`, { width: 1280, height: 900 });
  await page.waitFor(drawn, 20000);
  const before = await seen(page);
  // Loaded again: what this browser remembers is drawn before anything is answered.
  await page.goto(`${relay.url}/profile`);
  await page.goto(`${relay.url}${PREFIX}/#/settings`);
  await page.waitFor('document.querySelector(".sections-list")', 20000);
  const early = await seen(page);
  assert.deepEqual([early.section, early.nav.left, early.page.left], [before.section, before.nav.left, before.page.left]);
  await page.waitFor(drawn, 20000);
  assert.deepEqual((await seen(page)).nav.top, early.nav.top);
});

test('Relay Pro has the same, with its own lists: seven items, the Library\'s tabs and Settings\' sections beside their pages; an unknown address opens Live', opts, async (t) => {
  const relay = await relayPro(t, ADMIN, { header: true, routes: relaysPages });
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}${PREFIX}/#/overlays`, { width: 1280, height: 900 });
  await page.waitFor(drawn, 20000);
  const at = await seen(page);
  assert.deepEqual([at.menu, at.item], [['Dashboard', 'Live', 'Chat', 'Shows', 'Library', 'Reports', 'Settings'], ['Library']]);
  assert.deepEqual([at.list, at.section, at.h1], [['Overlays', 'Templates', 'Media', 'Assets'], ['Overlays'], ['Overlays']]);
  assert.ok(at.nav.bottom <= at.page.top, 'the tabs are above the page');
  // The Library goes to its first tab, a page of this app; Live and Shows are items of their own.
  assert.deepEqual(await page.eval('[...document.querySelectorAll(".pro-nav-link")].map((a) => a.getAttribute("href"))'), ['/', '#/live', '/chat', '#/shows', '#/overlays', '/reports', '/settings']);
  const media = await go(page, '/media');
  assert.deepEqual([media.item, media.section, media.h1], [['Library'], ['Media'], ['Media']]);
  assert.equal(await page.eval('document.querySelectorAll(".sections-page nav.tabs").length'), 0, 'no second row of tabs on the page itself');

  // Settings: the sections at the left in their groups, "OBS" where Relay Max has "Picture".
  const settings = await go(page, '/settings/about');
  assert.deepEqual([settings.item, settings.section, settings.h1], [['Settings'], ['Overlays'], ['Overlays']]);
  assert.equal(settings.list.length, PRO_SECTIONS);
  assert.deepEqual(await page.eval('[...document.querySelectorAll(".sections-group-name")].map((el) => el.textContent)'), ['Streaming', 'OBS', 'Overlays', 'Server', 'You']);
  assert.ok(settings.nav.left < settings.page.left, 'the sections are at the left of the page');
  assert.equal(await page.eval('document.querySelectorAll(".sections-page nav.tabs").length'), 0);
  assert.deepEqual((await go(page, '/connections')).section, ['Connections']);
  // Live is no page of either. Relay Pro says nothing of an address with no page: it opens Live.
  const live = await go(page, '/live');
  assert.deepEqual([live.item, live.list], [['Live'], []]);
  assert.equal(await page.eval('document.querySelectorAll(".sections, .sections-page").length'), 0);
  assert.equal((await go(page, '/nope', '/live')).h1[0], 'Live');
});

test('Relay Pro, someone who is not an admin: the same menu, and in Settings the overlays\' two and their own account', opts, async (t) => {
  const relay = await relayPro(t, OPERATOR, { header: true, routes: relaysPages });
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}${PREFIX}/#/settings`, { width: 1280, height: 900 });
  await page.waitFor(drawn, 20000);
  const at = await seen(page);
  assert.deepEqual([at.menu.length, at.item, at.list, at.section], [7, ['Settings'], ['Overlays', 'Connections', 'My account'], ['Overlays']]);
  // Settings in the menu goes straight to their first section, a page of this app.
  assert.equal(await page.eval('document.querySelector(".pro-nav-link[data-pro-item=settings]").getAttribute("href")'), '#/settings');
});
