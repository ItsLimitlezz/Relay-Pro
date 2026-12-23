// Playwright UI test of the first-start guide (web/src/pages/FirstStartPage.tsx), on a Relay Max as
// main() builds it with the real CTD Overlay beside it and the engine's obs-websocket played by
// FakeObs: an admin goes through it to the Studio, on a desktop and on a phone, with a camera that
// arrives while the page waits; it is skipped; it fails and is tried again; it is opened again
// from Settings. The app itself, as it is served.
//
// FIRST_START_SHOTS_DIR=<folder> also saves a screenshot of each step.
// Skipped with CI_NO_BROWSER=1, SKIP_STUDIO_E2E=1, and where the Overlay isn't beside Relay.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_COOKIE } from '../../../../shared/api.js';
import { srtStatusOn } from '../../../../shared/srt.js';
import type { Role } from '../../../../shared/types.js';
import { FakeObs } from '../../api/obs-fake/test-helpers.js';
import { guestFeedsOf } from '../../api/guest-feeds.js';
import { loadConfig } from '../../config.js';
import { closeAppDatabase, createServices } from '../../main.js';
import { srtEncryptionOf } from '../../media/srt-encryption.js';
import type { AppServices } from '../../services.js';
import { studioOf } from '../../studio/index.js';
import { bindObs } from '../../studio/obs.js';
import { startTestObs, type TestObs } from '../../studio/obs-test-helpers.js';
import { freePort, waitFor } from '../../studio/test-helpers.js';
import { buildApp } from '../app.js';
import { Engine } from './first-start-test-helpers.js';
import { FIRST_START_SETTING } from '../../first-start.js';
import { bundleWebUi, forbiddenOn } from './web-ui-test-helpers.js';

const OVERLAY_DIR = path.resolve(process.cwd(), '..', 'overlay');
const SHOTS = process.env.FIRST_START_SHOTS_DIR ?? '';
const skip = !!process.env.CI_NO_BROWSER || process.env.SKIP_STUDIO_E2E === '1' || process.platform === 'win32' || !fs.existsSync(path.join(OVERLAY_DIR, 'src', 'main.js'));

describe.skipIf(skip)('Relay Max: the first-start guide (Chromium)', () => {
  let dir: string;
  let services: AppServices;
  let app: FastifyInstance;
  let child: TestObs;
  let fake: FakeObs;
  let engine: Engine;
  let browser: Browser;
  let base: string;
  const contexts: BrowserContext[] = [];

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-first-start-ui-'));
    const webDir = path.join(dir, 'web');
    fake = new FakeObs('engine', null);
    [browser] = await Promise.all([chromium.launch(), bundleWebUi(webDir), fake.ready()]);
    vi.stubEnv('WEB_DIR', webDir);
    vi.stubEnv('STUDIO', 'on');
    vi.stubEnv('OVERLAY_DIR', OVERLAY_DIR);
    vi.stubEnv('OVERLAY_PORT', String(await freePort()));
    vi.stubEnv('SKP_STORE', 'json');
    vi.stubEnv('RELAY_PRO_OBS', '');
    const dataDir = path.join(dir, 'data');
    services = await createServices(loadConfig({ DATA_DIR: dataDir, TLS_MODE: 'off', LOG_LEVEL: 'fatal', RELAY_EDITION: 'max' }));
    child = await startTestObs({ dataDir, webPort: await freePort(), wsPort: fake.port, users: () => services.repos.users.list() });
    bindObs(services, child.obs);
    fake.password = child.obs.wsPassword();
    await services.orchestrators.init();
    // No media server runs here: its SRT is said to be on, encrypted as it is by default.
    services.media.srtStatus = () => srtStatusOn(8890, true);
    await srtEncryptionOf(services)!.load();
    app = await buildApp(services, null);
    base = await app.listen({ host: '127.0.0.1', port: 0 });
    const studio = studioOf(services)!;
    studio.start();
    await waitFor(() => studio.status().state === 'running', 30_000, 'Overlay to run');
    if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  }, 120_000);

  beforeEach(() => {
    services.repos.settings.set(FIRST_START_SETTING, { state: 'new' });
    engine = Engine.fresh();
    fake.respond = engine.respond;
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    for (const c of contexts) await c.close().catch(() => undefined);
    await browser?.close();
    await studioOf(services)?.stop();
    await child?.obs.stop();
    await app?.close();
    await fake?.close();
    await services?.orchestrators.shutdown();
    if (services) closeAppDatabase(services);
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  let n = 0;
  async function open(role: Role = 'admin', viewport = { width: 1280, height: 900 }) {
    const context = await browser.newContext({ viewport, colorScheme: 'dark' });
    contexts.push(context);
    const user = services.repos.users.create({ username: `${role}${n++}`, passwordHash: 'x', role });
    const { token } = services.repos.authSessions.create(user.id, { ip: null, userAgent: null });
    await context.addCookies([{ name: SESSION_COOKIE, value: token, url: base }]);
    const page = await context.newPage();
    const errors: string[] = [];
    const asked: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('request', (req) => asked.push(new URL(req.url()).pathname));
    await page.goto(base);
    return { page, errors, asked };
  }
  /** Each step: none of the words Relay Max never says; and its picture. */
  const shot = async (page: Page, name: string) => {
    expect([name, await forbiddenOn(page)]).toEqual([name, []]);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
  };
  const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
  const focused = (page: Page) => page.evaluate('document.activeElement.textContent') as Promise<string>;
  /** The camera sends, as the media server's list of paths says it. */
  const arrives = (slot: string, codec = 'H264') => {
    const name = `guest/${slot}`;
    guestFeedsOf(services)!.apply(
      new Map([[name, { name, online: true, onlineTime: new Date().toISOString(), inboundBytes: 0, tracks2: [{ codec, codecProps: { width: 1920, height: 1080 } }, { codec: 'MPEG-4 Audio', codecProps: {} }] }]]),
      Date.now(),
    );
  };

  for (const [name, viewport] of [['desktop', { width: 1280, height: 900 }], ['phone', { width: 390, height: 844 }]] as const) {
    it(`${name}: a look, a camera that arrives while it waits, no destination, and the Studio with both in the first scene`, async () => {
      const { page, errors } = await open('admin', viewport);
      await page.getByRole('heading', { name: 'Choose a look' }).waitFor();
      const chat = page.getByRole('radio', { name: /^Chat/ });
      await chat.waitFor();
      expect(await page.getByRole('radio', { name: /^None/ }).isChecked()).toBe(true);
      await chat.check();
      await page.waitForFunction('[...document.querySelectorAll(".start-template-picture img")].some((i) => i.naturalWidth > 0)');
      await shot(page, `${name}-1-look`);
      await button(page, 'Next').click();

      const camera = `Stage camera ${name}`;
      await page.getByRole('heading', { name: 'Add a camera' }).waitFor();
      expect(await focused(page)).toBe('Add a camera');
      await button(page, "I'll do this later").waitFor();
      await page.getByLabel('Name of the camera').fill(camera);
      await button(page, 'Add camera').click();
      const status = page.getByRole('status').filter({ hasText: 'camera' });
      await status.filter({ hasText: 'Waiting for the camera…' }).waitFor();
      const slot = guestFeedsOf(services)!.list('default').guestFeeds.find((g) => g.name === camera)!.slot;
      const id = page.getByLabel('Stream ID', { exact: true });
      await id.waitFor();
      for (const secret of [id, page.getByLabel('Passphrase', { exact: true })]) expect(await secret.inputValue()).toMatch(/^•+$/);
      expect(await page.getByLabel('Server', { exact: true }).inputValue()).toMatch(/^srt:\/\/[^/?]+:8890$/);
      expect(await page.getByRole('main').innerText()).not.toMatch(/rtmp/i); // a port Relay Max opens to nobody
      await shot(page, `${name}-2-camera`);
      // A phone's app that starts with H.265: OBS shows it, and it says what H.264 is better for. Then with H.264.
      const connected = status.and(page.locator('.alert-success')).filter({ hasText: 'Camera connected' });
      arrives(slot, 'H265');
      await connected.filter({ hasText: 'H.264 works in both' }).waitFor();
      await shot(page, `${name}-2-camera-h265`);
      arrives(slot);
      await connected.filter({ hasNotText: 'H.265' }).waitFor();

      // Back and forward again: what was chosen is still chosen.
      await button(page, 'Back').click();
      expect(await page.getByRole('radio', { name: /^Chat/ }).isChecked()).toBe(true);
      await button(page, 'Next').click();
      await page.getByText('Camera connected').waitFor();
      await button(page, 'Next').click();

      await page.getByRole('heading', { name: 'Where does the show go?' }).waitFor();
      await page.locator('.platform-card').first().waitFor();
      await shot(page, `${name}-3-destination`);
      await button(page, 'Skip this step').click();

      await page.getByText(`"${camera}", in your first scene`).waitFor();
      await page.getByText('One overlay from "Chat"').waitFor();
      await shot(page, `${name}-4-ready`);
      expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
      await button(page, 'Open the Studio').click();
      await page.getByTestId('studio-desk').waitFor();

      expect(engine.items('Camera 1')).toHaveLength(2);
      expect(engine.items('Camera 1')).toContain(camera);
      expect(services.repos.settings.get<{ state?: string }>(FIRST_START_SETTING, {}).state).toBe('done');
      await page.reload();
      await page.getByTestId('studio-desk').waitFor();
      expect(errors).toEqual([]);
    }, 60_000);
  }

  it('a destination is added with the form of the Destinations page', async () => {
    const { page, errors } = await open();
    await page.getByRole('radio', { name: /^None/ }).waitFor();
    await button(page, 'Next').click();
    await button(page, "I'll do this later").click();
    await page.locator('.platform-card').filter({ hasText: 'Custom' }).first().click();
    await page.getByLabel(/^Name/).fill('Main stage');
    await page.getByLabel(/^(Server|RTMP|Ingest).*/).first().fill('rtmp://relay.example.com/live');
    await page.getByLabel(/^Stream key/).fill('not-a-real-key');
    await page.getByRole('button', { name: /^Add destination|^Save/ }).click();
    await page.getByRole('heading', { name: 'Your show goes to' }).waitFor();
    await button(page, 'Next').click();
    await page.locator('.start-summary').getByText('Main stage').waitFor();
    expect(errors).toEqual([]);
  }, 60_000);

  it('it fails: said on the last step, tried again, or the Studio without it', async () => {
    const { page } = await open();
    await page.getByRole('radio', { name: /^Alerts/ }).check();
    await button(page, 'Next').click();
    await button(page, "I'll do this later").click();
    await button(page, 'Skip this step').click();
    engine.refuse.add('CreateInput');
    await button(page, 'Open the Studio').click();
    await page.getByRole('alert').getByText('Video could not set up the first scene. Try again in a moment.').waitFor();
    await button(page, 'Try again').waitFor();
    await button(page, 'Open the Studio without it').click();
    await page.getByTestId('studio-desk').waitFor();
    expect(services.repos.settings.get<{ state?: string }>(FIRST_START_SETTING, {}).state).toBe('done');
  }, 60_000);

  it('skipped, it stays away; Settings opens it again; anyone else never sees it', async () => {
    const { page } = await open();
    await button(page, 'Skip the guide').click();
    await page.getByTestId('studio-desk').waitFor();
    await page.reload();
    await page.getByTestId('studio-desk').waitFor();
    // Straight to Settings, as from a bookmark: nothing was asked about the guide yet.
    await page.goto(`${base}/settings`);
    await button(page, 'Open the set-up guide').click();
    await page.getByRole('heading', { name: 'Choose a look' }).waitFor();
    await button(page, 'Skip the guide').click();
    await page.getByTestId('studio-desk').waitFor();

    const other = await open('operator');
    await other.page.getByTestId('studio-desk').waitFor();
    expect(await other.page.getByRole('heading', { name: 'Set up your show' }).count()).toBe(0);
    expect(other.asked.filter((p) => p.includes('first-start'))).toEqual([]);
  }, 60_000);
});
