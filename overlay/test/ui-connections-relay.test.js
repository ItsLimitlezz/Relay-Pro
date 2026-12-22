// The Connections page through Relay Pro (src/ui/pages/connections.js, src/ui/through-relay.js):
// Twitch, Kick, YouTube and the rest are connected in Relay Pro, so the page says where (its
// Accounts page) in place of "Coming in later versions"; the connections it has stay; and setting
// up a connection to another server is folded away under "Connect another server", which stays as
// the person left it when the list is drawn again. On the Studio's own port the page is as it was.
// In a real browser, behind a stand-in for Relay at /studio/ (relay-stand-in.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { startPlatform } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { browserSkip, launchBrowser } from './cdp.js';
import { defer, memoryLogger, tempDir } from './helpers.js';
import { ADMIN, PREFIX, relayPro } from './relay-stand-in.js';

const opts = { skip: browserSkip, timeout: 180000 };
const OWNER = { username: 'juan', password: 'correct horse battery staple' };
// A connection to another server, off: listed with its status, and it asks nothing of anyone.
const OTHER = { connector: 'ctd-multistream', enabled: false, config: { baseUrl: 'http://192.0.2.10:8080/api/v1' } };

// The page as it is drawn: its headings, its connections, and what is under them.
const seen = (page) => page.eval(`(() => {
  const view = document.querySelector('[data-view]');
  const more = view.querySelector('details.more');
  return {
    headings: [...view.querySelectorAll('h2')].filter((x) => !x.closest('article')).map((x) => x.textContent),
    connections: [...view.querySelectorAll('article.card h2')].map((x) => x.textContent),
    text: view.textContent,
    links: [...view.querySelectorAll('p a[href]')].filter((a) => !a.closest('article, details')).map((a) => [a.textContent, a.getAttribute('href')]),
    more: more ? { summary: more.querySelector('summary').textContent, open: more.open, shown: more.querySelector('a.btn')?.checkVisibility() === true, setUp: [...more.querySelectorAll('a.btn')].map((a) => [a.textContent, a.getAttribute('href')]) } : null,
    setUpOutside: [...view.querySelectorAll('a.btn')].filter((a) => a.textContent === 'Set up' && !a.closest('details')).length,
  };
})()`);

test('through Relay Pro: the platforms are in Relay Pro\'s Accounts, nothing is "coming later", and another server is set up from a closed "Connect another server" that stays as it was left', opts, async (t) => {
  const relay = await relayPro(t, ADMIN, { header: true });
  relay.platform.connectors.create({ ...OTHER, name: 'Relay (NAS)' });
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}${PREFIX}/#/connections`, { width: 1280, height: 900 });
  await page.waitFor('document.querySelector("header[data-pro-shell]:not([hidden])") && document.querySelector("[data-view] article.card") && document.querySelector("[data-view] details.more")', 20000);

  const first = await seen(page);
  assert.deepEqual(first.connections, ['Relay (NAS)'], 'the connections it has stay');
  assert.deepEqual(first.headings, [], 'no "Add a connection", no "Coming in later versions"');
  assert.doesNotMatch(first.text, /Coming in later versions|Not available yet|Webhooks and custom hooks|Add a connection/);
  assert.match(first.text, /Twitch, Kick, YouTube and the other platforms are connected in Relay Pro, under Accounts\./);
  assert.deepEqual(first.links, [['Accounts', '/accounts']]);
  assert.doesNotMatch(first.text, /Ask an administrator/);
  // Closed until asked for; in it, what "Add a connection" had.
  assert.deepEqual(first.more, { summary: 'Connect another server', open: false, shown: false, setUp: [['Set up', '#/connections/new/ctd-multistream']] });
  assert.equal(first.setUpOutside, 0);

  // Opened, it stays open when the list is drawn again (here: another connection appears).
  await page.eval('document.querySelector("[data-view] details.more > summary").click()');
  const opened = await seen(page);
  assert.equal(opened.more.open, true);
  assert.equal(opened.more.shown, true);
  relay.platform.connectors.create({ ...OTHER, name: 'Relay (studio B)' });
  await page.waitFor('document.querySelectorAll("[data-view] article.card").length === 2', 20000);
  const after = await seen(page);
  assert.deepEqual(after.connections.sort(), ['Relay (NAS)', 'Relay (studio B)']);
  assert.equal(after.more.open, true, 'still open');
  assert.deepEqual(after.links, [['Accounts', '/accounts']]);

  // And its "Set up" is the same setup page as ever.
  await page.eval('document.querySelector("[data-view] details.more a.btn").click()');
  await page.waitFor('location.hash === "#/connections/new/ctd-multistream" && [...document.querySelectorAll("[data-view] button")].some((b) => b.textContent.trim() === "Connect")', 20000);
  assert.deepEqual(page.problems, []);
});

test('on the Studio\'s own port the Connections page is as it was: "Add a connection" in the open, and what later versions add', opts, async (t) => {
  const root = tempDir(t);
  const config = loadConfig({ argv: ['--port', '0'], env: { SKP_DATA_DIR: path.join(root, 'data'), SKP_CONFIG_DIR: path.join(root, 'config') } });
  const platform = await startPlatform(config, { log: memoryLogger().log, scrypt: { N: 1024 } });
  defer(t, () => platform.stop());
  await platform.auth.createOwner({ code: platform.auth.setupCode, ...OWNER }, { ip: '127.0.0.1' });
  platform.connectors.create({ ...OTHER, name: 'Relay (NAS)' });
  const browser = await launchBrowser(t);
  const page = await browser.open(`${platform.url}/#/login`, { width: 1280, height: 900 });
  await page.waitFor('document.querySelector("input[name=username]")', 15000);
  assert.equal(await page.eval(`fetch('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(${JSON.stringify(OWNER)}) }).then((r) => r.status)`), 200);
  const before = page.problems.length; // the sign-in page's own 401 for "who am I" is expected
  await page.goto(`${platform.url}/?signed=1#/connections`);
  await page.waitFor('document.querySelector("[data-view] article.card") && [...document.querySelectorAll("[data-view] h2")].some((h) => h.textContent === "Coming in later versions")', 20000);
  const shown = await seen(page);
  assert.deepEqual(shown.connections, ['Relay (NAS)']);
  assert.deepEqual(shown.headings, ['Add a connection', 'Coming in later versions']);
  assert.match(shown.text, /Twitch.*Kick.*YouTube.*Spotify.*OBS.*Webhooks and custom hooks/);
  assert.equal(shown.more, null);
  assert.equal(shown.setUpOutside, 1);
  assert.deepEqual(shown.links, []);
  assert.doesNotMatch(shown.text, /are connected in|Connect another server/);
  assert.deepEqual(page.problems.slice(before), []);
});
