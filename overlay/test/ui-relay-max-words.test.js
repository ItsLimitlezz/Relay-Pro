// The Studio's words in the two editions of the one product (docs/relay-pro/ONE-APP.md).
//
// Relay Max puts the picture together itself, in the OBS inside it: a person using it has no OBS of
// their own, no plugin in it, no "CTD Relay" and no "CTD Overlay", and the product is Relay Max. So
// its pages never send them to one: every page of the Studio is walked here as Relay Max, and none of
// those words is on it, nor what is only said of an OBS on a person's own computer. Relay Pro's pages keep theirs (OBS is on the person's own computer), except that what
// feeds the overlays is Relay Pro itself, never "CTD Relay".
//
// In a real browser, behind a stand-in for Relay at /studio/ (relay-stand-in.js), with the
// built-in connection to a pretend Relay (fixtures/fake-multistream.mjs) whose OBS reports scenes.
//
// What a page writes from somewhere else (a template's description, a setting's help, an answer of
// the server) is written once for every edition: names.js inMaxWords() reads it in Relay Max's words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { anObsWord, inMaxWords, obsBrowserSource, obsName, obsNameCap, obsPlugin, obsWord, ownName, setRelayPro } from '../src/ui/names.js';
import { browserSkip, launchBrowser } from './cdp.js';
import { until } from './connector-helpers.js';
import { startFakeMultistream } from './fixtures/fake-multistream.mjs';
import { defer, tempDir, TESTBED } from './helpers.js';
import { ADMIN, PREFIX, relayPro } from './relay-stand-in.js';

const opts = { skip: browserSkip, timeout: 240000 };
const SHOW = { date: '2026-10-17', timezone: 'America/Toronto' };
const CLOCK = 'com.ctd.text-clock'; // a template that comes with the app: made by "CTD Overlay", for OBS 30 or newer

// Everything a person can read on the page: its words, closed parts included, and what a box, a
// button or a picture is called (placeholder, aria-label, title, alt).
const wordsOn = (page) => page.eval(`(() => {
  const view = document.querySelector('[data-view]').cloneNode(true);
  const named = [...view.querySelectorAll('[placeholder], [aria-label], [title], [alt]')].flatMap((el) => ['placeholder', 'aria-label', 'title', 'alt'].map((a) => el.getAttribute(a)).filter(Boolean));
  const over = [...document.querySelectorAll('dialog[open], .toast')].map((el) => el.textContent);
  return [view.textContent, ...named, ...over, document.title].join('\\n');
})()`);
const open = async (page, hash, ready = 'document.querySelector("[data-view] h1")') => {
  await page.eval(`location.hash = ${JSON.stringify(hash)}`);
  await page.waitFor(`location.hash === ${JSON.stringify(hash)} && !document.querySelector("[data-view] .loading") && (${ready})`, 20000);
  return wordsOn(page);
};
const hasH2 = (title) => `[...document.querySelectorAll("[data-view] h2")].some((h) => h.textContent === ${JSON.stringify(title)})`;

// The words Relay Max never shows. "OBS" is its word for the page the picture is put together in, a
// name with no article ("the OBS scene Live" is a scene of it); "OBS 30 or
// newer", "whose OBS" and the others are about one of the person's own.
const NEVER = [/CTD OBS/, /\bthe OBS\b(?! (?:page|scene)\b)/i, /\bSwitcher\b/, /\bOBS \d/, /\bwhose OBS\b/i, /\bSeveral OBS\b/, /\bNo OBS\b/, /running OBS\b/, /\bOBS (?:dock|browser source)/, /CTD Relay/, /CTD Overlay/, /Relay Pro/, /(?<!Go live in )\bthe Studio\b/, /\bdashboard\b/i, /\bAitum\b/, /\bplug-?ins?\b/i, /\(\d\d §/,
  /(?<![\d.])(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}(?![\d.])/];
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

// Every page of the Studio, as [where, its words]. Relay Max reads a template's description in its
// own words too; in Relay Pro it is its maker's own words, and is taken out before reading.
async function walk(relay, page, show, built, descriptions = true) {
  const templates = (await (await fetch(`${relay.url}${PREFIX}/api/v1/templates?limit=200`)).json()).items;
  const described = templates.map((t) => t.description).filter((d) => typeof d === 'string' && d);
  assert.ok(described.length >= 3, 'the templates that come with the app are listed');
  const own = (words) => (descriptions ? words : described.reduce((text, d) => text.replaceAll(d, ''), words));
  const pages = [['Live', await wordsOn(page)]];
  const go = async (where, hash, ready) => pages.push([where, await open(page, hash, ready)]);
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
  await go('Media', '#/media', '/Phone videos/.test(document.querySelector("[data-view]").textContent)');
  await go('Connections', '#/connections', 'document.querySelector("[data-view] article.card dl.kv")');
  await go('the built-in connection', `#/connections/${built.id}`, hasH2('What it feeds now'));
  await go('Settings, Overlays', '#/settings', '["about", "templates", "integrations", "appearance", "details"].every((id) => document.querySelector(`[data-part=${id}] section, [data-part=${id}] details`))');
  // The account, users, security and the audit log are Relay's here: each says where it went.
  for (const tab of ['account', 'users', 'security', 'audit']) await go(`Settings, ${tab}`, `#/settings/${tab}`, `document.querySelector("[data-part=${tab}] section")`);
  return new Map(pages.map(([where, words]) => [where, own(words)]));
}

test('the words for what shows the overlays: OBS on its own and in Relay Pro, the word Relay gave in Relay Max', () => {
  const all = () => [obsName(), obsNameCap(), obsWord(), anObsWord(), obsBrowserSource(), obsPlugin(), ownName()];
  const obs = ['OBS', 'OBS', 'OBS', 'an OBS', 'an OBS browser source', 'the CTD OBS plugin', 'CTD Overlay'];
  setRelayPro(false);
  assert.deepEqual(all(), obs, 'CTD Overlay on its own');
  setRelayPro(true, 'Relay Pro');
  assert.deepEqual(all(), [...obs.slice(0, -1), 'Relay Pro'], 'Relay Pro: OBS is on the person\'s own computer');
  setRelayPro(true, 'Relay Max', { switcher: 'OBS' });
  try {
    assert.deepEqual(all(), ['OBS', 'OBS', 'OBS', 'an OBS', 'a browser source in OBS', 'OBS', 'Relay Max']);
  } finally {
    setRelayPro(false);
  }
  // At the Studio's own address there is no header, so no word from Relay either: as on its own.
  setRelayPro(false, 'Relay Max', { switcher: 'OBS' });
  assert.deepEqual(all(), obs);
});

test('words written for every edition are read in Relay Max\'s, and left alone anywhere else', () => {
  const said = [
    ['The live viewer count, never shown as 0 (04 §4.12, H6).', 'The live viewer count, never shown as 0.'],
    ['a frame-accurate timecode from CTD Relay.', 'a frame-accurate timecode from Relay Max.'],
    ['Empty: the computer running OBS.', 'Empty: this server.'],
    ['Used to test the transport in OBS.', 'Used to test the transport in OBS.'],
    ['An OBS source that reloads meanwhile', 'An OBS source that reloads meanwhile'],
    ['Copy the URL again into the OBS browser source.', 'Copy the URL again into the browser source.'],
    ['sharing overlays with the OBS plugin', 'sharing overlays with OBS'],
    ['Several OBS feed this overlay (a, b)', 'Several profiles feed this overlay (a, b)'],
    ['OBS shows nothing', 'OBS shows nothing'],
    ['The CTD OBS plugin reads them', 'OBS reads them'],
    ['like (192.168.1.20, 192.168.1.0/24)', 'like (198.51.100.20, 198.51.100.0/24)'],
    ['Three lines (H and V), 5 (max)', 'Three lines (H and V), 5 (max)'],
  ];
  for (const [text] of said) assert.equal(inMaxWords(text), text, 'on its own');
  setRelayPro(true, 'Relay Pro');
  for (const [text] of said) assert.equal(inMaxWords(text), text, 'Relay Pro');
  setRelayPro(true, 'Relay Max', { switcher: 'OBS' });
  try {
    for (const [text, max] of said) assert.equal(inMaxWords(text), max);
    assert.equal(inMaxWords(undefined), undefined);
  } finally {
    setRelayPro(false);
  }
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

test('Relay Max: no page of the Studio says CTD OBS, CTD Relay, CTD Overlay or Relay Pro; the connection, OBS and the product are named', opts, async (t) => {
  const { relay, page, show, built } = await studio(t, 'max');
  const pages = await walk(relay, page, show, built);
  for (const [where, words] of pages) clean(words, where);
  // A stream is started in the Studio: the link says so and leads there, not to the Status page as the header's pill does.
  await open(page, '#/live', 'document.querySelector("[data-view] [data-go-live]:not([hidden])")');
  assert.deepEqual(await page.eval('(() => { const a = document.querySelector("[data-view] [data-go-live]"); return [a.textContent, a.getAttribute("href")]; })()'), ['Go live in the Studio', '/']);

  // What they say in its place.
  assert.equal(built.name, 'Relay Max (built in)');
  const connections = pages.get('Connections');
  assert.match(connections, /Your streams/, 'its own streams, not the product as something it connects to');
  assert.doesNotMatch(connections, /built in/);
  assert.match(connections, /What Relay Max is streaming feeds your overlays by itself/);
  assert.match(connections, /OBS scene \(landscape\)\s*BRB/);
  assert.match(connections, /Sending video\s*Yes/);
  assert.match(pages.get('Overlays'), /An overlay is a page OBS shows over your stream/);
  assert.match(pages.get('Templates'), /then use it to make an overlay you add to OBS\./);
  const template = pages.get('a template');
  assert.match(template, /Made by\s*Relay Max/);
  assert.doesNotMatch(template, /Works with/, 'no OBS of the person\'s own to need a version of');
  const overlay = pages.get('an overlay, Settings');
  assert.match(overlay, /Role in OBS/);
  assert.match(overlay, /so OBS can switch its sources between Relay Max profiles/);
  assert.match(overlay, /change this preview only, never OBS\./);
  assert.match(overlay, /Fed by/);
  const scenes = pages.get('an overlay, Scenes');
  assert.match(scenes, /Follow OBS/);
  assert.match(scenes, /Follow OBS scenes/);
  assert.match(pages.get('a show, Details'), /When the scene changes in OBS/);
  assert.equal(await page.eval('document.title.endsWith("Relay Max")'), true);

  // A link copied from the list: where to paste it.
  await open(page, '#/overlays', 'document.querySelector("[data-view] .card")');
  await page.eval('[...document.querySelectorAll("[data-view] button")].find((b) => /^Copy/.test(b.textContent.trim())).click()');
  await page.waitFor('document.querySelector(".toast, dialog[open]")', 20000);
  const copied = await wordsOn(page);
  clean(copied, 'copying an overlay\'s link');
  assert.match(copied, /paste it into a browser source in OBS\./);

  // What the server says itself: an answer's message, the test of the connection, the log's actor.
  const refused = await page.eval(`import(new URL('ui/api.js', document.baseURI)).then(({ request }) => request('DELETE', ${JSON.stringify(`/api/v1/connections/${built.id}`)}).then(() => null, (err) => ({ status: err.status, message: err.message })))`);
  assert.equal(refused.status, 409);
  assert.match(refused.message, /Relay Max \(built in\) is built into Relay Max and can't be deleted/);
  const connectors = { text: await (await fetch(`${relay.url}${PREFIX}/api/v1/connectors`)).text() };
  // The server knows the product's name, not which edition it is: where its words name the OBS
  // plugin, the page says OBS in Relay Max (connections.js inMaxWords), read above.
  clean(connectors.text.replace(/the (CTD )?OBS plugin/gi, '').replace(/\((\d\d §|H\d)[^)]*\)/g, ''), 'the connectors\' own words');
  assert.equal(JSON.parse(connectors.text).items.find((d) => d.id === 'ctd-multistream').name, 'Relay Max', 'its id is what it was; its name is the product\'s');
});

test('Relay Pro: the same pages keep their words about OBS, and what feeds the overlays is Relay Pro, never CTD Relay', opts, async (t) => {
  const { relay, page, show, built } = await studio(t, 'pro');
  const pages = await walk(relay, page, show, built, false);
  for (const [where, words] of pages) assert.doesNotMatch(words, /CTD Relay|Relay Max|Switcher/, where);

  assert.equal(built.name, 'Relay Pro (built in)');
  const connections = pages.get('Connections');
  assert.match(connections, /Your streams/);
  assert.doesNotMatch(connections, /built in/);
  assert.match(connections, /What Relay Pro is streaming feeds your overlays by itself/);
  assert.match(connections, /OBS scene \(landscape\)\s*BRB/);
  assert.match(connections, /OBS streaming\s*Yes/);
  assert.match(pages.get('Overlays'), /An overlay is a page OBS shows over your stream: a template with your settings, at its own URL\./);
  assert.match(pages.get('Templates'), /A template is a design for your stream\. Pick one, preview it with sample data, then use it to make an overlay you add to OBS\./);
  const template = pages.get('a template');
  assert.match(template, /Made by\s*Relay Pro/);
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
