// Settings through Relay Pro (src/ui/pages/settings.js, src/ui/through-relay.js): what Relay Pro's
// own settings do is not offered a second time. There is one Settings page: the overlays' own
// settings are one of its tabs, under the same row, and the addresses their tabs had say where each
// thing is, with the way there for an admin and "ask an administrator" for anyone else. On the Studio's own port every tab is as it was. In a
// real browser, behind a stand-in for Relay at /studio/ (relay-stand-in.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { startPlatform } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { opensRelaySettings, RELAY_ACCOUNTS, relaySettings, throughRelay } from '../src/ui/through-relay.js';
import { browserSkip, launchBrowser } from './cdp.js';
import { defer, memoryLogger, tempDir } from './helpers.js';
import { ADMIN, OPERATOR, PREFIX, relayPro } from './relay-stand-in.js';

const opts = { skip: browserSkip, timeout: 180000 };
const OWNER = { username: 'juan', password: 'correct horse battery staple' };

// The page as it is drawn: its tabs, each card's heading, and what a person can read and press.
const seen = (page) => page.eval(`(() => {
  const view = document.querySelector('[data-view]');
  const shown = (el) => !el.closest('[hidden]');
  return {
    tabs: [...view.querySelectorAll('[role=tab]')].map((b) => b.textContent),
    selected: [...view.querySelectorAll('[role=tab][aria-selected=true]')].map((b) => b.textContent),
    cards: [...view.querySelectorAll('section.card')].filter(shown).map((c) => c.querySelector('h2')?.textContent),
    text: view.textContent,
    buttons: [...view.querySelectorAll('button:not([role=tab]), a.btn')].filter(shown).map((b) => b.textContent.trim()),
    links: [...view.querySelectorAll('section.card a[href]')].map((a) => a.getAttribute('href')),
    forms: view.querySelectorAll('form').length,
    colour: Boolean(view.querySelector('input[type=color]')),
    title: document.title,
  };
})()`);
// A tab's address, once the card with that heading is drawn.
const at = async (page, tab, heading) => {
  await page.eval(`location.hash = ${JSON.stringify(`#/settings/${tab}`)}`);
  await page.waitFor(`location.hash === ${JSON.stringify(`#/settings/${tab}`)} && [...document.querySelectorAll("[data-view] section.card h2")].some((h) => h.textContent === ${JSON.stringify(heading)})`, 20000);
  return seen(page);
};
const THEME = ['System', 'Light', 'Dark', 'Default'];

test('who came through Relay Pro: managed mode and a session through Relay, nothing else', () => {
  assert.equal(throughRelay({ managed: true, via: 'relay' }), true);
  assert.equal(throughRelay({ managed: true, via: 'session' }), false, 'the owner\'s break-glass sign-in on the Studio\'s own port');
  assert.equal(throughRelay({ via: 'session' }), false, 'CTD Overlay on its own');
  assert.equal(throughRelay({ via: 'relay' }), false);
  assert.equal(throughRelay(null), false);
  assert.equal(throughRelay(undefined), false);
  assert.deepEqual(['owner', 'admin', 'operator', 'viewer', undefined].map((role) => opensRelaySettings({ user: { role } })), [true, true, false, false, false]);
  assert.equal(opensRelaySettings(null), false);
  assert.equal(relaySettings('users'), '/settings?tab=users');
  assert.equal(RELAY_ACCOUNTS, '/accounts');
});

// Under Relay Pro's header: the row of tabs is Relay Pro's own, links to pages; everything about
// overlays is on one of them.
// The sections of the one Settings, in the list beside the page (src/ui/sections.js).
const row = (page) => page.eval(`[...document.querySelectorAll('.sections-settings > nav a')].map((a) => [a.textContent, a.getAttribute('href'), a.getAttribute('aria-current')])`);

test('through Relay Pro there is one Settings: its sections with Overlays marked, all of the overlays\' own settings on it, and the old addresses lead to what they had', opts, async (t) => {
  const relay = await relayPro(t, ADMIN, { header: true, env: { SKP_HOSTS: '192.168.1.50:4850', SKP_PUBLIC_URL: 'https://overlay.example.com' } });
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}${PREFIX}/#/settings`, { width: 1280, height: 900 });
  await page.waitFor('document.querySelector("header[data-pro-shell]:not([hidden])") && document.querySelector("[data-part=details] details") && document.querySelector("[data-part=integrations] section") && [...document.querySelectorAll("[data-view] section.card h2")].some((h) => h.textContent === "How the overlay pages look")', 20000);

  const all = await seen(page);
  assert.equal(await page.eval('document.querySelector("[data-view] h1").textContent'), 'Overlays');
  assert.equal(all.title, 'Settings · Overlays · Relay Pro');
  const sections = await row(page);
  assert.deepEqual(sections.filter(([, , current]) => current), [['Overlays', '#/settings', 'page']]);
  for (const one of [['Destinations', '/destinations', null], ['Connections', '#/connections', null], ['General', '/settings?tab=general', null], ['API', '/settings?tab=api', null], ['My account', '/profile', null]]) assert.deepEqual(sections.find(([label]) => label === one[0]), one);
  assert.equal(await page.eval('document.querySelectorAll(".sections-page nav.tabs").length'), 0, 'no row of tabs on the page itself');
  assert.deepEqual(all.tabs, [], 'no tabs of its own under them');
  // The addresses OBS opens the overlays at come first, and what is running is last, folded away.
  assert.equal(all.cards[0], 'Overlay addresses');
  assert.ok(all.cards.includes('The new-overlay list'), all.cards.join(' | '));
  assert.equal(all.cards.at(-1), 'Overlays and shows');
  assert.equal(await page.eval('document.querySelector("[data-part=details] details").open'), false);
  assert.match(all.text, /Overlays on your networkhttp:\/\/192\.168\.1\.50:4850/);
  assert.match(all.text, /Overlays on the internethttps:\/\/overlay\.example\.com\s*default for apps/);
  // The density alone: the theme, the accent and the installation's name are not for under this header.
  assert.ok(all.buttons.includes('Comfortable') && all.buttons.includes('Compact'));
  assert.equal(all.colour, false);
  assert.doesNotMatch(all.text, /Theme|Accent colour|This installation/);
  // Nor is what another tab has: the account, people, tokens (none was ever made here).
  for (const card of ['You', 'Your account', 'Users', 'Security', 'Audit log', 'API tokens', 'Health']) assert.ok(!all.cards.includes(card), card);

  // The plain chat page of before: its links are still in use, a new one is made from the template.
  assert.deepEqual(await page.eval('[...document.querySelectorAll("[data-part=basic-chat] a[href]")].map((a) => a.getAttribute("href"))'), ['#/templates/com.dprtmnt.chat', '/settings?tab=overlay']);

  // The old addresses of what is Relay Pro's own: where it is now, first on the page.
  const moved = async (tab, heading, links) => {
    const now = await at(page, tab, heading);
    assert.equal(now.cards[0], heading);
    assert.deepEqual(await page.eval(`[...document.querySelectorAll('[data-part=${tab}] a[href]')].map((a) => a.getAttribute('href'))`), links);
    assert.doesNotMatch(now.text, /Add a user|Set a new password|Turn off two-factor|Ask an administrator|SKP_EXPOSURE/);
  };
  await moved('users', 'Users', ['/settings?tab=users']);
  await moved('security', 'Security', ['/settings?tab=remote', '/settings?tab=https', '#/settings/about']);
  await moved('audit', 'Audit log', ['/settings?tab=audit']);
  await moved('account', 'Your account', ['/profile']);
  assert.ok((await at(page, 'tokens', 'API tokens')).links.includes('/settings?tab=api#api-tokens'));

  // The address of one of its parts: that part is in view, with the focus.
  await at(page, 'integrations', 'How the overlay pages look');
  await page.waitFor('document.activeElement?.dataset?.part === "integrations"', 20000);
  await page.waitFor('(() => { const r = document.querySelector("[data-part=integrations]").getBoundingClientRect(); return r.top >= 0 && r.top < innerHeight; })()', 5000);
  assert.deepEqual(page.problems, []);
});

test('through Relay Pro an operator has the overlays\' two sections and their own account, and is told to ask an administrator at the old addresses: no link to Relay Pro\'s settings', opts, async (t) => {
  const relay = await relayPro(t, OPERATOR, { header: true });
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}${PREFIX}/#/settings/users`, { width: 1280, height: 900 });
  await page.waitFor('document.querySelector("header[data-pro-shell]:not([hidden])") && [...document.querySelectorAll("[data-view] section.card h2")].some((h) => h.textContent === "Users")', 20000);
  assert.deepEqual((await row(page)).map(([label]) => label), ['Overlays', 'Connections', 'My account']);
  assert.match(await page.eval('document.querySelector("[data-part=users]").textContent'), /People are managed in Relay Pro's settings: who signs in, their roles, passwords and two-factor\.Ask an administrator\./);
  assert.equal(await page.eval('document.querySelector("[data-part=basic-chat]")'), null);
  await at(page, 'security', 'Security');
  assert.match(await page.eval('document.querySelector("[data-part=security]").textContent'), /are set in Relay Pro's settings\.Ask an administrator\./);
  const links = await page.eval('[...document.querySelectorAll("[data-view] a[href]")].map((a) => a.getAttribute("href"))');
  assert.deepEqual(links.filter((href) => href.startsWith('/settings')), []);
  assert.deepEqual(page.problems, []);
});

test('on the Studio\'s own port nothing changed: the Users and Security tabs, the theme and accent, the installation\'s name, and About without addresses', opts, async (t) => {
  const root = tempDir(t);
  const config = loadConfig({ argv: ['--port', '0'], env: { SKP_DATA_DIR: path.join(root, 'data'), SKP_CONFIG_DIR: path.join(root, 'config'), SKP_HOST: '127.0.0.1', SKP_EXPOSURE: 'lan', SKP_HOSTS: '192.168.1.50:4850' } });
  const platform = await startPlatform(config, { log: memoryLogger().log, scrypt: { N: 1024 } });
  defer(t, () => platform.stop());
  await platform.auth.createOwner({ code: platform.auth.setupCode, ...OWNER }, { ip: '127.0.0.1' });
  const browser = await launchBrowser(t);
  const page = await browser.open(`${platform.url}/#/login`, { width: 1280, height: 900 });
  await page.waitFor('document.querySelector("input[name=username]")', 15000);
  assert.equal(await page.eval(`fetch('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(${JSON.stringify(OWNER)}) }).then((r) => r.status)`), 200);
  const before = page.problems.length; // the sign-in page's own 401 for "who am I" is expected
  await page.goto(`${platform.url}/?signed=1#/settings/appearance`);
  await page.waitFor('[...document.querySelectorAll("[data-view] section.card h2")].some((h) => h.textContent === "This installation")', 20000);

  const look = await seen(page);
  assert.deepEqual(look.tabs, ['Appearance', 'Account', 'Users', 'API tokens', 'Templates', 'Integrations', 'Security', 'Audit log', 'About']);
  assert.deepEqual(look.cards, ['How the admin looks', 'This installation']);
  assert.deepEqual(THEME.filter((b) => !look.buttons.includes(b)), []);
  assert.equal(look.colour, true);
  assert.doesNotMatch(look.text, /Light or dark follows this device's setting/);

  const users = await at(page, 'users', 'Add a user');
  assert.deepEqual(users.selected, ['Users']);
  assert.deepEqual(users.cards, ['Users', 'Add a user']);
  assert.ok(users.buttons.includes('Add user'), users.buttons.join(' | '));
  assert.doesNotMatch(users.text, /People are managed in/);

  const security = await at(page, 'security', 'How to change it');
  assert.deepEqual(security.selected, ['Security']);
  assert.deepEqual(security.cards, ['Who can reach this platform', 'How to change it']);
  assert.match(security.text, /Nothing outside your network can\./);
  assert.match(security.text, /Overlays on your networkhttp:\/\/192\.168\.1\.50:4850/);
  assert.doesNotMatch(security.text, /are set in .+'s settings/);

  const about = await at(page, 'about', 'This platform');
  assert.deepEqual(about.cards, ['Health', 'This platform']);
  assert.deepEqual(page.problems.slice(before), []);
});
