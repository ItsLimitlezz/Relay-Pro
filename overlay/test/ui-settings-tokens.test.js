// Settings · API tokens through Relay Pro (src/ui/pages/settings.js tokensTab): in managed mode a
// token is made in Relay Pro's own settings, for the whole product. The Studio's tab says so, with
// the way there for an admin and "ask an administrator" for anyone else, makes none itself, and
// still lists the tokens made here before, to revoke. In a real browser, behind a stand-in for
// Relay at /studio/ (the part of ui-pro-shell.test.js's that signs who is asking).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { startPlatform } from '../src/app.js';
import { IDENTITY_HEADER } from '../src/auth/relay-identity.js';
import { loadConfig } from '../src/config.js';
import { browserSkip, launchBrowser } from './cdp.js';
import { defer, FIXTURE_TEMPLATES, memoryLogger, tempDir } from './helpers.js';

const PREFIX = '/studio';
const opts = { skip: browserSkip, timeout: 180000 };
const ADMIN = { uid: '6f1c3a2e-0000-4000-8000-000000000001', name: 'juan', role: 'admin', owner: true };
const OPERATOR = { uid: '6f1c3a2e-0000-4000-8000-000000000002', name: 'alex', role: 'operator', owner: false };

// Overlay in managed mode, and in front of it what Relay's proxy does: /studio/… goes on with the
// prefix taken off and the signed identity of the person signed in to Relay. Relay's own pages
// and its header's answer are not here (404): the Studio keeps its own header.
async function relayPro(t, who) {
  const root = tempDir(t);
  const secret = randomBytes(32);
  const file = path.join(root, 'relay-identity.key');
  writeFileSync(file, `${secret.toString('hex')}\n`, { mode: 0o600 });
  const config = loadConfig({
    argv: ['--port', '0'],
    env: {
      SKP_DATA_DIR: path.join(root, 'data'), SKP_CONFIG_DIR: path.join(root, 'config'), SKP_EXPOSURE: 'lan', SKP_HOST: '127.0.0.1',
      SKP_TRUST_PROXY: '127.0.0.1,::1', SKP_BASE_PATH: PREFIX, SKP_RELAY_IDENTITY_FILE: file,
    },
  });
  const platform = await startPlatform(config, { log: memoryLogger().log, scrypt: { N: 1024 }, templateDirs: [FIXTURE_TEMPLATES] });
  defer(t, () => platform.stop());
  const target = new URL(platform.url);
  const server = http.createServer((req, res) => {
    if (!req.url.startsWith(`${PREFIX}/`)) {
      req.resume();
      res.writeHead(404).end();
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
  return { platform, url, as: { kind: 'relay', user } };
}

// The tab as it is drawn: each card's heading, and what a person can read and press in it.
const tab = (page) => page.eval(`(() => {
  const panel = document.querySelector('[data-view]');
  const shown = (el) => !el.closest('[hidden]');
  return {
    cards: [...panel.querySelectorAll('section.card')].filter(shown).map((c) => c.querySelector('h2')?.textContent),
    text: panel.textContent,
    buttons: [...panel.querySelectorAll('button, a.btn')].filter(shown).map((b) => b.textContent.trim()),
    link: panel.querySelector('a.btn.primary')?.getAttribute('href') ?? null,
    tokens: [...panel.querySelectorAll('section.card ul.list > li')].filter(shown).length,
  };
})()`);
const open = async (t, relay) => {
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}${PREFIX}/#/settings/tokens`, { width: 1280, height: 900 });
  await page.waitFor('[...document.querySelectorAll("[data-view] section.card h2")].some((h) => h.textContent === "API tokens")', 20000);
  return page;
};
const click = (page, selector, text) => page.eval(`(() => {
  const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((b) => b.textContent.trim() === ${JSON.stringify(text)});
  if (!el) throw new Error('nothing to click: ' + ${JSON.stringify(`${selector} ${text}`)});
  el.click();
})()`);

test('through Relay Pro an admin is sent to Relay Pro\'s API settings; no token is made here, and an older one is still listed and can be revoked', opts, async (t) => {
  const relay = await relayPro(t, ADMIN);
  relay.platform.auth.tokens.create(relay.as, { name: 'Stream Deck', scopes: ['overlays:control'] });
  const page = await open(t, relay);
  const first = await tab(page);
  assert.deepEqual(first.cards, ['API tokens', 'Older tokens']);
  assert.match(first.text, /API tokens are made in .+'s settings, for the whole product: streams, chat, overlays and shows\./);
  assert.equal(first.link, '/settings?tab=api');
  assert.ok(first.buttons.includes('Open API settings'), first.buttons.join(' | '));
  assert.ok(!first.buttons.includes('New token'), first.buttons.join(' | '));
  assert.doesNotMatch(first.text, /New API token|Ask an administrator/);
  assert.match(first.text, /Made here before\. They keep working; revoke the ones you no longer use\./);
  assert.match(first.text, /Stream Deck/);
  assert.equal(first.tokens, 1);

  // Revoked: gone from the platform, and with none left the card of older tokens goes too.
  await click(page, '[data-view] [role=menuitem]', 'Revoke…');
  await page.waitFor('document.querySelector("dialog[open]")');
  await click(page, 'dialog[open] button', 'Revoke');
  await page.waitFor('[...document.querySelectorAll("[data-view] section.card")].some((c) => c.hidden)', 10000);
  assert.deepEqual(relay.platform.auth.tokens.list(relay.as), []);
  const after = await tab(page);
  assert.deepEqual(after.cards, ['API tokens']);
  assert.equal(after.link, '/settings?tab=api');
});

test('through Relay Pro an operator is told to ask an administrator: no link to Relay Pro\'s settings, no way to make a token', opts, async (t) => {
  const relay = await relayPro(t, OPERATOR);
  const page = await open(t, relay);
  const shown = await tab(page);
  assert.deepEqual(shown.cards, ['API tokens']);
  assert.match(shown.text, /for the whole product: streams, chat, overlays and shows\.Ask an administrator for one\./);
  assert.equal(shown.link, null);
  assert.deepEqual(shown.buttons.filter((b) => ['Open API settings', 'New token'].includes(b)), []);
});
