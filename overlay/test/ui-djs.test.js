// Saved DJs in a real browser: the page (add, a name already saved, a logo uploaded and picked,
// edit, delete), and what they are for: typing the name in a show's Lineup and in Acts tonight
// brings the logo, another name takes it off, and one picked by hand stays.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { startPlatform } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { mediaUrl } from '../src/media/library.js';
import { browserSkip, launchBrowser } from './cdp.js';
import { defer, FIXTURE_TEMPLATES, memoryLogger, tempDir, TESTBED } from './helpers.js';

const OWNER = { username: 'juan', password: 'correct horse battery staple' };
const opts = { skip: browserSkip, timeout: 120000 };
const LOGO = readFileSync(new URL('./fixtures/templates/takeover/assets/takeover-logo.png', import.meta.url));

async function start(t) {
  const root = tempDir(t);
  const config = loadConfig({ argv: ['--port', '0'], env: { SKP_DATA_DIR: path.join(root, 'data'), SKP_CONFIG_DIR: path.join(root, 'config') } });
  const platform = await startPlatform(config, { log: memoryLogger().log, scrypt: { N: 1024 }, templateDirs: [FIXTURE_TEMPLATES], media: { lowerPriority: false } });
  defer(t, () => platform.stop());
  await platform.auth.createOwner({ code: platform.auth.setupCode, ...OWNER }, { ip: '127.0.0.1' });
  const browser = await launchBrowser(t);
  const page = await browser.open(`${platform.url}/#/login`, { width: 1280, height: 900 });
  await page.waitFor('document.querySelector("input[name=username]")', 15000);
  assert.equal(await page.eval(`fetch('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(${JSON.stringify(OWNER)}) }).then((r) => r.status)`), 200);
  const before = page.problems.length;
  return { platform, page, problems: () => page.problems.slice(before).filter((p) => !p.startsWith('network:') && !/\[skp\] failed to load \/o\/[^/]+\/t\/[0-9a-f]+\/template\.css$/.test(p)) }; // the testbed has no template.css (sdk-browser.test.js)
}
const click = (page, selector, text) => page.eval(`(() => {
  const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((b) => b.textContent.trim() === ${JSON.stringify(text)} || b.getAttribute('aria-label') === ${JSON.stringify(text)});
  if (!el) throw new Error('nothing to click: ' + ${JSON.stringify(`${selector} ${text}`)});
  el.click();
})()`);
const type = (page, selector, text) => page.eval(`(() => {
  const el = document.querySelector(${JSON.stringify(selector)});
  if (!el) throw new Error('no box: ' + ${JSON.stringify(selector)});
  el.value = ${JSON.stringify(text)};
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
})()`);
const toastSeen = (page, text) => page.waitFor(`[...document.querySelectorAll(".toast span")].some((s) => s.textContent.includes(${JSON.stringify(text)}))`, 8000);
const DIALOG = 'dialog[open]';

test('the page: add, a name already saved, a logo uploaded there, edit, delete', opts, async (t) => {
  const { platform, page, problems } = await start(t);
  await page.goto(`${platform.url}/?in=1#/shows/djs`);
  await page.waitFor('document.querySelector("[data-view]").innerText.includes("No saved DJs yet")', 15000);
  await click(page, '[data-view] button', 'Add a DJ');
  await page.waitFor(`document.querySelector('${DIALOG} input[name=name]')`);
  await click(page, `${DIALOG} button`, 'Add DJ');
  await page.waitFor(`document.querySelector('${DIALOG}').innerText.includes('Give the DJ a name.')`);
  await type(page, `${DIALOG} input[name=name]`, 'Eddie Born Ready');
  // A logo chosen as from the file picker: it goes up, and shows before saving.
  await page.eval(`(() => {
    const bytes = Uint8Array.from(atob(${JSON.stringify(LOGO.toString('base64'))}), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], 'eddie.png', { type: 'image/png' }));
    const input = document.querySelector('${DIALOG} input[name=file]');
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await click(page, `${DIALOG} button`, 'Add DJ'); // at once: the upload is waited for
  await toastSeen(page, 'Saved Eddie Born Ready');
  const url = mediaUrl(platform.media.list()[0]);
  assert.deepEqual(platform.djs.list().map((d) => [d.name, d.logo]), [['Eddie Born Ready', url]]);
  await page.waitFor(`document.querySelector('[data-view] .card img')?.naturalWidth > 0`, 8000);

  await click(page, '[data-view] button', 'Add a DJ');
  await page.waitFor(`document.querySelector('${DIALOG} input[name=name]')`);
  await type(page, `${DIALOG} input[name=name]`, 'EDDIE born ready');
  await click(page, `${DIALOG} button`, 'Add DJ');
  await page.waitFor(`document.querySelector('${DIALOG}')?.innerText.includes('is already saved')`);
  await click(page, `${DIALOG} button`, 'Cancel');

  await click(page, '[data-view] button', 'Edit Eddie Born Ready');
  await page.waitFor(`document.querySelector('${DIALOG} select[name=logo]')`);
  assert.equal(await page.eval(`document.querySelector('${DIALOG} select[name=logo]').value`), url);
  await type(page, `${DIALOG} select[name=logo]`, '');
  await click(page, `${DIALOG} button`, 'Save');
  await page.waitFor('document.querySelector("[data-view] .card").innerText.includes("No logo")', 8000);
  assert.equal(platform.djs.list()[0].logo, undefined);

  await click(page, '[data-view] .card button', 'Delete…');
  await page.waitFor(`document.querySelector('${DIALOG}')?.textContent.includes('Delete Eddie Born Ready?')`);
  await click(page, `${DIALOG} button`, 'Delete');
  await page.waitFor('document.querySelector("[data-view]").innerText.includes("No saved DJs yet")', 8000);
  assert.deepEqual(platform.djs.list(), []);
  assert.deepEqual(problems(), []);
});

test('a saved DJ typed in the Lineup and in Acts tonight brings their logo; another name takes it off, one picked by hand stays', opts, async (t) => {
  const { platform, page, problems } = await start(t);
  const file = await platform.media.add(LOGO, { name: 'eddie.png' });
  const other = await platform.media.add(LOGO, { name: 'other.png' });
  const [url, byHand] = [mediaUrl(file), mediaUrl(other)];
  platform.djs.add({ name: 'Eddie Born Ready', logo: url });
  platform.overlays.create({ slug: 'tk', template: TESTBED, settings: {} });
  const show = platform.shows.create({ name: 'Saturday', overlays: ['tk'], date: '2030-10-19', timezone: 'America/Toronto', lineup: [{ time: '22:00', name: 'BIA' }] });

  await page.goto(`${platform.url}/?in=1#/shows/${show.id}?tab=lineup`);
  const NAME = '[data-view] fieldset input[data-field=name]';
  await page.waitFor(`document.querySelector('${NAME}')`, 15000);
  const logo = () => page.eval('[...document.querySelectorAll("[data-view] fieldset select")].find((s) => s.options[0].textContent.startsWith("No logo")).value');
  assert.equal(await page.eval(`document.querySelector('${NAME}').list.options[0].value`), 'Eddie Born Ready');
  await type(page, NAME, 'eddie born ready');
  assert.equal(await logo(), url);
  await type(page, NAME, 'Someone Else');
  assert.equal(await logo(), '');
  await type(page, '[data-view] fieldset select', byHand);
  await type(page, NAME, 'Eddie Born Ready');
  assert.equal(await logo(), byHand);
  // The DJ's own logo picked by hand stays too, even once the rows are drawn again.
  await type(page, '[data-view] fieldset select', url);
  await click(page, '[data-view] button', 'Sort by time');
  await type(page, NAME, 'Someone Else');
  assert.equal(await logo(), url);
  await type(page, NAME, 'Eddie Born Ready');
  await click(page, '[data-view] button', 'Save lineup');
  await toastSeen(page, 'Lineup saved');
  assert.deepEqual(platform.shows.get(show.id).lineup.map((s) => [s.name, s.logo]), [['Eddie Born Ready', url]]);

  // Acts tonight, on the overlay's page.
  platform.shows.update(show.id, { lineup: [{ time: '22:00', name: 'BIA' }, { time: '23:00', name: 'Guest', logo: byHand }] });
  await page.goto(`${platform.url}/?in=2#/overlays/tk`);
  const ACT = '[data-view] .acts-tonight .act-row input[data-field=name]';
  await page.waitFor(`document.querySelector('${ACT}')?.list?.options.length > 0`, 15000);
  await type(page, ACT, 'Eddie Born Ready');
  await type(page, `[data-view] .acts-tonight .act-row:last-child input[data-field=name]`, 'New Guest');
  await click(page, '[data-view] .acts-tonight button', 'Save acts');
  await toastSeen(page, 'Saved tonight\'s acts');
  assert.deepEqual(platform.shows.get(show.id).lineup.map((s) => [s.name, s.logo]), [['Eddie Born Ready', url], ['New Guest', byHand]]);
  assert.deepEqual(problems(), []);
});
