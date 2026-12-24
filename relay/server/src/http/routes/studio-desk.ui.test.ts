// Relay Max: the Studio's page in Chromium (web/src/pages/StudioDeskPage.tsx), over Relay's own
// routes, its real /obs/ proxy, an engine played by FakeObs (studio/desk-test-helpers.ts) and a small
// page in the place of the Switcher's own.
// The full Switcher: it fills the window under the slim bar, nothing scrolls, it has no header of its
// own whether its build knows ?embed=1 or not, its links leave the frame, the dock beside it takes
// room and never covers it, and what a person chose is remembered for them.
// The simple view: a show is made ready and run with nothing but this page. What it holds on the
// way: nothing scrolls sideways, a finger can press everything on a phone (44 px), the keyboard's
// focus is never lost, the engine is not named, and the page throws no error.
// DESK_SHOTS_DIR=<folder> saves screenshots. Skipped with CI_NO_BROWSER=1.

import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_COOKIE } from '../../../../shared/api.js';
import { SWITCHER } from '../../../../shared/words.js';
import { guestFeedsOf } from '../../api/guest-feeds.js';
import { FakeObs } from '../../api/obs-fake/test-helpers.js';
import { loadConfig } from '../../config.js';
import { closeAppDatabase, createServices } from '../../main.js';
import type { AppServices } from '../../services.js';
import { FakeEngine } from '../../studio/desk-test-helpers.js';
import { bindObs } from '../../studio/obs.js';
import { startTestObs, type TestObs } from '../../studio/obs-test-helpers.js';
import { buildApp } from '../app.js';
import { bundleWebUi, forbiddenOn } from './web-ui-test-helpers.js';

const SHOTS = process.env.DESK_SHOTS_DIR ?? '';
/** The page reads the state once a second. */
const soon = <T>(read: () => T | Promise<T>) => expect.poll(read, { timeout: 8000 });

/** The Switcher's page as its server sends it (headers and the names of its parts are the real ones'). An older build draws Relay's header whatever it is asked. `opens`: as the real one does, as the page it is on its own; 'marked': and its server wrote into it that Relay runs it. */
function switcherPage(knowsEmbed: boolean, url: string, opens: boolean | 'marked'): string {
  const embedded = knowsEmbed && new URL(url, 'http://x').searchParams.get('embed') === '1';
  const header = embedded ? '' : '<header class="pro-topbar">Relay Max menu</header>';
  const footer = embedded ? '' : '<footer class="pro-app-footer">version</footer>';
  return `<!doctype html><html${opens === 'marked' ? ' data-by-relay' : opens ? '' : ' class="supervised relay-shell"'}><head><meta charset="utf-8"><title>${SWITCHER}</title><link rel="stylesheet" href="look.css"></head><body>${header}${opens ? '<main id="signin"><h1>Its own sign-in</h1></main>' : ''}<div class="app"><a href="/library">Library</a> <a href="/obs/?embed=1#mixer">Mixer</a> <button id="make">Make an overlay</button></div>${footer}<script src="page.js"></script></body></html>`;
}
const LOOK = `body{margin:0;background:#123;color:#fff}html{--pro-topbar-h:0px}html.relay-shell{--pro-topbar-h:96px}.pro-topbar{height:var(--pro-topbar-h)}.pro-app-footer{height:60px}.app{height:calc(100dvh - var(--pro-topbar-h));background:#1d5c63}`;
/** The real page opens with a sign-in of its own, asks its server whether Relay runs it (once; a marked one again after 2 s until it is told), and then has the video, or says that it waits for it. */
const OPEN = `const ask = () => fetch('config.json').then((r) => (r.ok ? r.json() : null)).then((c) => {
  if (!c && 'byRelay' in document.documentElement.dataset) setTimeout(ask, 2000);
  if (!c?.supervised) return;
  document.documentElement.classList.add('supervised', 'relay-shell');
  document.querySelector('#signin h1').textContent = 'Waiting for video…';
  if (c.video) { document.getElementById('signin').hidden = true; document.body.classList.add('signed-in'); }
});
if (document.getElementById('signin')) ask();
`;
const SCRIPT = `document.getElementById('make').onclick = () => location.assign('/recordings'); document.documentElement.dataset.hash = location.hash;`;

describe.skipIf(!!process.env.CI_NO_BROWSER)('Relay Max, the Studio (Chromium)', () => {
  let dir: string;
  let services: AppServices;
  let app: FastifyInstance;
  let child: TestObs;
  let fake: FakeObs;
  let engine: FakeEngine;
  let browser: Browser;
  let base: string;
  let slot: string;
  let page: Page;
  let errors: string[];
  let token: string;
  let userId: string;
  let web: http.Server;
  let knowsEmbed = true;
  let opens: boolean | 'marked' = false;
  let loads = 0;
  /** The page's questions whether Relay runs it, each waiting for its answer. */
  let asked: http.ServerResponse[] = [];

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-desk-ui-'));
    const webDir = path.join(dir, 'web');
    await bundleWebUi(webDir);
    web = http.createServer((req, res) => {
      const at = new URL(req.url!, 'http://x').pathname;
      if (at === '/config.json') return void asked.push(res);
      if (at === '/') loads += 1;
      const [type, body] = at === '/look.css' ? ['text/css', LOOK] : at === '/page.js' ? ['text/javascript', SCRIPT + OPEN] : ['text/html; charset=utf-8', switcherPage(knowsEmbed, req.url!, opens)];
      res.writeHead(200, { 'content-type': type, 'content-security-policy': "default-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; style-src 'self'; script-src 'self'; frame-ancestors 'self'" });
      res.end(body);
    });
    await new Promise<void>((r) => web.listen(0, '127.0.0.1', r));
    fake = new FakeObs('engine', null);
    await fake.ready();
    vi.stubEnv('WEB_DIR', webDir);
    vi.stubEnv('STUDIO', 'off');
    vi.stubEnv('RELAY_PRO_OBS', '');
    const dataDir = path.join(dir, 'data');
    services = await createServices(loadConfig({ DATA_DIR: dataDir, TLS_MODE: 'off', LOG_LEVEL: 'fatal', RELAY_EDITION: 'max' }));
    await services.orchestrators.init();
    child = await startTestObs({ dataDir, webPort: (web.address() as AddressInfo).port, wsPort: fake.port, users: () => services.repos.users.list(), restartMs: 6000 });
    bindObs(services, child.obs);
    fake.password = child.obs.wsPassword();
    app = await buildApp(services, null);
    base = await app.listen({ host: '127.0.0.1', port: 0 });
    slot = (await guestFeedsOf(services)!.create('default', 'Stage camera')).slot;
    const user = services.repos.users.create({ username: 'desk-admin', passwordHash: 'x', role: 'admin' });
    userId = user.id;
    token = services.repos.authSessions.create(user.id, { ip: null, userAgent: null }).token;
    browser = await chromium.launch();
    if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  }, 120_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await browser?.close();
    await app?.close();
    await child?.obs.stop();
    web?.closeAllConnections();
    web?.close();
    await fake?.close();
    await services?.orchestrators.shutdown();
    if (services) closeAppDatabase(services);
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }, 120_000);

  beforeEach(() => {
    engine = new FakeEngine(fake);
    knowsEmbed = true;
    opens = false;
    loads = 0;
    asked = [];
    errors = [];
  });
  afterEach(async () => {
    await page?.context().close();
  });

  async function open(viewport: { width: number; height: number }, prefs: Record<string, unknown> | null = null, clock = false): Promise<void> {
    // A picture a person can tell from black in the screenshots.
    const context = await browser.newContext({ viewport, colorScheme: 'dark', hasTouch: viewport.width < 600 });
    await context.addCookies([{ name: SESSION_COOKIE, value: token, url: base }]);
    if (prefs) await context.addInitScript(`localStorage.getItem('relaypro.desk.${userId}') ?? localStorage.setItem('relaypro.desk.${userId}', ${JSON.stringify(JSON.stringify(prefs))})`);
    if (clock) await context.clock.install();
    page = await context.newPage();
    page.on('pageerror', (err) => errors.push(err.message));
    if (!engine.picture.includes('real')) {
      const data = await page.evaluate<string>(`(() => { const c = document.createElement('canvas'); c.width = 320; c.height = 180; const g = c.getContext('2d'); g.fillStyle = '#1d5c63'; g.fillRect(0, 0, 320, 180); g.fillStyle = '#e8c07d'; g.beginPath(); g.arc(160, 90, 50, 0, 7); g.fill(); return c.toDataURL('image/jpeg'); })()`);
      engine.picture = data.replace('image/jpeg', 'image/jpg');
    }
    engine.say('SceneListChanged'); // Relay may still be connected from the test before: this is another engine
    await page.goto(base);
    await page.getByTestId('studio-desk').waitFor();
  }
  /** What the page must hold wherever it is; and its picture. */
  async function at(where: string): Promise<void> {
    expect([where, errors]).toEqual([where, []]);
    expect([where, await page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')]).toEqual([where, true]);
    expect([where, await forbiddenOn(page)]).toEqual([where, []]);
    expect([where, (await page.locator('body').innerText()).match(/_source/)?.[0] ?? null]).toEqual([where, null]);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `desk-${where}.png`), fullPage: true });
  }
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
  const screenText = (kind: 'Preview' | 'Program') => page.getByRole('region', { name: kind, exact: true }).locator('.desk-screen-scene').innerText();
  const scenes = () => page.getByRole('list', { name: 'Scenes' }).locator('.desk-row-name').allInnerTexts();
  const focused = () => page.evaluate<string>(`document.activeElement === document.body ? 'nothing' : document.activeElement.getAttribute('aria-label') || document.activeElement.textContent`);

  /** Where things are, in px of the window. */
  const box = async (selector: string) => (await page.locator(selector).first().boundingBox())!;
  /** The part of the room under the bar that `area` px² are. */
  const share = async (area: number): Promise<number> => {
    const bar = await box('.desk-bar');
    const { width, height } = page.viewportSize()!;
    return area / (width * (height - bar.y - bar.height));
  };
  const scrolls = () => page.evaluate<boolean[]>(`(() => { const d = document.documentElement; return [d.scrollWidth > innerWidth, d.scrollHeight > innerHeight]; })()`);
  const framed = () => page.frameLocator('.desk-switcher-frame');
  const switcherShown = () => page.locator('[data-testid="desk-switcher"][data-holds="switcher"]').waitFor();
  /** The Switcher's page has asked for the `n`th time, and was loaded so often. */
  const hasAsked = async (n: number, loaded = n) => {
    await soon(() => [loads, asked.length]).toEqual([loaded, n]);
    await soon(() => page.evaluate(`document.querySelector('.desk-switcher-frame').contentDocument.readyState`)).toBe('complete');
    await page.waitForTimeout(200);
  };
  const answer = (n: number, body: Record<string, boolean> | null) => asked[n - 1]!.writeHead(body ? 200 : 502, { 'content-type': 'application/json' }).end(JSON.stringify(body ?? {}));
  /** Whether it is said that the Switcher opens, and whether its page is to be seen. */
  const seen = async () => [await page.getByText(`Opening ${SWITCHER}…`).isVisible(), await page.locator('.desk-switcher-frame').isVisible()];
  const SIZES = [
    { width: 1288, height: 962 },
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 },
  ];

  it('the full Switcher is what opens: it has the window under one slim bar, without a header or a scrollbar of its own', async () => {
    for (const [i, size] of SIZES.entries()) {
      knowsEmbed = i !== 0; // an older build, which draws its header, looks the same
      await open(size);
      await switcherShown();
      const where = `full-${size.width}`;
      const bar = await box('.desk-bar');
      const frame = await box('.desk-switcher-frame');
      expect([where, bar.y, bar.height <= 48]).toEqual([where, 48, true]);
      expect([where, frame.x, Math.round(frame.y - bar.y - bar.height)]).toEqual([where, 0, 0]);
      // The dock starts where the frame ends: open from 1600 px, else a thin rail.
      const dock = await box('.desk-dock');
      expect([where, dock.x, dock.width]).toEqual([where, frame.x + frame.width, size.width >= 1600 ? 288 : 34]);
      // The dock is meant to be there from 1600 px; with it the Switcher has the rest, closed all but its rail.
      expect([where, (await share((frame.width + (await box('.desk-dock')).width) * frame.height)) >= 0.95]).toEqual([where, true]);
      if (size.width >= 1600) {
        expect([where, (await share(frame.width * frame.height)) >= 0.82]).toEqual([where, true]);
        await at(`${where}-dock`);
        await button('Overlays, chat, destinations and cameras').click();
        await soon(async () => (await box('.desk-dock')).width).toBe(34);
      }
      const now = await box('.desk-switcher-frame');
      expect([where, (await share(now.width * now.height)) >= 0.85]).toEqual([where, true]);
      expect([where, await scrolls()]).toEqual([where, [false, false]]);
      expect([where, await framed().locator('.pro-topbar').isVisible().catch(() => false), await framed().locator('.pro-app-footer').isVisible().catch(() => false)]).toEqual([where, false, false]);
      const app = (await framed().locator('.app').boundingBox())!;
      expect([where, app.y, app.height, app.width]).toEqual([where, now.y, now.height, now.width]);
      expect(await page.locator('.app-footer').innerText()).toContain('licences and source');
      await at(where);
      await page.context().close();
    }
  }, 120_000);

  it('the slim bar is one row while a show runs and is recorded too, with everything in it to be seen', async () => {
    await open(SIZES[0]!);
    // This engine says nothing about recording: here it says it records.
    await page.route('**/api/system/obs', async (route) => {
      const answer = await route.fetch();
      const status = (await answer.json()) as { health: Record<string, unknown> | null };
      if (status.health) status.health.record = { active: true, paused: false, timecode: '00:12:34.000' };
      await route.fulfill({ response: answer, json: status });
    });
    await page.getByRole('switch', { name: 'Test mode' }).click();
    await soon(() => page.getByRole('switch', { name: 'Test mode' }).getAttribute('aria-checked')).toBe('true');
    await button('Go live').click();
    await page.locator('.status-card:not(.is-offline)').waitFor();
    await page.locator('[data-testid="record-control"][data-state="recording"]').waitFor({ timeout: 15_000 });
    for (const width of [1920, 1440, 1288, 1024]) {
      await page.setViewportSize({ width, height: 900 });
      expect([width, (await box('.desk-bar')).height <= 48]).toEqual([width, true]);
      // One after the other, none over the next, and all inside the window.
      const parts = await page.evaluate<[number, number][]>(`[...document.querySelectorAll('.desk-bar :is(.status-label, .test-switch, .status-actions > .btn, .status-record-state, .status-record-actions > *, .desk-views)')].filter((e) => e.offsetParent).map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.right]; })`);
      expect([width, parts.length >= 6, parts.every(([left, right], i) => left >= (parts[i - 1]?.[1] ?? 0) && right <= width)]).toEqual([width, true, true]);
      if (width === 1288) await at('full-live-and-recording');
    }
    await page.locator('.status-actions .btn').click();
    await page.locator('.status-actions .btn').click();
    await page.locator('.status-card.is-offline').waitFor({ timeout: 15_000 });
    await page.getByRole('switch', { name: 'Test mode' }).click();
    expect(errors).toEqual([]);
  }, 120_000);

  it('what leaves the Switcher takes the whole window; its own pages stay in the frame', async () => {
    await open(SIZES[0]!);
    await switcherShown();
    await framed().getByRole('link', { name: 'Mixer' }).click();
    await soon(() => framed().locator('html').evaluate((e) => e.ownerDocument.location.hash)).toBe('#mixer');
    expect(new URL(page.url()).pathname).toBe('/');
    await framed().getByRole('link', { name: 'Library' }).click();
    await page.waitForURL('**/library');
    await page.goBack();
    await switcherShown();
    await framed().getByRole('button', { name: 'Make an overlay' }).click(); // a script's location.assign
    await page.waitForURL('**/recordings');
    // An overlay to put in a scene is handed on to the Switcher.
    await page.goto(`${base}/#add-overlay=abc123`);
    await switcherShown();
    expect(await framed().locator('html').getAttribute('data-hash')).toBe('#add-overlay=abc123');
    await soon(() => new URL(page.url()).hash).toBe('');
    expect(errors).toEqual([]);
    // Its own address still is its own page, header and all.
    await page.goto(`${base}/obs/`);
    expect(await page.locator('.pro-topbar').isVisible()).toBe(true);
  }, 120_000);

  it("the Switcher's own sign-in is never seen: it is shown once it is there, loaded again when something of it got lost, and at last that is said", async () => {
    opens = true;
    await open(SIZES[0]!, null, true);
    await hasAsked(1);
    expect(await seen()).toEqual([true, false]);
    answer(1, { supervised: true, video: true });
    await switcherShown();
    expect([await seen(), await framed().locator('#signin').isVisible()]).toEqual([[false, true], false]);

    // The answer gets lost: the page never asks again.
    await page.reload();
    await hasAsked(2);
    answer(2, null);
    await page.clock.runFor(4000);
    expect([loads, await seen()]).toEqual([2, [true, false]]);
    await page.clock.runFor(1500);
    await hasAsked(3);
    expect(await seen()).toEqual([true, false]);
    answer(3, { supervised: true, video: true });
    await switcherShown();

    // It knows that Relay runs it, but the video doesn't answer: after a while its own words are shown.
    await page.reload();
    await hasAsked(4);
    answer(4, { supervised: true });
    await page.clock.runFor(4000);
    expect(await seen()).toEqual([true, false]);
    await page.clock.runFor(1500);
    await switcherShown();
    expect([loads, await framed().locator('#signin').innerText()]).toEqual([4, 'Waiting for video…']);

    // Lost three times: it is said, and can be tried again.
    await page.reload();
    for (const n of [5, 6, 7]) {
      await hasAsked(n);
      answer(n, null);
      await page.clock.runFor(5500);
    }
    await page.getByText(`${SWITCHER} can’t be shown here.`).waitFor();
    expect(loads).toBe(7);
    await button('Try again').click();
    await hasAsked(8);
    answer(8, { supervised: true, video: true });
    await switcherShown();
    expect(errors).toEqual([]);
  }, 120_000);

  it('a page of the Switcher that looks after its own opening is not loaded again from here: it is waited for longer, and shown when it gets there', async () => {
    opens = 'marked';
    await open(SIZES[0]!, null, true);
    const refused = page.getByText(`${SWITCHER} can’t be shown here.`);
    await hasAsked(1);
    // Its answer gets lost, so it asks again after 2 seconds, and that answer takes long. (The clock goes on by itself too.)
    answer(1, null);
    await page.waitForTimeout(100);
    await page.clock.runFor(2000);
    await hasAsked(2, 1);
    await page.clock.runFor(10_000);
    expect([loads, await seen(), await refused.isVisible()]).toEqual([1, [true, false], false]);
    await page.clock.runFor(9000);
    await refused.waitFor();
    expect(loads).toBe(1);
    answer(2, { supervised: true, video: true });
    await switcherShown();
    expect([loads, await seen()]).toEqual([1, [false, true]]);

    // It loads itself again: that is an opening like the first.
    await framed().locator('body').evaluate('location.reload()');
    await hasAsked(3, 2);
    expect(await seen()).toEqual([true, false]);
    answer(3, { supervised: true, video: true });
    await switcherShown();
    expect(errors).toEqual([]);
  }, 120_000);

  it('the dock: opened, made wider by dragging and with the keys, closed; and the view: all remembered for this person', async () => {
    await open(SIZES[1]!);
    await switcherShown();
    const dock = button('Overlays, chat, destinations and cameras');
    expect(await dock.getAttribute('aria-expanded')).toBe('false');
    expect(await page.getByTestId('desk-side').count()).toBe(0); // never opened: it asks for nothing
    await dock.click();
    await page.getByTestId('desk-side').waitFor();
    const edge = page.getByRole('separator', { name: 'Width of the dock' });
    const drag = async (by: number) => {
      const b = (await edge.boundingBox())!;
      await page.mouse.move(b.x + 3, b.y + 300);
      await page.mouse.down();
      await page.mouse.move(b.x + 3 + by / 2, b.y + 300, { steps: 4 });
      await page.mouse.move(b.x + 3 + by, b.y + 300, { steps: 4 });
      await page.mouse.up();
    };
    await drag(-100); // over the frame, which must not take the pointer
    expect((await box('.desk-dock')).width).toBe(388);
    await drag(60);
    expect((await box('.desk-dock')).width).toBe(328);
    await edge.focus();
    await page.keyboard.press('ArrowLeft');
    expect((await box('.desk-dock')).width).toBe(344);
    const frame = await box('.desk-switcher-frame');
    expect([frame.width, await scrolls()]).toEqual([1440 - 344, [false, false]]);
    await at('full-dock-open');
    await page.reload();
    await switcherShown();
    expect((await box('.desk-dock')).width).toBe(344);
    await dock.click();
    expect(await page.getByTestId('desk-side').isVisible()).toBe(false);
    await button('Simple view').click();
    await page.locator('[data-view="simple"]').waitFor();
    await page.reload();
    await page.locator('[data-view="simple"]').waitFor();
    expect(await dock.getAttribute('aria-expanded')).toBe('false');
    // Someone else at this computer has their own.
    expect(await page.evaluate(`Object.keys(localStorage).filter((k) => k.startsWith('relaypro.desk.'))`)).toEqual([`relaypro.desk.${userId}`]);
    await button(`Full ${SWITCHER}`).click();
    await switcherShown();
  }, 120_000);

  it('the simple view: the two screens as wide as the window, the docks under them down to its bottom', async () => {
    const wide = engine.addScene('Wide');
    engine.addScene('Interview');
    engine.put(wide, engine.addInput('Stage camera', 'ctd_relay_feed_source', { feed: `guest/${slot}` }));
    for (const size of [...SIZES, { width: 1024, height: 768 }, { width: 1288, height: 640 }]) {
      await open(size, { view: 'simple' });
      await soon(scenes).toEqual(['Wide', 'Interview']);
      const where = `simple-${size.width}x${size.height}`;
      const work = await box('.desk-work');
      const [preview, program] = [await box('.is-preview .desk-frame'), await box('.is-program .desk-frame')];
      expect([where, (preview.width / preview.height).toFixed(2), await scrolls()]).toEqual([where, '1.78', [false, false]]);
      if (size.width < 1100) {
        expect([where, program.y > preview.y + preview.height, preview.width / work.width > 0.95]).toEqual([where, true, true]);
      } else {
        expect([where, program.y]).toEqual([where, preview.y]);
        // Nothing left over: the pictures have the width (or, in a low window, the height that is there), and the docks the rest.
        if (size.height > 800) {
          expect([where, (preview.width + program.width) / work.width > 0.94]).toEqual([where, true]);
          const docks = await Promise.all((await page.locator('.desk-columns .desk-panel').all()).map(async (d) => (await d.boundingBox())!));
          expect([where, docks.length, docks.every((d) => d.y + d.height > work.y + work.height - 12)]).toEqual([where, 3, true]);
          expect([where, (await share(work.width * work.height)) >= (size.width >= 1600 ? 0.82 : 0.85)]).toEqual([where, true]);
        }
      }
      // Nothing is narrower than what is in it.
      expect([where, await page.evaluate(`[...document.querySelectorAll('.desk-columns .desk-panel, .desk-screen, .desk-bar')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className)`)]).toEqual([where, []]);
      await at(where);
      await page.context().close();
    }
  }, 120_000);

  it('desktop: from nothing to a show on Program, with the keyboard kept in its place', async () => {
    await open({ width: 1280, height: 900 }, { view: 'simple' });
    // No scene: one thing to do.
    await button('Make a scene').click();
    await page.getByRole('dialog').getByLabel('Name').fill('Wide');
    await page.keyboard.press('Enter');
    await soon(scenes).toEqual(['Wide']);
    // An empty scene: a camera first.
    await at('desktop-1-empty-scene');
    await page.getByRole('region', { name: 'In this scene' }).getByRole('button', { name: 'Add a camera' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add to "Wide"' });
    await dialog.getByRole('button', { name: 'Add Stage camera' }).waitFor();
    await at('desktop-2-add');
    await dialog.getByRole('button', { name: 'Add Stage camera' }).click();
    await dialog.waitFor({ state: 'hidden' });
    await soon(() => page.getByRole('list', { name: 'In "Wide", from front to back' }).innerText()).toMatch(/Stage camera\s+Camera · offline/);
    expect(engine.input('Stage camera')?.settings).toMatchObject({ feed: `guest/${slot}` });

    // A second scene with a text, prepared on Preview while the first stays on Program.
    engine.program = engine.scene('Wide').id;
    engine.say('CurrentProgramSceneChanged');
    await button('Scene').click();
    await page.getByRole('dialog').getByLabel('Name').fill('Wide');
    await page.keyboard.press('Enter');
    await page.getByRole('dialog').getByText('That name is taken already. Choose another one.').waitFor();
    await page.getByRole('dialog').getByLabel('Name').fill('Break');
    await page.keyboard.press('Enter');
    await soon(() => screenText('Preview')).toBe('Break');
    expect(await screenText('Program')).toBe('Wide');
    await button('Add…').click();
    await page.getByRole('tab', { name: 'Other' }).click();
    await page.getByRole('textbox', { name: 'Text' }).fill('Back in 5 minutes');
    await button('Add text').click();
    await soon(() => engine.inScene('Break')).toEqual(['Back in 5 minutes']);

    // Cut: it is on Program, the two change places, and the focus is still on Cut.
    await soon(() => page.locator('.desk-screen.is-preview img').count()).toBe(1);
    await button('Cut').click();
    await soon(() => screenText('Program')).toBe('Break');
    expect(await screenText('Preview')).toBe('Wide');
    expect([engine.program, engine.transition]).toEqual([engine.scene('Break').id, 'Cut']);
    expect(await focused()).toBe('Cut');

    // Hide the camera, mute it, set its level with the arrow keys.
    await page.getByRole('switch', { name: 'Show Stage camera' }).click();
    await soon(() => engine.scene('Wide').items[0]?.enabled).toBe(false);
    await button('Mute Stage camera').click();
    await soon(() => engine.input('Stage camera')?.muted).toBe(true);
    await page.getByRole('slider', { name: 'Level of Stage camera' }).focus();
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await soon(() => engine.input('Stage camera')?.db).toBe(-1);

    // Someone else changes something in OBS: it is here without a reload.
    engine.addScene('Interview');
    engine.say('SceneListChanged');
    await soon(scenes).toEqual(['Wide', 'Break', 'Interview']);
    await button('Move "Wide" down').click();
    await soon(scenes).toEqual(['Break', 'Wide', 'Interview']);
    expect(await focused()).toBe('Move "Wide" down');
    await at('desktop-3-show');

    // Remove the camera, then the scene: the focus goes to what adds the next one.
    await button('Remove').last().click();
    await button('Tap again to remove').click();
    await soon(() => engine.inScene('Wide')).toEqual([]);
    await soon(focused).toBe('Add…');
    await button('Remove').first().click();
    await page.getByRole('alertdialog', { name: 'Remove the scene "Wide"?' }).getByRole('button', { name: 'Remove scene' }).click();
    await soon(scenes).toEqual(['Break', 'Interview']);
    await soon(focused).not.toBe('nothing');
    expect(await button('Remove').first().getAttribute('aria-disabled')).toBe('true'); // what is left on Preview is on Program
    await at('desktop-4-end');
  }, 120_000);

  it('phone: the screens on top, the columns as tabs under them, and a finger can press everything', async () => {
    const wide = engine.addScene('Wide');
    engine.addScene('Interview with a guest whose name is long');
    engine.put(wide, engine.addInput('Stage camera', 'ctd_relay_feed_source', { feed: `guest/${slot}` }));
    await open({ width: 390, height: 844 });
    expect(await page.getByTestId('studio-desk').getAttribute('data-view')).toBe('simple'); // the full one has no room here
    await soon(scenes).toEqual(['Wide', 'Interview with a guest whose name is long']);
    /** Every control on screen and in the page's own part: at least 44 px high and wide, counting the larger area some have around them. */
    const small = () =>
      page.evaluate<string[]>(`[...document.querySelectorAll('.desk button, .desk a, .desk input')].filter((e) => e.offsetParent && !e.closest('[data-testid="desk-side"]')).flatMap((e) => {
        const r = e.getBoundingClientRect(); const a = getComputedStyle(e, '::after');
        const grow = a.content !== 'none' && a.position === 'absolute' ? [-parseFloat(a.top) - parseFloat(a.bottom), -parseFloat(a.left) - parseFloat(a.right)] : [0, 0];
        const h = r.height + grow[0], w = r.width + grow[1];
        return h < 43.5 || w < 43.5 ? [(e.getAttribute('aria-label') || e.textContent) + ' ' + Math.round(w) + 'x' + Math.round(h)] : [];
      })`);
    expect(await small()).toEqual([]);
    await at('phone-1-scenes');
    await button('Interview with a guest whose name is long').click();
    await soon(() => screenText('Preview')).toBe('Interview with a guest whose name is long');
    await button('Fade').click();
    await soon(() => engine.program).toBe(engine.scenes[0]!.id);
    await page.getByRole('tab', { name: 'Sound' }).click();
    await page.getByRole('slider', { name: 'Level of Stage camera' }).waitFor();
    expect(await page.getByRole('list', { name: 'Scenes' }).count()).toBe(0);
    expect(await small()).toEqual([]);
    await at('phone-2-sound');
    await page.getByRole('tab', { name: 'Overlays, chat' }).click();
    expect(await page.locator('.desk-columns > [role=tabpanel]:visible').count()).toBe(1); // the column has tabs of its own
    await page.getByRole('tab', { name: 'Scenes' }).click();
    await button('Add…').click();
    await page.getByRole('tab', { name: 'Other' }).click();
    await at('phone-3-add');
    // The full one can be had.
    await page.keyboard.press('Escape');
    await button(`Full ${SWITCHER}`).click();
    await switcherShown();
    expect(await scrolls()).toEqual([false, false]);
    expect((await box('.desk-switcher-frame')).width).toBe(390);
    expect(await small()).toEqual([]);
    await at('phone-4-full');
  }, 120_000);

  it('a camera goes into the scene on Preview from the list of cameras', async () => {
    engine.addScene('Wide');
    await open({ width: 1280, height: 900 }, { view: 'simple', dockOpen: true });
    await button('Add Stage camera to the scene').click();
    await soon(() => engine.inScene('Wide')).toEqual(['Stage camera']);
    await page.getByRole('list', { name: 'In "Wide", from front to back' }).getByText('Stage camera').waitFor();
    await button('Add Stage camera to the scene').click();
    await page.getByText('"Stage camera" was in "Wide" already.').waitFor();
    expect(engine.inScene('Wide')).toEqual(['Stage camera']);
    await at('desktop-6-camera');
  }, 60_000);

  it('video stops: it is said with a way out, the rest of the page stays, and the scenes come back by themselves', async () => {
    engine.addScene('Wide');
    await open({ width: 1280, height: 900 }, { view: 'simple' });
    await soon(scenes).toEqual(['Wide']);
    await child.crash();
    const notice = page.getByTestId('desk-notice');
    await notice.waitFor({ timeout: 15_000 });
    await at('desktop-5-video-gone');
    expect(await button('Overlays, chat, destinations and cameras').count()).toBe(1);
    expect(await button('Go live').count()).toBe(1);
    await notice.waitFor({ state: 'detached', timeout: 20_000 });
    await soon(scenes).toEqual(['Wide']);
  }, 120_000);

  it('video stops under the full Switcher: the same words in its place, and it comes back by itself', async () => {
    await open(SIZES[0]!);
    await switcherShown();
    await child.crash();
    const notice = page.getByTestId('desk-notice');
    await notice.waitFor({ timeout: 15_000 });
    expect(await page.locator('iframe').count()).toBe(0);
    expect(await scrolls()).toEqual([false, false]);
    await at('full-video-gone');
    await notice.waitFor({ state: 'detached', timeout: 20_000 });
    await switcherShown();
  }, 120_000);
});
