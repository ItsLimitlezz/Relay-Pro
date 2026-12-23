// The Studio's pages under Relay Pro's header read as pages of the one product (docs/PLAN.md §9):
// a page's one-line intro under its title, an empty list's icon and card, a dialog's ✕ with
// Relay's quiet Cancel and its mark on a box that must be filled in, one Settings
// page, a way to the Dashboard to go live, Relay Pro's name and its roles' names
// in the pages' own words, and where Relay Pro has the platforms, Spotify and OBS. On the Studio's
// own port every one of them is as it was. In a real browser, behind a stand-in for Relay at
// /studio/ (relay-stand-in.js).
//
// SKP_TEST_SHOTS=<directory> also saves each page as it is drawn, at 1440 and 390 px wide.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { startPlatform } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { inRelayPro, setRelayPro, thePlatform, thisPlatform } from '../src/ui/names.js';
import { browserSkip, launchBrowser } from './cdp.js';
import { defer, FIXTURE_TEMPLATES, memoryLogger, tempDir, TESTBED } from './helpers.js';
import { ADMIN, OPERATOR, PREFIX, relayPro } from './relay-stand-in.js';

const opts = { skip: browserSkip, timeout: 180000 };
const OWNER = { username: 'juan', password: 'correct horse battery staple' };
const SHOTS = process.env.SKP_TEST_SHOTS;
const OFFLINE = { profiles: [{ id: 'default', name: 'Main', color: null, status: 'offline', startedAt: null, testMode: false }], pairings: [] };
const LIVE = { profiles: [{ id: 'default', name: 'Main', color: null, status: 'live', startedAt: new Date(Date.now() - 60000).toISOString(), testMode: false }], pairings: [] };

// The page as a person sees it: its title and the line under it, its main buttons, its empty
// state, and all its words.
const seen = (page) => page.eval(`(() => {
  const view = document.querySelector('[data-view]');
  const shown = (el) => !el.closest('[hidden]');
  const empty = view.querySelector('.empty');
  const css = (el, pseudo) => getComputedStyle(el, pseudo);
  return {
    h1: view.querySelector('h1')?.textContent,
    intro: view.querySelector('.page-head .page-intro')?.textContent ?? null,
    actions: [...view.querySelectorAll('.page-head .actions a, .page-head .actions button')].filter(shown).map((b) => [b.textContent.trim(), b.getAttribute('href')]),
    empty: empty ? {
      title: empty.querySelector('h2').textContent,
      upper: css(empty.querySelector('h2')).textTransform,
      icon: Boolean(empty.querySelector('.empty-icon svg[aria-hidden=true]')),
      // In a card: its own border, or the card's it is in.
      card: css(empty).borderTopWidth === '1px' || Boolean(empty.closest('.card')),
      nested: css(empty).borderTopWidth === '1px' && Boolean(empty.closest('.card')),
    } : null,
    text: view.textContent,
    title: document.title,
  };
})()`);
const open = async (page, hash, ready = 'document.querySelector("[data-view] h1")') => {
  await page.eval(`location.hash = ${JSON.stringify(hash)}`);
  await page.waitFor(`location.hash === ${JSON.stringify(hash)} && !document.querySelector("[data-view] .loading") && (${ready})`, 20000);
  return seen(page);
};
// The page at a desktop's and a phone's width, when asked for.
async function shots(page, name) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const [label, width, height] of [['desktop', 1440, 900], ['phone', 390, 844]]) {
    await page.resize(width, height);
    await new Promise((r) => setTimeout(r, 250));
    writeFileSync(path.join(SHOTS, `${name}-${label}.png`), await page.screenshot());
  }
  await page.resize(1440, 900);
}
// A dialog that is open: its ✕, how its Cancel looks, and which labels carry the mark.
const dialogSeen = (page) => page.eval(`(() => {
  const d = document.querySelector('dialog[open]');
  if (!d) return null;
  const close = d.querySelector('button.dialog-close');
  const cancel = [...d.querySelectorAll('.form-actions .btn')].find((b) => b.textContent.trim() === 'Cancel');
  const box = close?.getBoundingClientRect();
  const title = d.querySelector('h2').getBoundingClientRect();
  return {
    close: close ? { name: close.getAttribute('aria-label'), type: close.type, first: d.firstElementChild === close, size: [Math.round(box.width), Math.round(box.height)], clearOfTitle: box.left >= d.querySelector('h2').firstChild.parentElement.getBoundingClientRect().left && title.right >= box.right } : null,
    cancel: cancel ? { background: getComputedStyle(cancel).backgroundColor, border: getComputedStyle(cancel).borderTopColor } : null,
    marked: [...d.querySelectorAll('.field > label')].filter((l) => /\\*/.test(getComputedStyle(l, '::after').content)).map((l) => l.textContent),
    focus: document.activeElement?.tagName + ':' + (document.activeElement?.textContent || '').trim().slice(0, 20),
  };
})()`);
const TRANSPARENT = 'rgba(0, 0, 0, 0)';
// As a person presses it: the focus on it, then the click.
const pressIn = (page, where, label) => page.eval(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(where)})].find((x) => x.textContent.trim() === ${JSON.stringify(label)}); b.focus(); b.click(); })()`);
// The stand-in forwards /studio/ alone, so a template's live preview (its overlay page asks for
// /o/ and /sdk/ at the origin's root) can't load behind it, and the test template has a transition
// whose video is broken on purpose: neither is what these tests are about.
const problemsOf = (page, since = 0) => page.problems.slice(since).filter((p) => !/\/o\/~p\.|\/sdk\/v1\//.test(p));
const toastSeen = (page, words) => page.eval(`import(new URL('ui/dom.js', document.baseURI)).then(({ toast }) => {
  toast(${JSON.stringify(words)});
  const el = [...document.querySelectorAll('.toast')].find((t) => t.textContent.includes(${JSON.stringify(words)}));
  return { toast: getComputedStyle(el).fontSize, words: getComputedStyle(el.querySelector('span')).fontSize };
})`);

test('the overlay half in a sentence: "this platform" on its own, the product\'s name under its header', () => {
  setRelayPro(false);
  assert.deepEqual([inRelayPro(), thisPlatform(), thePlatform()], [false, 'this platform', 'the platform']);
  setRelayPro(true, 'Relay Pro');
  assert.deepEqual([inRelayPro(), thisPlatform(), thePlatform()], [true, 'Relay Pro', 'Relay Pro']);
  setRelayPro(true, 'Relay Max', { switcher: 'OBS' });
  assert.deepEqual([thisPlatform(), thePlatform()], ['Relay Max', 'Relay Max']);
  setRelayPro(false, 'Relay Max');
  assert.deepEqual([inRelayPro(), thisPlatform(), thePlatform()], [false, 'this platform', 'the platform']);
});

test('under Relay Pro\'s header an admin\'s pages have Relay\'s page head, empty states and dialogs, and say where Relay Pro has things', opts, async (t) => {
  const relay = await relayPro(t, ADMIN, { header: true });
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}${PREFIX}/#/live`, { width: 1440, height: 900 });
  await page.waitFor('document.querySelector("header[data-pro-shell]:not([hidden]) a[data-pro-status]") && document.querySelector("[data-view] .empty")', 20000);

  // Live: the line under the title, the empty state as Relay's, and the way to go live.
  const live = await seen(page);
  assert.equal(live.h1, 'Live');
  assert.match(live.intro, /^Run what is on screen while you stream\./);
  assert.deepEqual(live.empty, { title: 'Nothing to go live with yet', upper: 'uppercase', icon: true, card: true, nested: false });
  assert.deepEqual(live.actions, [['Go live on the Dashboard', '/']], 'the profile is offline: going live is the Dashboard\'s');
  await shots(page, 'live');
  // The profile goes live: nothing to start any more. Offline again: the link is back.
  relay.setStatus(LIVE);
  await page.waitFor('document.querySelector("[data-view] [data-go-live]").hidden', 20000);
  assert.deepEqual((await seen(page)).actions, []);
  relay.setStatus(OFFLINE);
  await page.waitFor('!document.querySelector("[data-view] [data-go-live]").hidden', 20000);

  // Shows: the intro, an empty state that is a card of its own, and Relay's dialog.
  const shows = await open(page, '#/shows', 'document.querySelector("[data-view] .empty")');
  assert.equal(shows.intro, 'A show is one night: the overlays that change together, its lineup and its timeline.');
  assert.deepEqual(shows.empty, { title: 'No shows yet', upper: 'uppercase', icon: true, card: true, nested: false });
  await shots(page, 'shows');
  await pressIn(page, '[data-view] .page-head .actions button', 'New show');
  await page.waitFor('document.querySelector("dialog[open] input[type=text]")', 20000);
  const dialog = await dialogSeen(page);
  assert.equal(dialog.close.name, 'Close');
  assert.equal(dialog.close.type, 'button');
  assert.equal(dialog.close.first, true, 'reached before the form, as in Relay');
  assert.deepEqual(dialog.close.size, [36, 36]);
  assert.equal(dialog.close.clearOfTitle, true);
  assert.deepEqual(dialog.cancel, { background: TRANSPARENT, border: TRANSPARENT }, 'Cancel is Relay\'s quiet button');
  assert.ok(dialog.marked.includes('Name') && dialog.marked.includes('Date'), `the boxes that must be filled in are marked: ${dialog.marked}`);
  assert.ok(!dialog.marked.includes('Goes live at'), 'and only those');
  await shots(page, 'dialog-new-show');
  // The ✕ closes it with nothing made, and the focus goes back to the button that opened it.
  await page.eval('document.querySelector("dialog[open] .dialog-close").click()');
  await page.waitFor('!document.querySelector("dialog")', 20000);
  await page.waitFor('document.activeElement?.textContent.trim() === "New show"', 20000);
  assert.equal(relay.platform.shows.list().length, 0);

  // The other pages of the menu say what they are for, too.
  const overlays = await open(page, '#/overlays', 'document.querySelector("[data-view] .empty")');
  assert.match(overlays.intro, /^An overlay is a page OBS shows over your stream/);
  assert.deepEqual(overlays.empty, { title: 'No overlays yet', upper: 'uppercase', icon: true, card: true, nested: false });
  await shots(page, 'overlays');
  const templates = await open(page, '#/templates', 'document.querySelector("[data-view] .tpl-card, [data-view] .grid .card, [data-view] .empty")');
  assert.match(templates.intro, /^A template is a design for your stream\./);
  assert.equal(templates.text.split('A template is a design for your stream. Pick one').length, 2, 'said once: under the title');
  await shots(page, 'templates');
  const media = await open(page, '#/media', 'document.querySelector("[data-view] .empty")');
  assert.equal(media.intro, 'The images, clips, sounds and fonts your overlays and lineups use.');
  assert.deepEqual(media.empty, { title: 'No media yet', upper: 'uppercase', icon: true, card: true, nested: false });
  await shots(page, 'media');
  const connections = await open(page, '#/connections', 'document.querySelector("[data-view] details.more, [data-view] article.card")');
  assert.equal(connections.h1, 'Connections', 'a section of the one Settings, by its name there');
  assert.equal(connections.title, 'Settings · Connections · Relay Pro');
  assert.equal(connections.intro, 'What feeds the overlays their chat, alerts and counts, and how each one is doing.');
  await shots(page, 'connections');

  // A template: its feeds are connected in Relay Pro's Accounts and Settings, not "on the Connections page".
  const template = await open(page, `#/templates/${TESTBED.id}`, '[...document.querySelectorAll("[data-view] h2")].some((h) => h.textContent === "Connections it can use")');
  assert.match(template.text, /Twitch, Kick, YouTube and the other platforms are connected under Accounts, Spotify and OBS in Settings\./);
  assert.doesNotMatch(template.text, /on the Connections page/);
  assert.deepEqual(await page.eval('[...document.querySelectorAll("[data-view] h2")].find((h) => h.textContent === "Connections it can use").parentElement.querySelectorAll("p a[href]").length ? [...[...document.querySelectorAll("[data-view] h2")].find((h) => h.textContent === "Connections it can use").parentElement.querySelectorAll("p a[href]")].map((a) => [a.textContent, a.getAttribute("href")]) : []'),
    [['Accounts', '/accounts'], ['Settings', '/settings?tab=spotify']]);
  await shots(page, 'template');

  // Settings is the product's one Settings, at its Overlays section.
  const settings = await open(page, '#/settings', 'document.querySelector("[data-part=details] details") && document.querySelector("[data-part=appearance] button") && document.querySelector("[data-part=integrations] section")');
  assert.equal(settings.h1, 'Overlays');
  assert.equal(settings.title, 'Settings · Overlays · Relay Pro');
  assert.match(settings.text, /How the overlay pages look/);
  assert.doesNotMatch(settings.text, /How the admin looks|This platform|Overlay settings/);
  assert.deepEqual(await page.eval('[...document.querySelectorAll(".sections-settings > nav a[aria-current=page]")].map((a) => a.textContent)'), ['Overlays']);
  await shots(page, 'settings');

  // A toast: the page's own size, its words at Relay's size for them.
  assert.deepEqual(await toastSeen(page, 'Saved for the test'), { toast: '13.5px', words: '14.72px' });
  assert.deepEqual(problemsOf(page), []);
});

test('under Relay Pro\'s header an operator is told to ask an administrator, in Relay Pro\'s name', opts, async (t) => {
  const relay = await relayPro(t, OPERATOR, { header: true });
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}${PREFIX}/#/templates/${TESTBED.id}`, { width: 1440, height: 900 });
  await page.waitFor('document.querySelector("header[data-pro-shell]:not([hidden])") && [...document.querySelectorAll("[data-view] h2")].some((h) => h.textContent === "Connections it can use")', 20000);
  const template = await seen(page);
  assert.match(template.text, /Twitch, Kick, YouTube and the other platforms are connected in Relay Pro, Spotify and OBS in its settings\. Ask an administrator\./);
  assert.equal(await page.eval('document.querySelectorAll("[data-view] a[href=\\"/accounts\\"], [data-view] a[href^=\\"/settings\\"]").length'), 0, 'no link to a page that is its admins\'');

  const connections = await open(page, '#/connections', 'document.querySelector("[data-view] .notice")');
  assert.match(connections.text, /An administrator sets up connections and their sign-ins\./);
  assert.doesNotMatch(connections.text, /Owners and admins|owner or admin/);
  const media = await open(page, '#/media', 'document.querySelector("[data-view] .empty")');
  assert.match(media.text, /Uploading and deleting files needs an administrator\./);
  assert.deepEqual(media.empty, { title: 'No media yet', upper: 'uppercase', icon: true, card: true, nested: false });
  assert.deepEqual(problemsOf(page), []);
});

test('on the Studio\'s own port the pages are as they were: no intro, no icon, no ✕, its own words', opts, async (t) => {
  const root = tempDir(t);
  const config = loadConfig({ argv: ['--port', '0'], env: { SKP_DATA_DIR: path.join(root, 'data'), SKP_CONFIG_DIR: path.join(root, 'config') } });
  const platform = await startPlatform(config, { log: memoryLogger().log, scrypt: { N: 1024 }, templateDirs: [FIXTURE_TEMPLATES] });
  defer(t, () => platform.stop());
  await platform.auth.createOwner({ code: platform.auth.setupCode, ...OWNER }, { ip: '127.0.0.1' });
  const browser = await launchBrowser(t);
  const page = await browser.open(`${platform.url}/#/login`, { width: 1440, height: 900 });
  await page.waitFor('document.querySelector("input[name=username]")', 15000);
  assert.equal(await page.eval(`fetch('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(${JSON.stringify(OWNER)}) }).then((r) => r.status)`), 200);
  const before = page.problems.length; // the sign-in page's own 401 for "who am I" is expected
  await page.goto(`${platform.url}/?signed=1#/live`);
  await page.waitFor('document.querySelector("[data-view] .empty")', 20000);

  const live = await seen(page);
  assert.equal(live.intro, null);
  assert.deepEqual(live.actions, [], 'no "Go live on the Dashboard": there is no Dashboard here');
  assert.deepEqual(live.empty, { title: 'Nothing to go live with yet', upper: 'none', icon: false, card: true, nested: false });

  const shows = await open(page, '#/shows', 'document.querySelector("[data-view] .empty")');
  assert.equal(shows.intro, null);
  assert.equal(shows.empty.icon, false);
  assert.equal(shows.empty.upper, 'none');
  assert.equal(await page.eval('getComputedStyle(document.querySelector("[data-view] .empty")).borderTopWidth'), '0px');
  await pressIn(page, '[data-view] .page-head .actions button', 'New show');
  await page.waitFor('document.querySelector("dialog[open] input[type=text]")', 20000);
  const dialog = await dialogSeen(page);
  assert.equal(dialog.close, null);
  assert.notEqual(dialog.cancel.background, TRANSPARENT);
  assert.deepEqual(dialog.marked, []);
  await pressIn(page, 'dialog[open] .form-actions .btn', 'Cancel');
  await page.waitFor('!document.querySelector("dialog")', 20000);

  const templates = await open(page, '#/templates', 'document.querySelector("[data-view] .stack > p.muted")');
  assert.equal(templates.intro, null);
  assert.match(templates.text, /A template is a design for your stream\. Pick one/);
  const template = await open(page, `#/templates/${TESTBED.id}`, '[...document.querySelectorAll("[data-view] h2")].some((h) => h.textContent === "Connections it can use")');
  assert.match(template.text, /Set up Twitch, Kick, YouTube, Spotify and OBS on the Connections page\./);
  assert.match(template.text, /Your show on this platform: scenes, lineup, title cards/);

  const settings = await open(page, '#/settings', 'document.querySelector("[data-view] [role=tab]")');
  assert.equal(settings.h1, 'Settings');
  assert.match(settings.title, /^Settings · Appearance · /);
  assert.match(settings.text, /How the admin looks/);
  const about = await open(page, '#/settings/about', '[...document.querySelectorAll("[data-view] section.card h2")].some((h) => h.textContent === "Health")');
  assert.match(about.text, /This platform/);
  assert.deepEqual(await toastSeen(page, 'Saved for the test'), { toast: '13.5px', words: '14.72px' });
  assert.deepEqual(problemsOf(page, before), []);
});
