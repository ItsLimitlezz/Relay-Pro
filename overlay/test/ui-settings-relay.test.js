// Settings through Relay Pro (src/ui/pages/settings.js, src/ui/through-relay.js): what Relay Pro's
// own settings do is not offered a second time. Users and Security are not tabs, and their old
// addresses say where those settings are, with the way there for an admin and "ask an
// administrator" for anyone else; Appearance has only what works under Relay Pro's header; About
// has the overlay addresses Security had. On the Studio's own port every tab is as it was. In a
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

test('through Relay Pro an admin has no Users and no Security tab; their addresses lead to Relay Pro\'s settings; Appearance has the density alone; About has the overlay addresses', opts, async (t) => {
  const relay = await relayPro(t, ADMIN, { header: true, env: { SKP_HOSTS: '192.168.1.50:4850', SKP_PUBLIC_URL: 'https://overlay.example.com' } });
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}${PREFIX}/#/settings`, { width: 1280, height: 900 });
  await page.waitFor('document.querySelector("header[data-pro-shell]:not([hidden])") && [...document.querySelectorAll("[data-view] section.card h2")].some((h) => h.textContent === "How these pages look")', 20000);

  // Appearance: the density, which works under Relay Pro's header. No theme, no accent, and no
  // name and logo of the installation (they are in the Studio's own header only).
  const look = await seen(page);
  assert.deepEqual(look.tabs, ['Appearance', 'Account', 'API tokens', 'Templates', 'Integrations', 'About']);
  assert.deepEqual(look.selected, ['Appearance']);
  assert.deepEqual(look.cards, ['How these pages look']);
  assert.deepEqual(look.buttons, ['Comfortable', 'Compact']);
  assert.equal(look.colour, false);
  assert.match(look.text, /Light or dark follows this device's setting\./);
  assert.doesNotMatch(look.text, /Theme|Accent colour|This installation/);

  // Users, at its old address: where people are managed now. Nothing to add or change here.
  const users = await at(page, 'users', 'Users');
  assert.deepEqual(users.tabs, look.tabs, 'no tab for it');
  assert.deepEqual(users.selected, [], 'and no other tab marked as the page');
  assert.deepEqual(users.cards, ['Users']);
  assert.match(users.text, /People are managed in Relay Pro's settings: who signs in, their roles, passwords and two-factor\./);
  assert.deepEqual(users.buttons, ['Open Users']);
  assert.deepEqual(users.links, ['/settings?tab=users']);
  assert.equal(users.forms, 0);
  assert.doesNotMatch(users.text, /Add a user|Set a new password|Turn off two-factor|Change role|Ask an administrator/);
  assert.equal(users.title, 'Overlay settings · Users · Relay Pro');

  // Security, at its old address: Relay Pro's Remote access and HTTPS, and none of its own words.
  const security = await at(page, 'security', 'Security');
  assert.deepEqual(security.tabs, look.tabs);
  assert.deepEqual(security.selected, []);
  assert.deepEqual(security.cards, ['Security']);
  assert.match(security.text, /Who can reach Relay Pro, and HTTPS, are set in Relay Pro's settings\./);
  assert.deepEqual(security.buttons, ['Open Remote access', 'Open HTTPS']);
  assert.deepEqual(security.links, ['/settings?tab=remote', '/settings?tab=https', '#/settings/about']);
  assert.doesNotMatch(security.text, /Nothing outside your network|npm start|SKP_EXPOSURE|How to change it|Ask an administrator/);

  // About, from there: the addresses OBS opens the overlays at, which only Security had.
  await page.eval('document.querySelector("[data-view] section.card a[href=\'#/settings/about\']").click()');
  await page.waitFor('location.hash === "#/settings/about" && [...document.querySelectorAll("[data-view] section.card h2")].some((h) => h.textContent === "Overlay addresses")', 20000);
  const about = await seen(page);
  assert.deepEqual(about.selected, ['About']);
  assert.deepEqual(about.cards, ['Health', 'Overlays and shows', 'Overlay addresses']);
  assert.match(about.text, /Overlays on your networkhttp:\/\/192\.168\.1\.50:4850/);
  assert.match(about.text, /Overlays on the internethttps:\/\/overlay\.example\.com\s*default for apps/);

  // A tab chosen from an address that has none is the page again.
  await at(page, 'users', 'Users');
  await page.eval('document.querySelector("#tab-account").click()');
  await page.waitFor('location.hash === "#/settings/account" && [...document.querySelectorAll("[data-view] section.card h2")].some((h) => h.textContent === "You")', 20000);
  assert.deepEqual((await seen(page)).selected, ['Account']);
  assert.deepEqual(page.problems, []);

  // The audit log is one list for all of it, in Relay Pro's settings.
  const audit = await at(page, 'audit', 'Audit log');
  assert.deepEqual(audit.cards, ['Audit log']);
  assert.ok(JSON.stringify(audit.links).includes('/settings?tab=audit'), JSON.stringify(audit.links));
});

test('through Relay Pro an operator is told to ask an administrator at both addresses: no link to Relay Pro\'s settings', opts, async (t) => {
  const relay = await relayPro(t, OPERATOR, { header: true });
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}${PREFIX}/#/settings/users`, { width: 1280, height: 900 });
  await page.waitFor('document.querySelector("header[data-pro-shell]:not([hidden])") && [...document.querySelectorAll("[data-view] section.card h2")].some((h) => h.textContent === "Users")', 20000);
  const users = await seen(page);
  assert.ok(!users.tabs.includes('Users') && !users.tabs.includes('Security'), users.tabs.join(' | '));
  assert.deepEqual(users.cards, ['Users']);
  assert.match(users.text, /People are managed in Relay Pro's settings: who signs in, their roles, passwords and two-factor\.Ask an administrator\./);
  assert.deepEqual(users.buttons, []);
  assert.deepEqual(users.links, []);

  const security = await at(page, 'security', 'Security');
  assert.deepEqual(security.cards, ['Security']);
  assert.match(security.text, /are set in Relay Pro's settings\.Ask an administrator\./);
  assert.deepEqual(security.buttons, []);
  assert.deepEqual(security.links, ['#/settings/about']);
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
