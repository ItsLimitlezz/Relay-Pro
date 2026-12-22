// "Add to the Switcher" on an overlay's page (src/ui/switcher.js, src/ui/pages/overlays.js).
// In Relay Max the picture is put together on the server, so an overlay goes on stream with one
// click: the page asks Relay to add it and says what happened. It sends the overlay's id and
// nothing else: no URL, no key, no size. The URLs to copy stay, closed, for OBS on another
// computer. In Relay Pro the page is as it was ("Add to OBS", the URLs in the open) and asks
// Relay nothing.
// In a real browser, behind a stand-in for Relay at /studio/ (relay-stand-in.js) that also plays
// the two routes of Relay the button uses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readShell } from '../src/ui/pro-shell.js';
import { browserSkip, launchBrowser } from './cdp.js';
import { until } from './connector-helpers.js';
import { startFakeMultistream } from './fixtures/fake-multistream.mjs';
import { defer } from './helpers.js';
import { ADMIN, PREFIX, relayPro } from './relay-stand-in.js';

const opts = { skip: browserSkip, timeout: 180000 };
const CHAT = { id: 'com.dprtmnt.chat', version: '1.0.0' };
const ADD = '/api/system/video/overlays';
const CSRF = 'csrf-of-this-session-0001';

// Relay Max's answer for the header: its name, its word for the Switcher, the Switcher's page in
// the menu, and (while video and the Studio run) where overlays are added to it.
const maxShell = (offer) => (shell) => ({
  ...shell,
  brand: 'Relay Max',
  edition: 'max',
  words: { switcher: 'Switcher', video: 'video' },
  nav: [...shell.nav.slice(0, 6), { id: 'obs', label: 'Switcher', href: '/obs/' }, ...shell.nav.slice(6)],
  ...(offer ? { videoOverlays: { path: ADD } } : {}),
});

// Relay's two routes, played: the session's CSRF token, and the add, answered with what the test
// set in `relay.answer`. Every request to either is kept in `relay.asked`.
function relayRoutes(relay) {
  return (req, res, at, json) => {
    if (req.method === 'GET' && at === '/api/auth/me') {
      req.resume();
      relay.asked.push({ method: 'GET', url: req.url });
      json(res, 200, { user: { username: 'juan', role: 'admin' }, csrfToken: CSRF });
      return true;
    }
    if (!at.startsWith('/api/system/')) return false;
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      relay.asked.push({ method: req.method, url: req.url, csrf: req.headers['x-csrf-token'], type: req.headers['content-type'], cookie: req.headers.cookie, body });
      json(res, relay.answer.status, relay.answer.body);
    });
    return true;
  };
}

// The card as a person sees it.
const card = (page) => page.eval(`(() => {
  const view = document.querySelector('[data-view]');
  const el = view.querySelector('[data-switcher-card]');
  const said = el?.querySelector('[data-switcher-result]');
  const more = el?.querySelector(':scope > details');
  const button = el?.querySelector('[data-switcher-add]');
  return {
    headings: [...view.querySelectorAll('section.card > h2')].map((x) => x.textContent),
    button: button ? { text: button.textContent, primary: button.classList.contains('primary'), disabled: button.disabled } : null,
    links: el ? [...el.querySelectorAll('a[href]')].filter((a) => !a.closest('details')).map((a) => [a.textContent, a.getAttribute('href')]) : [],
    said: said ? { text: said.textContent, live: said.getAttribute('aria-live'), alert: Boolean(said.querySelector('[role=alert]')) } : null,
    more: more ? { summary: more.querySelector('summary').textContent, open: more.open, urls: [...more.querySelectorAll('.copy-field input')].map((i) => i.value), shown: more.querySelector('.copy-field input')?.checkVisibility() === true } : null,
    text: el?.textContent ?? '',
  };
})()`);
// The page's previews load the overlay's own page (/o/…), which this stand-in for Relay does not
// serve: those two 404s are its, not the page's.
const problems = (page) => page.problems.filter((p) => !/status of 404 \(Not Found\) \(http:\/\/127\.0\.0\.1:\d+\/o\/chat\?key=/.test(p));
const click = (page) => page.eval('document.querySelector("[data-switcher-add]").click()');
const saidSomething = 'document.querySelector("[data-switcher-result]")?.textContent && !document.querySelector("[data-switcher-add]").disabled';

test('where overlays are added is read from Relay Max\'s answer only, and only as a path of this origin', () => {
  const answer = { user: { username: 'juan', role: 'admin' }, nav: [{ id: 'dashboard', label: 'Dashboard', href: '/' }] };
  const max = { ...answer, brand: 'Relay Max', edition: 'max', words: { switcher: 'Switcher' } };
  assert.deepEqual(readShell({ ...max, videoOverlays: { path: ADD, more: 'x' } }).videoOverlays, { path: ADD });
  assert.equal(Object.hasOwn(readShell(max), 'videoOverlays'), false);
  // Relay Pro's answer is read as it always was, whatever it carries.
  assert.equal(Object.hasOwn(readShell({ ...answer, videoOverlays: { path: ADD } }), 'videoOverlays'), false);
  assert.equal(Object.hasOwn(readShell({ ...answer, edition: 'pro', videoOverlays: { path: ADD } }), 'videoOverlays'), false);
  // Never another site, and never something that isn't a path.
  for (const path of ['https://overlay.example.com/api', '//overlay.example.com/api', 'api/system', '/api\\x', '', 7, null]) {
    assert.equal(Object.hasOwn(readShell({ ...max, videoOverlays: { path } }), 'videoOverlays'), false, String(path));
  }
});

test('Relay Max: one button adds the overlay to the Switcher and says what happened; only the overlay\'s id is sent', opts, async (t) => {
  const state = { asked: [], answer: { status: 200, body: { result: 'added', scene: 'Live', source: 'Overlay: chat' } } };
  const relay = await relayPro(t, ADMIN, { header: true, env: { SKP_RELAY_EDITION: 'max' }, shell: maxShell(true), routes: relayRoutes(state) });
  const made = relay.platform.overlays.create({ slug: 'chat', template: CHAT, settings: {} });
  const id = made.id;
  const key = relay.platform.overlays.key('chat');
  assert.match(id, /^ovl_/);
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}${PREFIX}/#/overlays/chat`, { width: 1280, height: 900 });
  await page.waitFor('document.querySelector("header[data-pro-shell]:not([hidden])") && document.querySelector("[data-view] [data-switcher-add]")', 20000);

  const first = await card(page);
  assert.ok(first.headings.includes('Add to the Switcher'), JSON.stringify(first.headings));
  assert.ok(!first.headings.includes('Add to OBS'));
  assert.deepEqual(first.button, { text: 'Add to the Switcher', primary: true, disabled: false });
  assert.deepEqual(first.links, [['Choose a scene in the Switcher', `/obs/#add-overlay=${id}`]]);
  assert.deepEqual([first.said.text, first.said.live], ['', 'polite']);
  // The URLs to copy are still there, for an OBS somewhere else: closed, and named for what they are.
  assert.equal(first.more.summary, 'For OBS on another computer');
  assert.deepEqual([first.more.open, first.more.shown], [false, false]);
  assert.ok(first.more.urls.length > 0 && first.more.urls.every((u) => u.includes(`/o/chat?key=${key}`)), JSON.stringify(first.more.urls));
  // The words are Relay Max's: its Switcher, never a plugin or another product.
  const outside = first.text.slice(0, first.text.indexOf('For OBS on another computer'));
  assert.doesNotMatch(outside, /OBS|CTD|plugin|URL|SKP_/);
  assert.deepEqual(state.asked, [], 'nothing is asked of Relay until the button is pressed');

  // Pressed: Relay is asked to add this overlay, by its id, with the session's CSRF token.
  await click(page);
  await page.waitFor(saidSomething, 20000);
  const added = await card(page);
  assert.equal(added.said.text, 'Added to "Live" in the Switcher, on top. Open the Switcher');
  assert.equal(added.said.alert, false);
  assert.deepEqual(added.links, [['Choose a scene in the Switcher', `/obs/#add-overlay=${id}`], ['Open the Switcher', '/obs/']]);
  assert.deepEqual(state.asked.map((r) => [r.method, r.url]), [['GET', '/api/auth/me'], ['POST', `${ADD}/${id}/add`]]);
  const post = state.asked[1];
  assert.equal(post.csrf, CSRF);
  assert.match(post.type, /^application\/json/);
  assert.equal(post.body, '{}', 'no URL, no size, no scene, no settings: Relay\'s server reads them itself');
  assert.ok(!JSON.stringify(state.asked).includes(key), 'the overlay\'s key never leaves for Relay');
  assert.doesNotMatch(JSON.stringify(state.asked), /key=|\/o\/|127\.0\.0\.1:4848/);

  // Pressed again: nothing is added twice, and the page says so.
  state.answer = { status: 200, body: { result: 'already', scene: 'Live', source: 'Overlay: chat' } };
  await click(page);
  await page.waitFor(`${saidSomething} && /already/.test(document.querySelector("[data-switcher-result]").textContent)`, 20000);
  assert.equal((await card(page)).said.text, 'It is already in "Live" in the Switcher. Nothing was added. Open the Switcher');
  assert.deepEqual(problems(page), []);

  // Video is not running, or this person may not: Relay's own sentence, as a warning; nothing else changes.
  for (const [status, body] of [
    [503, { error: 'Video is not running.', code: 'obs_unavailable' }],
    [403, { error: 'Only administrators and operators can use the Switcher.', code: 'forbidden' }],
    [404, { error: 'There is no such overlay. It may have been deleted.', code: 'overlay_not_found' }],
  ]) {
    state.answer = { status, body };
    await click(page);
    await page.waitFor(`${saidSomething} && document.querySelector("[data-switcher-result] [role=alert]")`, 20000);
    const refused = await card(page);
    assert.deepEqual([refused.said.text, refused.said.alert], [body.error, true]);
    assert.deepEqual(refused.button, { text: 'Add to the Switcher', primary: true, disabled: false }, 'it can be pressed again');
  }
  // Signed out meanwhile, a page that is out of date, an answer that is none: said in the page's own words.
  for (const [status, body, words] of [
    [401, { error: 'Not signed in' }, 'You are signed out. Sign in again, then add it.'],
    [403, { error: 'Invalid CSRF token', code: 'csrf' }, 'This page is out of date. Reload it, then add it again.'],
    [200, { result: 'something else' }, 'The Switcher could not be reached. Check the connection and try again.'],
    [502, 'Bad gateway', 'The Switcher did not answer. Try again in a moment.'],
  ]) {
    state.answer = { status, body };
    await click(page);
    await page.waitFor(`${saidSomething} && document.querySelector("[data-switcher-result]").textContent === ${JSON.stringify(words)}`, 20000);
  }
  assert.ok(state.asked.filter((r) => r.method === 'POST').every((r) => r.url === `${ADD}/${id}/add` && r.body === '{}'));
});

test('Relay Max while video or the Studio is off there (Relay offers no adding), and Relay Pro: the URLs to copy are in the open, and Relay is asked nothing', opts, async (t) => {
  const browser = await launchBrowser(t);
  for (const [name, more] of [['Relay Max, not offered', { env: { SKP_RELAY_EDITION: 'max' }, shell: maxShell(false) }], ['Relay Pro', { env: { SKP_RELAY_EDITION: 'pro' } }], ['Relay Pro, with what only Relay Max says', { shell: (shell) => ({ ...shell, videoOverlays: { path: ADD } }) }]]) {
    const heading = name.startsWith('Relay Max') ? 'For OBS on another computer' : 'Add to OBS';
    const state = { asked: [], answer: { status: 200, body: { result: 'added', scene: 'Live', source: 'x' } } };
    const relay = await relayPro(t, ADMIN, { header: true, ...more, routes: relayRoutes(state) });
    relay.platform.overlays.create({ slug: 'chat', template: CHAT, settings: {} });
    const key = relay.platform.overlays.key('chat');
    const page = await browser.open(`${relay.url}${PREFIX}/#/overlays/chat`, { width: 1280, height: 900 });
    await page.waitFor('document.querySelector("header[data-pro-shell]:not([hidden])") && document.querySelector("[data-view] .copy-field input")', 20000);
    const seen = await page.eval(`(() => {
      const view = document.querySelector('[data-view]');
      const section = [...view.querySelectorAll('section.card')].find((s) => s.querySelector(':scope > h2')?.textContent === ${JSON.stringify(heading)});
      return {
        switcher: Boolean(view.querySelector('[data-switcher-card], [data-switcher-add]')),
        children: section ? [...section.children].map((c) => c.tagName + (c.className ? '.' + c.className : '')) : null,
        urls: section ? [...section.querySelectorAll(':scope > div > .copy-field input')].map((i) => [i.value, i.checkVisibility()]) : [],
        text: view.textContent,
      };
    })()`);
    assert.equal(seen.switcher, false, name);
    assert.ok(seen.children, `${name}: the "${heading}" card`);
    assert.equal(seen.children[0], 'H2', name);
    assert.ok(seen.urls.length > 0 && seen.urls.every(([u, shown]) => u.includes(`/o/chat?key=${key}`) && shown), `${name}: ${JSON.stringify(seen.urls)}`);
    assert.doesNotMatch(seen.text, heading === 'Add to OBS' ? /Add to the Switcher|For OBS on another computer/ : /Add to the Switcher|Add to OBS/, name);
    assert.deepEqual(state.asked, [], name);
    assert.deepEqual(problems(page), [], name);
    await page.close();
  }
});

// A tester's server: SKP_HOSTS names an address, but none on the local network. The connection to
// Relay (a pretend one here) shares the overlays all the same in Relay Max, and no page asks for
// SKP_HOSTS; in Relay Pro the same server says what it always said.
async function withRelayConnection(t, browser, more) {
  const ms = await startFakeMultistream();
  defer(t, () => ms.close());
  const relay = await relayPro(t, ADMIN, { header: true, ...more, env: { SKP_HOSTS: '203.0.113.10:4850', ...more.env } });
  relay.platform.overlays.create({ slug: 'chat', template: CHAT, settings: {}, connections: 'all' });
  const conn = relay.platform.connectors.create({ connector: 'ctd-multistream', name: 'Relay (pretend)', config: { baseUrl: `${ms.url}/api/v1` }, secrets: { token: ms.addToken({ profileId: 'p-dprtmnt' }) } });
  await until(() => relay.platform.connectors.get(conn.id).info?.hub?.status === 'shared', 10000, 'shared');
  const text = 'document.querySelector("[data-view]")?.innerText || ""';
  const page = await browser.open(`${relay.url}${PREFIX}/#/connections/${conn.id}`, { width: 1280, height: 900 });
  await page.waitFor(`document.querySelector("header[data-pro-shell]:not([hidden])") && /Shared with the/.test(${text})`, 20000);
  const connection = await page.eval(text);
  await page.eval('location.hash = "#/settings/about"');
  await page.waitFor(`/Overlays on your network|Overlay address for apps/.test(${text})`, 20000);
  const about = await page.eval(text);
  await page.close();
  return { connection, about };
}

test('with no address on the local network: Relay Max shares the overlays with its Switcher and asks for no SKP_HOSTS; Relay Pro says what it always said', opts, async (t) => {
  const browser = await launchBrowser(t);
  const max = await withRelayConnection(t, browser, { env: { SKP_RELAY_EDITION: 'max' }, shell: maxShell(true) });
  assert.match(max.connection, /Shared with the Switcher: 1 overlay \(2 canvases\)\./);
  assert.doesNotMatch(max.connection, /sees no overlay URLs|SKP_HOSTS|[Ss]hared with the OBS plugin/);
  assert.match(max.about, /Overlays on your network\s+Not set\. Only OBS on another computer needs it\./);
  assert.doesNotMatch(max.about, /SKP_HOSTS/);

  const pro = await withRelayConnection(t, browser, { env: { SKP_RELAY_EDITION: 'pro' } });
  assert.match(pro.connection, /Shared with the OBS plugin: 0 overlays\./);
  assert.match(pro.connection, /The OBS plugin sees no overlay URLs: SKP_HOSTS names no address on the local network/);
  assert.match(pro.about, /Overlay address for apps\s+SKP_HOSTS names no address on the local network/);
});

test('Relay Max\'s header says how video is on these pages too: the word Relay gave, a link for an admin; nothing without it', opts, async (t) => {
  const browser = await launchBrowser(t);
  const relay = await relayPro(t, ADMIN, { header: true, edition: 'max' });
  const base = { profiles: [{ id: 'default', name: 'Main', color: null, status: 'offline', startedAt: null, testMode: false }], pairings: [] };
  const page = await browser.open(`${relay.url}${PREFIX}/#/live`, { width: 1440, height: 900 });
  await page.waitFor('document.querySelector("header[data-pro-shell]:not([hidden]) a[data-pro-status]")', 20000);
  assert.equal(await page.eval('document.querySelector("[data-pro-video]") === null'), true);
  // The header asks again every 5 s, and when the tab shows again.
  const say = async (video, ready) => {
    relay.setStatus({ ...base, ...(video ? { video } : {}) });
    await page.eval('document.dispatchEvent(new Event("visibilitychange"))');
    await page.waitFor(ready, 20000);
  };
  const chip = () => page.eval('(() => { const c = document.querySelector("[data-pro-video]"); return { tag: c.tagName, href: c.getAttribute("href"), text: c.textContent, said: c.getAttribute("aria-label"), shown: c.checkVisibility(), next: Boolean(c.nextElementSibling.matches("[data-pro-status]")) }; })()');
  await say({ label: 'Running', tone: 'success', pulse: false, quiet: true, href: '/settings?tab=health' }, 'document.querySelector("[data-pro-video]")');
  assert.deepEqual(await chip(), { tag: 'A', href: '/settings?tab=health', text: 'VideoRunning', said: 'Video: Running', shown: true, next: true });
  await say({ label: 'Problem', tone: 'danger', pulse: false, quiet: false }, 'document.querySelector("span[data-pro-video]")');
  assert.deepEqual(await chip(), { tag: 'SPAN', href: null, text: 'VideoProblem', said: 'Video: Problem', shown: true, next: true });
  await say(undefined, '!document.querySelector("[data-pro-video]")');
});
