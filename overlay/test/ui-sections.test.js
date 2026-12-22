// Relay Max in the admin UI (docs/relay-pro/ONE-SCREEN.md): the menu of five, the Library's tabs
// and the sections of the one Settings beside the overlay pages that are part of them
// (src/ui/sections.js), the old addresses, and the page that says there is nothing at an address.
// And that Relay Pro has none of it. In a real browser, behind a stand-in for Relay at /studio/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { currentItem, currentOf, readShell, sameShell } from '../src/ui/pro-shell.js';
import { sectionsAt } from '../src/ui/sections.js';
import { browserSkip, launchBrowser } from './cdp.js';
import { maxShell } from './relay-max-shell.js';
import { ADMIN, OPERATOR, PREFIX, relayPro } from './relay-stand-in.js';

const opts = { skip: browserSkip, timeout: 180000 };
const AT = `${PREFIX}/`;
const PRO = { brand: 'Relay Pro', edition: 'pro', user: { username: 'juan', role: 'admin' }, nav: [{ id: 'settings', label: 'Settings', href: '/settings' }], account: [], live: { path: '/api/pro/status', home: '/' } };

test('Relay Max\'s answer is read with its sections, the addresses each item is marked on and where the Switcher is; Relay Pro\'s as it always was', () => {
  const max = readShell(maxShell(PRO));
  assert.deepEqual(max.nav.map((item) => item.label), ['Studio', 'Shows', 'Library', 'Reports', 'Settings']);
  assert.deepEqual(max.nav[0].covers, ['/status', '/chat', '/obs', '/studio/#/live']);
  assert.deepEqual(max.sections.library.map((item) => item.label), ['Overlays', 'Templates', 'Media', 'Assets', 'Recordings']);
  assert.equal(max.sections.settings.length, 23);
  assert.deepEqual(max.sections.settings[0], { id: 'destinations', label: 'Destinations', href: '/destinations', group: 'Streaming' });
  assert.deepEqual(max.video, { href: '/obs/' });
  // What this browser remembers of it is read the same way again (pro-shell.js: recall()).
  assert.equal(sameShell(readShell(JSON.parse(JSON.stringify(max))), max), true);
  assert.ok(JSON.stringify(max).length < 10000, 'well under what is remembered');

  // An address that isn't a path of this origin is left out, wherever it is.
  const bad = readShell({ ...maxShell(PRO), video: { href: 'https://evil.example/' }, sections: { library: [{ id: 'a', label: 'A', href: 'javascript:alert(1)' }, { id: 'b', label: 'B', href: '/b', covers: ['//evil.example', 5, '/c'], group: 7 }], settings: 'x' } });
  assert.equal(Object.hasOwn(bad, 'video'), false);
  assert.deepEqual(bad.sections, { library: [{ id: 'b', label: 'B', href: '/b', covers: ['/c'] }], settings: [] });
  assert.equal(Object.hasOwn(readShell({ ...maxShell(PRO), sections: undefined }), 'sections'), false);

  // Relay Pro's says none of it, whatever it carries.
  const pro = readShell({ ...maxShell(PRO), edition: 'pro' });
  for (const field of ['sections', 'video', 'edition']) assert.equal(Object.hasOwn(pro, field), false, field);
  for (const item of pro.nav) assert.deepEqual(Object.keys(item), ['id', 'label', 'href']);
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
    '/settings/templates': ['Settings', 'settings', 'Templates'],
    '/settings/integrations': ['Settings', 'settings', 'Integrations'],
    '/settings/about': ['Settings', 'settings', 'About overlays'],
    '/settings/appearance': ['Settings', 'settings', 'Appearance'],
    '/settings/tokens': ['Settings', 'settings', 'API'],
    '/settings/users': ['Settings', 'settings', 'Users'],
    '/settings': ['Settings', 'settings', undefined],
    '/nope': [undefined, undefined, undefined],
  };
  for (const [route, want] of Object.entries(pages)) assert.deepEqual(at(route), want, route);
  assert.equal(currentOf(shell.sections.settings, '/settings?tab=api')?.label, 'API');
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
    list: [...document.querySelectorAll('.sections-link')].map(text), section: marked('.sections-link'),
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
const landed = async (page, where) => {
  await page.waitFor(`location.pathname + location.search === ${JSON.stringify(where)}`, 20000);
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

  // The Library: its tabs above the page, one of them marked, and one title.
  for (const [route, tab] of [['/overlays', 'Overlays'], ['/templates', 'Templates'], ['/media', 'Media']]) {
    const at = await go(page, route);
    assert.deepEqual([at.item, at.list, at.section, at.h1], [['Library'], ['Overlays', 'Templates', 'Media', 'Assets', 'Recordings'], [tab], [tab]], route);
    assert.ok(at.nav.bottom <= at.page.top, 'the tabs are above the page');
    assert.equal(at.sideways, false);
  }
  assert.deepEqual(await page.eval('[...document.querySelectorAll(".sections-link")].map((a) => a.getAttribute("href"))'), ['#/overlays', '#/templates', '#/media', '/assets', '/recordings']);
  // The keyboard and a screen reader start at the page, as on every other.
  assert.equal(await page.eval('document.activeElement === document.querySelector("[data-view]")'), true);

  // Settings: the sections at the left, no tabs of its own, the section's name as the title.
  for (const [route, section, h1 = section] of [['/connections', 'Connections'], ['/settings/appearance', 'Appearance'], ['/settings/templates', 'Templates'], ['/settings/integrations', 'Integrations'], ['/settings/about', 'About overlays'], ['/settings/tokens', 'API', 'Older overlay tokens']]) {
    const at = await go(page, route);
    assert.deepEqual([at.item, at.section, at.h1, at.tabs, at.list.length], [['Settings'], [section], [h1], 0, 23], route);
    assert.ok(at.nav.left < at.page.left && at.nav.top === at.page.top, 'the list is beside the page');
    if (route.startsWith('/settings/')) assert.equal(at.title, `Settings · ${h1} · Relay Max`);
    assert.equal(at.sideways, false);
  }
  assert.equal((await go(page, '/settings', '/settings/appearance')).hash, '#/settings/appearance');
  // The list stays as it was scrolled from one section to the next.
  await page.resize(1280, 420);
  await page.eval('document.querySelector(".sections-list").scrollTop = 200');
  await go(page, '/settings/about');
  assert.equal(await page.eval('document.querySelector(".sections-list").scrollTop'), 200);
  await page.resize(1280, 900);

  // An address with no page, and a section there is none of: said, with the way to the Studio.
  for (const [route, item] of [['/nope', []], ['/settings/nope', ['Settings']]]) {
    const at = await go(page, route);
    assert.deepEqual([at.h1, at.item, at.section, at.title], [['Page not found'], item, [], 'Page not found · Relay Max'], route);
    assert.equal(await page.eval('document.querySelector("[data-view] a.btn").getAttribute("href")'), '/');
  }
  assert.deepEqual(page.problems, []);

  // What Relay has the page of now: the old address goes there.
  for (const [tab, where] of [['account', '/profile'], ['users', '/settings?tab=users'], ['security', '/settings?tab=remote'], ['audit', '/settings?tab=audit']]) {
    await page.goto(`${relay.url}${PREFIX}/#/settings/${tab}`);
    await landed(page, where);
  }
});

test('Relay Max, someone who is not an admin: the same five, the sections that are theirs, and a word at the others\' addresses', opts, async (t) => {
  const relay = await relayPro(t, OPERATOR, { header: true, edition: 'max', routes: relaysPages });
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}${PREFIX}/#/connections`, { width: 1280, height: 900 });
  await page.waitFor(drawn, 20000);
  const at = await seen(page);
  assert.deepEqual([at.menu, at.item, at.list, at.section], [['Studio', 'Shows', 'Library', 'Reports', 'Settings'], ['Settings'], ['Connections', 'About overlays', 'My account', 'Appearance'], ['Connections']]);
  // Settings opens the first section they have, here.
  assert.equal(await page.eval('[...document.querySelectorAll(".pro-nav-link")].at(-1).getAttribute("href")'), '#/connections');
  for (const [route, h1, words] of [['/settings/templates', 'Templates', /Ask an administrator/], ['/settings/users', 'Users', /Ask an administrator/], ['/settings/audit', 'Audit log', /Ask an administrator/]]) {
    const there = await go(page, route);
    assert.deepEqual([there.h1, there.item], [[h1], ['Settings']], route);
    assert.match(await page.eval('document.querySelector("[data-view]").textContent'), words, route);
  }
});

test('Relay Max on a phone: the Library\'s tabs scroll sideways in their row; Settings\' sections are behind one button that names the one shown', opts, async (t) => {
  const relay = await relayPro(t, ADMIN, { header: true, edition: 'max', routes: relaysPages });
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}${PREFIX}/#/overlays`, { width: 390, height: 844 });
  await page.waitFor(drawn, 20000);
  assert.equal((await seen(page)).sideways, false);
  const heights = () => page.eval('[...document.querySelectorAll(".sections-link, .sections-toggle")].map((a) => Math.round(a.getBoundingClientRect().height)).filter(Boolean)');
  assert.ok((await heights()).every((h) => h >= 44), 'each is a full touch target');

  await go(page, '/settings/about');
  const list = () => page.eval(`(() => {
    const toggle = document.querySelector('.sections-toggle');
    return { button: toggle.innerText.replace(/\\s+/g, ' ').trim(), open: toggle.getAttribute('aria-expanded'), links: [...document.querySelectorAll('.sections-link')].filter((a) => a.checkVisibility()).length, sideways: document.documentElement.scrollWidth > innerWidth };
  })()`);
  assert.deepEqual(await list(), { button: 'Settings About overlays', open: 'false', links: 0, sideways: false });
  await page.eval('document.querySelector(".sections-toggle").click()');
  assert.deepEqual(await list(), { button: 'Settings About overlays', open: 'true', links: 23, sideways: false });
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
  const page = await browser.open(`${relay.url}${PREFIX}/#/settings/about`, { width: 1280, height: 900 });
  await page.waitFor(drawn, 20000);
  const before = await seen(page);
  // Loaded again: what this browser remembers is drawn before anything is answered.
  await page.goto(`${relay.url}/profile`);
  await page.goto(`${relay.url}${PREFIX}/#/settings/about`);
  await page.waitFor('document.querySelector(".sections-list")', 20000);
  const early = await seen(page);
  assert.deepEqual([early.section, early.nav.left, early.page.left], [before.section, before.nav.left, before.page.left]);
  await page.waitFor(drawn, 20000);
  assert.deepEqual((await seen(page)).nav.top, early.nav.top);
});

test('Relay Pro has none of it: no tabs or sections beside a page, its own Settings page with its tabs, and an unknown address opens Live', opts, async (t) => {
  const relay = await relayPro(t, ADMIN, { header: true });
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}${PREFIX}/#/overlays`, { width: 1280, height: 900 });
  await page.waitFor(drawn, 20000);
  const at = await seen(page);
  assert.deepEqual([at.menu.length, at.item, at.list], [13, ['Overlays'], []]);
  assert.equal(await page.eval('document.querySelectorAll(".sections, .sections-page").length'), 0);
  const settings = await go(page, '/settings/about');
  assert.deepEqual([settings.h1, settings.tabs, settings.list, settings.item], [['Overlay settings'], 6, [], ['Settings']]);
  assert.equal((await go(page, '/nope', '/live')).h1[0], 'Live');
});
