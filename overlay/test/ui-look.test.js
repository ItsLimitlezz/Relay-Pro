// The admin UI's look is Relay Pro's (src/ui/styles.css, README.md "The look"): Relay's tokens,
// Night by default and Paper when the system is light, Relay's buttons, cards and fields. On its
// own port a theme, an accent and a density chosen in Settings still apply, the system's faces
// stand in for Relay's, and nothing is asked of /fonts/. The tokens are compared with Relay's own
// stylesheet when this is Relay Pro's checkout (overlay/ beside relay/); the rest in a real browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startPlatform } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { browserSkip, launchBrowser } from './cdp.js';
import { defer, FIXTURE_TEMPLATES, memoryLogger, tempDir } from './helpers.js';

const OURS = fileURLToPath(new URL('../src/ui/styles.css', import.meta.url));
const RELAY_CSS = fileURLToPath(new URL('../../relay/web/src/styles.css', import.meta.url));
const OWNER = { username: 'juan', password: 'correct horse battery staple' };
const opts = { skip: browserSkip, timeout: 120000 };

// The custom properties a rule sets: { '--bg': '#04070c', … }. `from` is where to look for the
// selector; the rule is the first one with it after that.
function tokensOf(css, selector, from = 0) {
  const at = css.indexOf(`${selector} {`, from);
  assert.ok(at >= 0, `no rule ${selector}`);
  const body = css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at)).replace(/\/\*[\s\S]*?\*\//g, '');
  return Object.fromEntries([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim().replace(/\s+/g, ' ')]));
}

test('the tokens are Relay\'s: every colour, shadow and radius of its Night and Paper themes, the same here', { skip: existsSync(RELAY_CSS) ? false : 'Relay\'s stylesheet is not beside overlay/ (not Relay Pro\'s checkout)' }, () => {
  const [relay, ours] = [readFileSync(RELAY_CSS, 'utf8'), readFileSync(OURS, 'utf8')];
  const page = ours.slice(0, ours.indexOf('RELAY PRO HEADER: BEGIN')); // the header block has its own
  // What is Relay's alone: its faces (asked for only under its header), its header's sizes, the
  // ring (an outline here), a shadow it sets to none, and its session test mode.
  const notHere = /^--(font|mono|font-heading|font-display|bar-h|nav-h|topbar-h|footer-h|focus-ring|shadow-sm|test|test-fg|test-soft)$/;
  const same = (theirs, mine, what) => {
    const names = Object.keys(theirs).filter((n) => !notHere.test(n));
    assert.ok(names.length >= 10, `${what}: ${names.length} tokens read`);
    for (const n of names) assert.equal(mine[n], theirs[n], `${what}: ${n}`);
  };
  const night = tokensOf(page, ':root');
  same(tokensOf(relay, ':root'), night, 'Night');
  const paper = tokensOf(relay, ':root', relay.indexOf('@media (prefers-color-scheme: light)'));
  // Paper is written twice here: following the system, and chosen.
  const system = tokensOf(page, ':root:not([data-theme="dark"]), :root[data-header="pro"]');
  const chosen = tokensOf(page, ':root[data-theme="light"]:not([data-header="pro"])');
  same(paper, system, 'Paper, following the system');
  assert.deepEqual(chosen, system, 'Paper, chosen: the same as following the system');
  // A field's edge is one token in both: 3:1 on Night, the strong line on Paper.
  assert.equal(night['--input-border'], tokensOf(relay, ':root')['--input-border']);
  assert.equal(system['--input-border'], paper['--input-border']);
  assert.equal(system['--input-border'], paper['--border-strong']);
  // And Relay's fields are drawn with it, as the fields here are.
  assert.match(relay, /\.input,\s*\.select \{[^}]*border: 1px solid var\(--input-border\)/);
  assert.match(page, /select, textarea \{[^}]*border: 1px solid var\(--input-border\)/);
  // Relay's faces are named under its header only, with the same fallbacks after them.
  const faces = tokensOf(page, '\n:root[data-header="pro"]');
  const theirs = tokensOf(relay, ':root');
  for (const n of ['--font', '--mono', '--font-heading', '--font-display']) {
    assert.equal(faces[n], theirs[n], n);
    assert.doesNotMatch(night[n], /Space Mono|Space Grotesk|Chakra Petch/, `${n} on its own port`);
  }
});

async function open(t, { width = 1280, height = 900 } = {}) {
  const root = tempDir(t);
  const config = loadConfig({ argv: ['--port', '0'], env: { SKP_DATA_DIR: path.join(root, 'data'), SKP_CONFIG_DIR: path.join(root, 'config') } });
  const platform = await startPlatform(config, { log: memoryLogger().log, scrypt: { N: 1024 }, templateDirs: [FIXTURE_TEMPLATES] });
  defer(t, () => platform.stop());
  await platform.auth.createOwner({ code: platform.auth.setupCode, ...OWNER }, { ip: '127.0.0.1' });
  const browser = await launchBrowser(t);
  const page = await browser.open(`${platform.url}/#/login`, { width, height });
  await page.waitFor('document.querySelector("input[name=username]")', 15000);
  assert.equal(await page.eval(`fetch('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(${JSON.stringify(OWNER)}) }).then((r) => r.status)`), 200);
  const before = page.problems.length; // the sign-in page's own 401 for "who am I" is expected
  const go = async (route, ready = 'true') => {
    await page.goto(`${platform.url}/?at=${Date.now()}#${route}`);
    await page.waitFor(`!document.querySelector("[data-shell]").hidden && !document.querySelector("[data-view] > .loading") && document.querySelector("[data-view] h1") && (${ready})`, 15000);
  };
  const prefs = (body) => page.eval(`fetch('/api/v1/auth/session').then((r) => r.json()).then((s) => fetch('/api/v1/auth/preferences', { method: 'PUT', headers: { 'content-type': 'application/json', 'x-skp-csrf': s.csrf }, body: JSON.stringify(${JSON.stringify(body)}) })).then((r) => r.status)`);
  const scheme = (value) => page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
  return { platform, page, go, prefs, scheme, problems: () => page.problems.slice(before) };
}

// The colours and shapes of the parts of Settings → Appearance.
const LOOK = `(() => {
  const css = (el) => getComputedStyle(el);
  const view = document.querySelector('[data-view]');
  const primary = view.querySelector('.btn.primary');
  const plain = [...view.querySelectorAll('button.btn')].find((b) => b.getAttribute('aria-pressed') === 'false');
  const chosen = view.querySelector('button.btn[aria-pressed="true"]');
  const field = view.querySelector('input[type=text]');
  const card = view.querySelector('.card');
  const label = view.querySelector('.field > label');
  return {
    page: css(document.body).backgroundColor, ink: css(document.body).color, size: css(document.body).fontSize,
    face: css(document.body).fontFamily, title: [css(view.querySelector('h1')).textTransform, css(view.querySelector('h1')).fontSize],
    card: [css(card).backgroundColor, css(card).borderTopColor, css(card).borderTopLeftRadius, css(card).boxShadow],
    primary: [css(primary).backgroundColor, css(primary).color, css(primary).borderTopLeftRadius, css(primary).boxShadow, css(primary).textTransform, css(primary).fontWeight],
    plain: [css(plain).backgroundColor, css(plain).borderTopColor, css(plain).color],
    chosen: [css(chosen).backgroundColor, css(chosen).color, css(chosen).boxShadow],
    field: [css(field).backgroundColor, css(field).borderTopColor, css(field).borderTopLeftRadius],
    label: [css(label).textTransform, css(label).color],
    heights: [Math.round(plain.getBoundingClientRect().height), Math.round(field.getBoundingClientRect().height)],
  };
})()`;

test('on its own port: Night, or Paper when the system is light; Relay\'s buttons, cards and fields; the system\'s faces, nothing asked of /fonts/', opts, async (t) => {
  const { page, go, scheme, problems } = await open(t);
  await scheme('dark');
  await go('/settings/appearance', 'document.querySelector("[data-view] form input[type=text]")');
  const night = await page.eval(LOOK);
  assert.deepEqual([night.page, night.ink, night.size], ['rgb(4, 7, 12)', 'rgb(242, 251, 255)', '13.5px'], 'Night');
  assert.deepEqual(night.title, ['uppercase', '32px']);
  assert.deepEqual(night.card, ['rgb(8, 17, 26)', 'rgb(26, 33, 39)', '4px', 'none'], 'a card: a surface and a line, no blur');
  assert.deepEqual(night.primary, ['rgb(57, 231, 255)', 'rgb(4, 7, 12)', '0px', 'rgb(255, 0, 184) 4px 4px 0px 0px', 'uppercase', '700'], 'the main action: cyan, square, the magenta offset');
  assert.deepEqual(night.plain, ['rgb(11, 24, 33)', 'rgb(42, 53, 64)', 'rgb(242, 251, 255)']);
  assert.deepEqual(night.chosen, ['rgb(57, 231, 255)', 'rgb(4, 7, 12)', 'none'], 'the one chosen: the fill without the offset');
  assert.deepEqual(night.field, ['rgb(4, 7, 12)', 'rgb(86, 108, 120)', '4px']);
  assert.deepEqual(night.label, ['uppercase', 'rgb(139, 163, 175)']);
  assert.deepEqual(night.heights, [38, 42], 'Relay\'s control sizes: a button 38 px; a field 40 px at least, 42 with its line of text');
  // Relay's faces are Relay's files: not named here, so not asked for (a 404 would be a problem).
  assert.doesNotMatch(night.face, /Space Mono/);
  assert.match(night.face, /monospace/);
  assert.equal(await page.eval('performance.getEntriesByType("resource").some((r) => new URL(r.name).pathname.startsWith("/fonts/"))'), false, 'no request for a font');

  await scheme('light');
  await new Promise((r) => setTimeout(r, 250)); // a button's colours move over 80 ms
  const paper = await page.eval(LOOK);
  assert.deepEqual([paper.page, paper.ink], ['rgb(242, 251, 255)', 'rgb(4, 7, 12)'], 'Paper');
  assert.deepEqual(paper.card.slice(0, 2), ['rgb(255, 255, 255)', 'rgb(207, 219, 226)']);
  assert.deepEqual(paper.primary.slice(0, 2), ['rgb(57, 231, 255)', 'rgb(4, 7, 12)'], 'cyan keeps its fill');
  assert.deepEqual(paper.field.slice(0, 2), ['rgb(255, 255, 255)', 'rgb(120, 138, 149)']);
  assert.deepEqual(problems(), []);
});

test('on its own port a theme, an accent and a density chosen in Settings still apply; a finger gets 44 px', opts, async (t) => {
  const { page, go, prefs, scheme, problems } = await open(t);
  // Dark chosen on a light system: Night.
  await scheme('light');
  assert.equal(await prefs({ theme: 'dark', accent: '#ff8800', density: 'compact' }), 200);
  await go('/settings/appearance', 'document.documentElement.dataset.theme === "dark" && document.querySelector("[data-view] form input[type=text]")');
  const look = await page.eval(LOOK);
  assert.deepEqual([look.page, look.ink, look.size], ['rgb(4, 7, 12)', 'rgb(242, 251, 255)', '12.5px'], 'Night, compact');
  // The accent: its fill and a label that reads on it; the offset stays magenta.
  assert.deepEqual(look.primary.slice(0, 2), ['rgb(255, 136, 0)', 'rgb(0, 0, 0)']);
  assert.equal(look.primary[3], 'rgb(255, 0, 184) 4px 4px 0px 0px');
  assert.deepEqual(look.heights, [32, 42], 'compact: its buttons are shorter');
  assert.deepEqual(await page.eval('[document.documentElement.dataset.accent, document.documentElement.style.getPropertyValue("--accent-fg")]'), ['own', '#000000']);
  // Its hover shade comes from it, not from Relay's cyan.
  const hover = await page.eval('getComputedStyle(document.documentElement).getPropertyValue("--accent-hover")');
  assert.doesNotMatch(hover, /7aeeff|00d3f0/i);
  // Light chosen on a dark system: Paper; the accent given back: Relay's cyan again.
  await scheme('dark');
  assert.equal(await prefs({ theme: 'light', accent: null, density: 'comfortable' }), 200);
  await go('/settings/appearance', 'document.documentElement.dataset.theme === "light" && document.querySelector("[data-view] form input[type=text]")');
  const light = await page.eval(LOOK);
  assert.deepEqual([light.page, light.ink, light.size], ['rgb(242, 251, 255)', 'rgb(4, 7, 12)', '13.5px']);
  assert.equal(light.primary[0], 'rgb(57, 231, 255)');
  assert.deepEqual(await page.eval('[document.documentElement.dataset.accent ?? null, document.documentElement.style.getPropertyValue("--accent-fg")]'), [null, '']);
  // A narrow window (a phone held upright): every control a finger tall, compact or not.
  assert.equal(await prefs({ density: 'compact' }), 200);
  await page.resize(390, 844);
  await go('/settings/appearance', 'document.documentElement.dataset.density === "compact" && document.querySelector("[data-view] form input[type=text]")');
  assert.deepEqual((await page.eval(LOOK)).heights, [44, 44]);
  assert.deepEqual(problems(), []);
});
