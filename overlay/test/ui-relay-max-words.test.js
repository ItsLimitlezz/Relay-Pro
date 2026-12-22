// The Studio's words in the two editions of the one product (docs/relay-pro/ONE-APP.md).
//
// Relay Max puts the picture together itself, in the Switcher: a person using it has no OBS of
// their own, no "CTD Relay" and no "CTD Overlay", and the product is Relay Max. So its pages never
// send them to one: every page of the Studio is walked here as Relay Max, and none of those words
// is on it. Relay Pro's pages keep theirs (OBS is on the person's own computer), except that what
// feeds the overlays is Relay Pro itself, never "CTD Relay".
//
// In a real browser, behind a stand-in for Relay at /studio/ (relay-stand-in.js), with the
// built-in connection to a pretend Relay (fixtures/fake-multistream.mjs) whose OBS reports scenes.
//
// One part of the pages is not read here: the URLs to copy "For OBS on another computer", the one
// OBS a person using Relay Max may have.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { anObsWord, obsBrowserSource, obsName, obsNameCap, obsPlugin, obsWord, ownName, setRelayPro } from '../src/ui/names.js';
import { browserSkip, launchBrowser } from './cdp.js';
import { until } from './connector-helpers.js';
import { startFakeMultistream } from './fixtures/fake-multistream.mjs';
import { defer, tempDir, TESTBED } from './helpers.js';
import { ADMIN, PREFIX, relayPro } from './relay-stand-in.js';

const opts = { skip: browserSkip, timeout: 240000 };
const SHOW = { date: '2026-10-17', timezone: 'America/Toronto' };
const CLOCK = 'com.ctd.text-clock'; // a template that comes with the app: made by "CTD Overlay", for OBS 30 or newer

// Everything a person can read on the page: its words, and what a box, a button or a picture is
// called (placeholder, aria-label, title, alt). Without the parts that are not read here (above).
// whole: with those parts too (Relay Pro's pages, where they are as they always were).
const wordsOn = (page, whole = false) => page.eval(`(() => {
  const view = document.querySelector('[data-view]').cloneNode(true);
  if (!${whole}) for (const card of view.querySelectorAll('section.card')) if (/^For OBS on another computer$/.test(card.querySelector('h2')?.textContent || '')) card.remove();
  const shared = /SKP_PUBLIC_URL for OBS outside|Only OBS on another computer needs it/;
  if (!${whole}) for (const el of [...view.querySelectorAll('*')].reverse()) if (view.contains(el) && shared.test(el.textContent) && ![...el.children].some((c) => shared.test(c.textContent))) el.remove();
  const named = [...view.querySelectorAll('[placeholder], [aria-label], [title], [alt]')].flatMap((el) => ['placeholder', 'aria-label', 'title', 'alt'].map((a) => el.getAttribute(a)).filter(Boolean));
  const over = [...document.querySelectorAll('dialog[open], .toast')].map((el) => el.textContent);
  return [view.textContent, ...named, ...over, document.title].join('\\n');
})()`);
const open = async (page, hash, ready = 'document.querySelector("[data-view] h1")', whole = false) => {
  await page.eval(`location.hash = ${JSON.stringify(hash)}`);
  await page.waitFor(`location.hash === ${JSON.stringify(hash)} && !document.querySelector("[data-view] .loading") && (${ready})`, 20000);
  return wordsOn(page, whole);
};
const hasH2 = (title) => `[...document.querySelectorAll("[data-view] h2")].some((h) => h.textContent === ${JSON.stringify(title)})`;

// The words Relay Max never shows. "OBS" alone covers "OBS plugin", "OBS scenes", "paste into
// OBS", "Role in OBS", "Works with OBS 30 or newer" and the rest.
const NEVER = [/\bOBS\b/, /CTD Relay/, /CTD Overlay/, /Relay Pro/, /\bthe Studio\b/];
const clean = (words, where) => {
  for (const re of NEVER) {
    const at = words.search(re);
    assert.equal(at, -1, `${where} says ${re}: "…${words.slice(Math.max(0, at - 70), at + 50).replace(/\s+/g, ' ')}…"`);
  }
};

// The Studio behind Relay, with the built-in connection to a pretend Relay whose OBS has shown
// two scenes and is sending, an overlay outside a show and a show with two overlays.
async function studio(t, edition) {
  const ms = await startFakeMultistream();
  defer(t, () => ms.close());
  ms.obsScene({ canvas: 'landscape', scene: 'Live', sceneUuid: 'u-live', atMs: 1, emit: false });
  ms.obsOutput({ output: 'main', canvas: 'landscape', state: 'live', emit: false });
  const tokenFile = path.join(tempDir(t), 'relay-internal.token');
  writeFileSync(tokenFile, `${ms.addToken()}\n`, { mode: 0o600 });
  const relay = await relayPro(t, ADMIN, { header: true, edition, env: { SKP_RELAY_INTERNAL_URL: `${ms.url}/api/v1`, SKP_RELAY_INTERNAL_TOKEN_FILE: tokenFile } });
  const { platform } = relay;
  const built = () => platform.connectors.list().find((c) => c.source === 'relay-pro');
  await until(() => ['connected', 'degraded'].includes(built()?.health.status) && platform.bus.entriesOf('obs.scene.landscape').length === 1, 10000, 'the built-in connection is connected and OBS has a scene');
  const feed = `${built().id}/default`;
  for (const slug of ['room-h', 'room-v', 'solo']) platform.overlays.create({ slug, template: TESTBED, settings: {}, connections: [feed] });
  const show = platform.shows.create({ name: 'Miami', overlays: ['room-h', 'room-v'], ...SHOW }, { actor: 'test' });
  ms.obsScene({ canvas: 'landscape', scene: 'BRB', sceneUuid: 'u-brb', previous: 'Live', atMs: 2 });
  await until(() => platform.bus.entriesOf('obs.scene.landscape')[0]?.value.scene === 'BRB', 5000, 'BRB');
  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}${PREFIX}/#/live`, { width: 1440, height: 900 });
  await page.waitFor('document.querySelector("header[data-pro-shell]:not([hidden])") && document.querySelector("[data-view] h1") && !document.querySelector("[data-view] .loading")', 20000);
  return { relay, platform, page, show, built: built() };
}

// Every page of the Studio, as [where, its words]. A template's description is its maker's own
// words, as a connection's name is a person's: they are data, and are taken out before reading.
async function walk(relay, page, show, built, whole = false) {
  const max = built.name.includes('Relay Max');
  const templates = (await (await fetch(`${relay.url}${PREFIX}/api/v1/templates?limit=200`)).json()).items;
  const described = templates.map((t) => t.description).filter((d) => typeof d === 'string' && d);
  assert.ok(described.length >= 3, 'the templates that come with the app are listed');
  const own = (words) => described.reduce((text, d) => text.replaceAll(d, ''), words);
  const pages = [['Live', await wordsOn(page, whole)]];
  const go = async (where, hash, ready) => pages.push([where, await open(page, hash, ready, whole)]);
  await go('Shows', '#/shows');
  await go('a show, Details', `#/shows/${show.id}?tab=details`, 'document.querySelector("#follow-obs")');
  await go('a show, Lineup', `#/shows/${show.id}?tab=lineup`, 'document.querySelector("[data-view] [role=tablist]")');
  await go('Overlays', '#/overlays', 'document.querySelector("[data-view] .card")');
  await go('an overlay, Settings', '#/overlays/solo', 'document.querySelector("#role")');
  await go('an overlay, Scenes', '#/overlays/solo?tab=scenes', 'document.querySelector("#follow-obs")');
  await go('an overlay, Test', '#/overlays/solo?tab=test', 'document.querySelector("[data-view] [role=tablist]")');
  await go('an overlay, Version', '#/overlays/solo?tab=version', 'document.querySelector("[data-view] [role=tablist]")');
  await go('an overlay in a show', '#/overlays/room-h', 'document.querySelector("#role")');
  await go('Templates', '#/templates', 'document.querySelector("[data-view] .tpl-card, [data-view] .grid .card")');
  await go('a template', `#/templates/${CLOCK}`, hasH2('About'));
  await go('Media', '#/media');
  await go('Connections', '#/connections', 'document.querySelector("[data-view] article.card dl.kv")');
  await go('the built-in connection', `#/connections/${built.id}`, hasH2('What it feeds now'));
  // Relay Max: sections of its one Settings, with no tabs here (an account is Relay's page).
  const tab = max ? 'document.querySelector("[data-view] .sections-page h1")' : 'document.querySelector("[data-view] [role=tab]")';
  if (!max) await go('Overlay settings', '#/settings', tab);
  for (const id of ['appearance', ...(max ? [] : ['account']), 'tokens', 'templates', 'integrations', 'about']) {
    await go(`Overlay settings, ${id}`, `#/settings/${id}`, tab);
  }
  if (max) return new Map(pages.map(([where, words]) => [where, own(words)]));
  // Users, Security and the audit log are Relay's here: each says where it went.
  for (const tab of ['users', 'security', 'audit']) {
    await page.eval(`location.hash = ${JSON.stringify(`#/settings/${tab}`)}`);
    await new Promise((r) => setTimeout(r, 400));
    await page.waitFor('document.querySelector("[data-view] h1") && !document.querySelector("[data-view] .loading")', 20000);
    pages.push([`Overlay settings, ${tab}`, await wordsOn(page, whole)]);
  }
  return new Map(pages.map(([where, words]) => [where, own(words)]));
}

test('the words for what shows the overlays: OBS on its own and in Relay Pro, the Switcher in Relay Max', () => {
  const all = () => [obsName(), obsNameCap(), obsWord(), anObsWord(), obsBrowserSource(), obsPlugin(), ownName()];
  const obs = ['OBS', 'OBS', 'OBS', 'an OBS', 'an OBS browser source', 'the CTD OBS plugin', 'CTD Overlay'];
  setRelayPro(false);
  assert.deepEqual(all(), obs, 'CTD Overlay on its own');
  setRelayPro(true, 'Relay Pro');
  assert.deepEqual(all(), obs, 'Relay Pro: OBS is on the person\'s own computer');
  setRelayPro(true, 'Relay Max', { switcher: 'Switcher' });
  try {
    assert.deepEqual(all(), ['the Switcher', 'The Switcher', 'Switcher', 'a Switcher', 'a browser source in the Switcher', 'the Switcher', 'Relay Max']);
  } finally {
    setRelayPro(false);
  }
  // At the Studio's own address there is no header, so no Switcher's word either: as on its own.
  setRelayPro(false, 'Relay Max', { switcher: 'Switcher' });
  assert.deepEqual(all(), obs);
});

test('SKP_PRODUCT_NAME: short plain text, only together with Relay\'s own variables, and never a reason not to start', () => {
  const base = { SKP_DATA_DIR: '/srv/skp-test/data', SKP_CONFIG_DIR: '/srv/skp-test/config' };
  const load = (env) => loadConfig({ argv: [], env: { ...base, ...env }, platform: 'linux', home: '/home/x' });
  const managed = { SKP_RELAY_IDENTITY_FILE: '/srv/skp-test/config/relay-identity.key', SKP_TRUST_PROXY: '127.0.0.1' };
  assert.equal(load(managed).productName, undefined, 'without it: the words as they were');
  assert.equal(load({ ...managed, SKP_PRODUCT_NAME: 'Relay Max' }).productName, 'Relay Max');
  assert.equal(load({ ...managed, SKP_PRODUCT_NAME: '  Relay Pro ' }).productName, 'Relay Pro');
  for (const bad of ['<b>Relay</b>', 'Relay\nMax', 'Relay  Max', 'R', 'x'.repeat(41), 'Relay "Max"', 'Relay Max.', '${name}', '9 Relay']) {
    const config = load({ ...managed, SKP_PRODUCT_NAME: bad });
    assert.equal(config.productName, undefined, `"${bad}" is not taken`);
    assert.ok(config.warnings.some((w) => /SKP_PRODUCT_NAME isn't a product name/.test(w)), 'and it is said');
    if (bad.length > 4) assert.ok(!config.warnings.some((w) => w.includes(bad)), 'without repeating it');
  }
  // CTD Overlay on its own keeps its words whatever the variable says.
  const alone = load({ SKP_PRODUCT_NAME: 'Relay Max' });
  assert.equal(alone.productName, undefined);
  assert.ok(alone.warnings.some((w) => /SKP_PRODUCT_NAME is only for a platform that Relay runs/.test(w)));
});

test('Relay Max: no page of the Studio says OBS, CTD Relay, CTD Overlay or Relay Pro; the connection, the Switcher and the product are named', opts, async (t) => {
  const { relay, page, show, built } = await studio(t, 'max');
  const pages = await walk(relay, page, show, built);
  for (const [where, words] of pages) clean(words, where);

  // What they say in its place.
  assert.equal(built.name, 'Relay Max (built in)');
  const connections = pages.get('Connections');
  assert.match(connections, /Relay Max \(built in\)/);
  assert.match(connections, /Relay Max · feeds chat, alerts, viewer count, live status, scenes, now playing/);
  assert.match(connections, /Switcher scene \(landscape\)\s*BRB/);
  assert.match(connections, /Sending video\s*Yes/);
  assert.match(pages.get('Overlays'), /An overlay is a page the Switcher shows over your stream/);
  assert.match(pages.get('Templates'), /then use it to make an overlay you add to the Switcher\./);
  const template = pages.get('a template');
  assert.match(template, /Made by\s*Relay Max/);
  assert.doesNotMatch(template, /Works with/, 'no OBS of the person\'s own to need a version of');
  const overlay = pages.get('an overlay, Settings');
  assert.match(overlay, /Role in the Switcher/);
  assert.match(overlay, /so the Switcher can switch its sources between Relay Max profiles/);
  assert.match(overlay, /change this preview only, never the Switcher\./);
  assert.match(overlay, /Fed by/);
  const scenes = pages.get('an overlay, Scenes');
  assert.match(scenes, /Follow the Switcher/);
  assert.match(scenes, /Follow Switcher scenes/);
  assert.match(pages.get('a show, Details'), /When the scene changes in the Switcher/);
  assert.equal(await page.eval('document.title.endsWith("Relay Max")'), true);

  // A link copied from the list: where to paste it.
  await open(page, '#/overlays', 'document.querySelector("[data-view] .card")');
  await page.eval('[...document.querySelectorAll("[data-view] button")].find((b) => /^Copy/.test(b.textContent.trim())).click()');
  await page.waitFor('document.querySelector(".toast, dialog[open]")', 20000);
  const copied = await wordsOn(page);
  clean(copied, 'copying an overlay\'s link');
  assert.match(copied, /paste it into a browser source in the Switcher\./);

  // What the server says itself: an answer's message, the test of the connection, the log's actor.
  const refused = await page.eval(`import(new URL('ui/api.js', document.baseURI)).then(({ request }) => request('DELETE', ${JSON.stringify(`/api/v1/connections/${built.id}`)}).then(() => null, (err) => ({ status: err.status, message: err.message })))`);
  assert.equal(refused.status, 409);
  assert.match(refused.message, /Relay Max \(built in\) is built into Relay Max and can't be deleted/);
  const connectors = { text: await (await fetch(`${relay.url}${PREFIX}/api/v1/connectors`)).text() };
  // The server knows the product's name, not which edition it is: where its words name the OBS
  // plugin, the page says the Switcher in Relay Max (connections.js inMaxWords), read above.
  clean(connectors.text.replace(/the (CTD )?OBS plugin/gi, ''), 'the connectors\' own words');
  assert.equal(JSON.parse(connectors.text).items.find((d) => d.id === 'ctd-multistream').name, 'Relay Max', 'its id is what it was; its name is the product\'s');
});

test('Relay Pro: the same pages keep their words about OBS, and what feeds the overlays is Relay Pro, never CTD Relay', opts, async (t) => {
  const { relay, page, show, built } = await studio(t, 'pro');
  const pages = await walk(relay, page, show, built, true);
  for (const [where, words] of pages) assert.doesNotMatch(words, /CTD Relay|Relay Max|Switcher/, where);

  assert.equal(built.name, 'Relay Pro (built in)');
  const connections = pages.get('Connections');
  assert.match(connections, /Relay Pro · feeds chat, alerts, viewer count, live status, obs scenes, now playing/);
  assert.match(connections, /OBS scene \(landscape\)\s*BRB/);
  assert.match(connections, /OBS streaming\s*Yes/);
  assert.match(pages.get('Overlays'), /An overlay is a page OBS shows over your stream: a template with your settings, at its own URL\./);
  assert.match(pages.get('Templates'), /A template is a design for your stream\. Pick one, preview it with sample data, then use it to make an overlay you add to OBS\./);
  const template = pages.get('a template');
  assert.match(template, /Made by\s*CTD Overlay/);
  assert.match(template, /Works with\s*OBS 30 or newer/);
  const overlay = pages.get('an overlay, Settings');
  assert.match(overlay, /Role in OBS/);
  assert.match(overlay, /so the CTD OBS plugin can switch its sources between Relay Pro profiles/);
  assert.match(overlay, /The scene and sample data change this preview only, never OBS\./);
  const scenes = pages.get('an overlay, Scenes');
  assert.match(scenes, /Follow OBS/);
  assert.match(scenes, /Follow OBS scenes/);
  assert.match(scenes, /Whose OBS/);
  assert.match(pages.get('a show, Details'), /When the scene changes in OBS, this show takes the scene you pick for it, so you switch once, in OBS\. It needs the CTD OBS plugin sending its scenes through Relay Pro\./);
  assert.match(pages.get('Media'), /Phone videos \(\.MOV, HEVC\)/);

  await open(page, '#/overlays', 'document.querySelector("[data-view] .card")');
  await page.eval('[...document.querySelectorAll("[data-view] button")].find((b) => /^Copy/.test(b.textContent.trim())).click()');
  await page.waitFor('document.querySelector(".toast, dialog[open]")', 20000);
  assert.match(await wordsOn(page), /paste it into an OBS browser source\./);
});
