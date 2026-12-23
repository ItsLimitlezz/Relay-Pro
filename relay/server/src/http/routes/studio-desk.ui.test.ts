// Relay Max: the Studio's page in Chromium (web/src/pages/StudioDeskPage.tsx), at a desktop and a
// phone width, over Relay's own routes and an engine played by FakeObs (studio/desk-test-helpers.ts).
// A show is made ready and run with nothing but this page: a scene, a camera in it, a take, the
// sound, something someone else changed. What it holds on the way: nothing scrolls sideways, a
// finger can press everything on a phone (44 px), the keyboard's focus is never lost, the engine is
// not named, and the page throws no error.
// DESK_SHOTS_DIR=<folder> saves screenshots. Skipped with CI_NO_BROWSER=1.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_COOKIE } from '../../../../shared/api.js';
import { guestFeedsOf } from '../../api/guest-feeds.js';
import { FakeObs } from '../../api/obs-fake/test-helpers.js';
import { loadConfig } from '../../config.js';
import { closeAppDatabase, createServices } from '../../main.js';
import type { AppServices } from '../../services.js';
import { FakeEngine } from '../../studio/desk-test-helpers.js';
import { bindObs } from '../../studio/obs.js';
import { startTestObs, type TestObs } from '../../studio/obs-test-helpers.js';
import { freePort } from '../../studio/test-helpers.js';
import { buildApp } from '../app.js';
import { bundleWebUi, forbiddenOn } from './web-ui-test-helpers.js';

const SHOTS = process.env.DESK_SHOTS_DIR ?? '';
/** The page reads the state once a second. */
const soon = <T>(read: () => T | Promise<T>) => expect.poll(read, { timeout: 8000 });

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

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-desk-ui-'));
    const webDir = path.join(dir, 'web');
    await bundleWebUi(webDir);
    fake = new FakeObs('engine', null);
    await fake.ready();
    vi.stubEnv('WEB_DIR', webDir);
    vi.stubEnv('STUDIO', 'off');
    vi.stubEnv('RELAY_PRO_OBS', '');
    const dataDir = path.join(dir, 'data');
    services = await createServices(loadConfig({ DATA_DIR: dataDir, TLS_MODE: 'off', LOG_LEVEL: 'fatal', RELAY_EDITION: 'max' }));
    await services.orchestrators.init();
    child = await startTestObs({ dataDir, webPort: await freePort(), wsPort: fake.port, users: () => services.repos.users.list(), restartMs: 6000 });
    bindObs(services, child.obs);
    fake.password = child.obs.wsPassword();
    app = await buildApp(services, null);
    base = await app.listen({ host: '127.0.0.1', port: 0 });
    slot = (await guestFeedsOf(services)!.create('default', 'Stage camera')).slot;
    const user = services.repos.users.create({ username: 'desk-admin', passwordHash: 'x', role: 'admin' });
    token = services.repos.authSessions.create(user.id, { ip: null, userAgent: null }).token;
    browser = await chromium.launch();
    if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  }, 120_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await browser?.close();
    await app?.close();
    await child?.obs.stop();
    await fake?.close();
    await services?.orchestrators.shutdown();
    if (services) closeAppDatabase(services);
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  beforeEach(() => {
    engine = new FakeEngine(fake);
    errors = [];
  });
  afterEach(async () => {
    await page?.context().close();
  });

  async function open(viewport: { width: number; height: number }): Promise<void> {
    // A picture a person can tell from black in the screenshots.
    const context = await browser.newContext({ viewport, colorScheme: 'dark', hasTouch: viewport.width < 600 });
    await context.addCookies([{ name: SESSION_COOKIE, value: token, url: base }]);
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

  it('desktop: from nothing to a show on Program, with the keyboard kept in its place', async () => {
    await open({ width: 1280, height: 900 });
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

    // Someone else changes something in the Switcher: it is here without a reload.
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
  }, 60_000);

  it('phone: the screens on top, the columns as tabs under them, and a finger can press everything', async () => {
    const wide = engine.addScene('Wide');
    engine.addScene('Interview with a guest whose name is long');
    engine.put(wide, engine.addInput('Stage camera', 'ctd_relay_feed_source', { feed: `guest/${slot}` }));
    await open({ width: 390, height: 844 });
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
  }, 60_000);

  it('a camera goes into the scene on Preview from the list of cameras', async () => {
    engine.addScene('Wide');
    await open({ width: 1280, height: 900 });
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
    await open({ width: 1280, height: 900 });
    await soon(scenes).toEqual(['Wide']);
    await child.crash();
    const notice = page.getByTestId('desk-notice');
    await notice.waitFor({ timeout: 15_000 });
    await at('desktop-5-video-gone');
    expect(await page.getByTestId('desk-side').count()).toBe(1);
    expect(await button('Go live').count()).toBe(1);
    await notice.waitFor({ state: 'detached', timeout: 20_000 });
    await soon(scenes).toEqual(['Wide']);
  }, 60_000);
});
