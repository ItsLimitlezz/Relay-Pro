// The walkthrough (docs/relay-pro/ONE-APP.md, build step 8): Relay Max as one app, in Chromium,
// at a desktop and a phone width, the way a person goes through it. From the sign-in page to a
// test-mode live and back:
//
//   sign in → the Studio → the dashboard (the header's status chip) → the Switcher → Settings ›
//   Video → Settings › Health and logs → back on the dashboard: Record, Test mode, Go live, End
//   stream → sign out.
//
// Relay as main() builds it, with the real stand-in engine (relay/tools/ctd-obs-stub) as its
// supervised child, started the way the image starts it: with nothing set (Relay Max runs video
// always). No media server and no platform: the landscape picture is said to arrive the way the
// media server would say it, and the show has no destination, so nothing leaves this machine.
//
// What it holds on every page it passes: the product is Relay Max, the engine is never named
// ("CTD OBS"), nothing scrolls sideways, and the page throws no error.
// WALK_SHOTS_DIR=<folder> (or EDITION_SHOTS_DIR) saves a screenshot of each stop.
// Not on Windows (the launcher is a shell script); skipped with CI_NO_BROWSER=1.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Role } from '../../../../shared/types.js';
import { loadConfig } from '../../config.js';
import { closeAppDatabase, createServices } from '../../main.js';
import { hashPassword } from '../../security/passwords.js';
import type { AppServices } from '../../services.js';
import { obsOf, type Obs } from '../../studio/obs.js';
import { freePort, waitFor } from '../../studio/test-helpers.js';
import { buildApp } from '../app.js';
import { bundleWebUi } from './web-ui-test-helpers.js';

const STUB = fileURLToPath(new URL('../../../../tools/ctd-obs-stub/ctd-obs-stub.mjs', import.meta.url));
const SHOTS = process.env.WALK_SHOTS_DIR ?? process.env.EDITION_SHOTS_DIR ?? '';
const PASSWORD = 'walkthrough-only-not-a-real-password';

describe.skipIf(!!process.env.CI_NO_BROWSER || process.platform === 'win32')('Relay Max, the walkthrough (Chromium)', () => {
  let dir: string;
  let services: AppServices;
  let app: FastifyInstance;
  let obs: Obs;
  let base: string;
  let browser: Browser;
  const contexts: BrowserContext[] = [];

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-walk-'));
    const webDir = path.join(dir, 'web');
    await bundleWebUi(webDir);
    const launcher = path.join(dir, 'ctd-obs-server');
    fs.writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${STUB}" "$@"\n`, { mode: 0o755 });
    vi.stubEnv('WEB_DIR', webDir);
    vi.stubEnv('STUDIO', 'off');
    vi.stubEnv('RELAY_PRO_OBS', ''); // nothing set: Relay Max runs video by itself
    vi.stubEnv('RELAY_PRO_OBS_CMD', launcher);
    vi.stubEnv('RELAY_PRO_OBS_WEB_PORT', String(await freePort()));
    vi.stubEnv('RELAY_PRO_OBS_WS_PORT', String(await freePort()));
    services = await createServices(loadConfig({ DATA_DIR: path.join(dir, 'data'), TLS_MODE: 'off', LOG_LEVEL: 'fatal', RELAY_EDITION: 'max' }));
    await services.orchestrators.init();
    app = await buildApp(services, null);
    base = await app.listen({ host: '127.0.0.1', port: 0 });
    obs = obsOf(services)!;
    obs.start(); // as main() does once Relay listens
    await waitFor(() => obs.status().state === 'running' && obs.status().health?.ok === true, 30_000, 'the stand-in engine to run and answer');
    browser = await chromium.launch();
    if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  }, 120_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    for (const c of contexts) await c.close().catch(() => undefined);
    await browser?.close();
    await obs?.stop();
    await app?.close();
    await services?.orchestrators.shutdown();
    if (services) closeAppDatabase(services);
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  const session = () => services.orchestrators.get('default').state();
  /** The landscape picture arrives, or stops arriving, as the media server would say it. */
  const landscape = (online: boolean) => {
    const now = services.media.feed('default', 'landscape');
    services.bus.emit('feed', online ? { ...now, online: true, since: new Date().toISOString(), video: { codec: 'h264', width: 1920, height: 1080, fps: 30 }, audio: { codec: 'aac' } } : { ...now, online: false, since: null });
  };

  for (const [name, viewport, role] of [
    ['desktop', { width: 1280, height: 900 }, 'admin'],
    ['phone', { width: 390, height: 844 }, 'admin'],
  ] as const satisfies readonly (readonly [string, { width: number; height: number }, Role])[]) {
    it(`${name}: from the sign-in page to a test-mode live and back`, async () => {
      const username = `walk-${name}`;
      services.repos.users.create({ username, passwordHash: await hashPassword(PASSWORD), role });
      const context = await browser.newContext({ viewport, colorScheme: 'dark', deviceScaleFactor: SHOTS ? 2 : 1 });
      contexts.push(context);
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', (err) => errors.push(err.message));
      const phone = viewport.width < 600;
      let stop = 0;
      /** One stop of the walk: what every page must hold, and its picture. */
      const at = async (where: string) => {
        await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined);
        const text = await page.locator('body').innerText();
        expect([where, text.match(/[^.\n]*CTD OBS[^.\n]*/)?.[0] ?? null]).toEqual([where, null]);
        expect([where, await page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')]).toEqual([where, true]);
        expect([where, errors]).toEqual([where, []]);
        stop += 1;
        if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `walk-${name}-${String(stop).padStart(2, '0')}-${where}.png`) });
      };
      /** A page of the menu: on a phone the menu is behind its button. */
      const go = async (label: string) => {
        if (phone) await page.getByRole('button', { name: 'Open menu' }).click();
        await page.locator('#main-nav').getByRole('link', { name: label, exact: true }).click();
      };
      /** A section of Settings: on a phone the list is behind its button too. */
      const section = async (label: string) => {
        const list = page.getByRole('navigation', { name: 'Settings sections' });
        if (phone) await list.locator('.sections-toggle').click();
        await list.getByRole('link', { name: label, exact: true }).click();
      };
      /** The dashboard: the header's status chip leads there, on every page. */
      const status = async () => {
        await page.locator('.topbar a.live-pill[href^="/status"]:not(.is-test)').click();
        await page.getByRole('switch', { name: 'Auto go-live' }).waitFor();
        expect(new URL(page.url()).pathname).toBe('/status');
      };

      // 1. Sign in. The page says which product this is before anyone has signed in.
      await page.goto(base);
      await page.getByLabel('Username').waitFor();
      expect(await page.title()).toContain('Relay Max');
      await at('sign-in');
      await page.getByLabel('Username').fill(username);
      await page.getByLabel('Password').fill(PASSWORD);
      await page.getByRole('button', { name: /sign in|log in/i }).click();

      // 2. The Studio is the first page; the dashboard is behind the header's status chip. The Video
      //    chip says the state of video; the input cards say where their picture comes from; Record
      //    is under Go live.
      await expect.poll(() => page.title(), { timeout: 20_000 }).toMatch(/^Studio · /);
      await status();
      expect((await page.locator('.brand-text').first().textContent())?.trim()).toBe('Relay Max');
      if (!phone) await expect.poll(() => page.locator('.topbar .video-chip').getAttribute('aria-label'), { timeout: 20_000 }).toBe('Video: Running');
      await expect.poll(() => page.locator('[data-testid="feed-from-landscape"]').innerText(), { timeout: 20_000 }).toBe('From the Switcher.');
      // ("Not recording.", and after the first walk the last file's name too.)
      await expect.poll(() => page.locator('[data-testid="record-control"] .status-record-state').innerText(), { timeout: 20_000 }).toMatch(/^Not recording\./);
      expect(await page.locator('.status-auto').innerText()).toContain('Off because the Switcher feeds this profile');
      await at('dashboard');

      // 3. The Switcher: not in the menu, its address works as it did, and Relay signs the person in there.
      await page.goto(`${base}/obs/`);
      await expect.poll(() => new URL(page.url()).pathname, { timeout: 20_000 }).toBe('/obs/');
      await expect.poll(() => page.locator('#identity-name').textContent(), { timeout: 20_000 }).toBe(username);
      expect(errors).toEqual([]);
      await page.goBack();
      await page.getByRole('switch', { name: 'Auto go-live' }).waitFor();

      // 4. Settings › Video: what the engine draws and sends, read from it. No OBS setup section.
      await go('Settings');
      await section('Video');
      const form = page.getByRole('form', { name: 'Video settings' });
      await form.waitFor({ timeout: 20_000 });
      expect(await form.getByLabel('Canvas width').inputValue()).toBe('1920');
      expect(await page.getByRole('link', { name: 'OBS setup', includeHidden: true }).count()).toBe(0);
      await at('settings-video');

      // 5. Settings › Health and logs: the numbers and the logs.
      await section('Health and logs');
      await page.locator('.server-obs-card').getByText('30 fps').waitFor({ timeout: 20_000 });
      await page.locator('.logs-card').waitFor();
      await at('settings-health');

      // 6. A show, in test mode. The picture arrives; Record; Test mode; Go live; End stream.
      await status();
      landscape(true);
      await expect.poll(() => page.locator('.feed-card').first().innerText(), { timeout: 20_000 }).toContain('1920×1080');
      expect(session().status).toBe('offline'); // the picture arriving started nothing: auto go-live is off for this profile
      const record = page.locator('[data-testid="record-control"]');
      await record.getByRole('button', { name: 'Record' }).click();
      await expect.poll(() => record.getAttribute('data-state'), { timeout: 20_000 }).toBe('recording');
      await page.getByRole('switch', { name: 'Test mode' }).click();
      await expect.poll(() => session().testMode, { timeout: 20_000 }).toBe(true);
      await page.getByRole('button', { name: 'Go live' }).click();
      await expect.poll(() => session().status, { timeout: 20_000 }).toBe('live');
      await expect.poll(() => page.locator('.status-label').innerText(), { timeout: 20_000 }).toMatch(/LIVE/);
      expect(await page.locator('.status-test').count()).toBe(1); // it says it is a test
      expect(await record.getAttribute('data-state')).toBe('recording'); // going live did not touch the recording
      await at('live-test-mode');

      // 7. And back: End stream takes its second tap; the recording is stopped by its own button.
      await page.getByRole('button', { name: 'End stream' }).click();
      await page.getByRole('button', { name: 'Tap again to end' }).click();
      await expect.poll(() => session().status, { timeout: 30_000 }).toBe('offline');
      await expect.poll(() => page.locator('.status-label').innerText(), { timeout: 20_000 }).toMatch(/Offline/i);
      expect(await record.getAttribute('data-state')).toBe('recording'); // ending the show did not end the recording
      await record.getByRole('button', { name: 'Stop recording' }).click();
      await record.getByRole('button', { name: 'Tap again to stop recording' }).click();
      await expect.poll(() => record.getAttribute('data-state'), { timeout: 20_000 }).toBe('idle');
      await page.getByRole('switch', { name: 'Test mode' }).click();
      await expect.poll(() => session().testMode, { timeout: 20_000 }).toBe(false);
      landscape(false);
      await at('back-offline');
      expect(obs.status()).toMatchObject({ state: 'running', restarts: 0 }); // video ran through all of it
      expect(errors).toEqual([]);
    }, 120_000);
  }
});
