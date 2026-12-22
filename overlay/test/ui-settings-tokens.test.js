// Settings · API tokens through Relay Pro (src/ui/pages/settings.js tokensTab): in managed mode a
// token is made in Relay Pro's own settings, for the whole product. The Studio's tab says so, with
// the way there for an admin and "ask an administrator" for anyone else, makes none itself, and
// still lists the tokens made here before, to revoke. In a real browser, behind a stand-in for
// Relay at /studio/ (relay-stand-in.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browserSkip, launchBrowser } from './cdp.js';
import { ADMIN, OPERATOR, PREFIX, relayPro } from './relay-stand-in.js';

const opts = { skip: browserSkip, timeout: 180000 };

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
  assert.equal(first.link, '/settings?tab=api#api-tokens');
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
  assert.equal(after.link, '/settings?tab=api#api-tokens');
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
