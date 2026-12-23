// Playwright UI test for CTD OBS on this server (Relay Max, docs/relay-pro/OBS.md): Relay's
// whole web UI (web/src/main.tsx, bundled with esbuild and served by Relay itself through WEB_DIR)
// against Relay's real app (createServices + buildApp, as main() builds them), with the real
// stand-in CTD OBS (relay/tools/ctd-obs-stub) as its supervised child, in Chromium.
//
// In order: with CTD OBS off the web UI shows nothing of it and asks nothing for it (one read on
// Settings → OBS, where the switch is); switched on, the menu has the item at once and the status
// is read every 5 s, not while the tab is hidden, not on another page; the dashboard card and why
// auto go-live is off; turning it on asks first (the server asks too, where the page did not know
// to); the menu and the card have their place from the first paint; 1280 px and a phone, Night and
// Paper. Skipped with CI_NO_BROWSER=1. Not on Windows (the launcher is a shell script).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SESSION_COOKIE } from '../../../../shared/api.js';
import { shellNav } from '../../../../shared/shell.js';
import type { Role, SessionState } from '../../../../shared/types.js';
import { loadConfig } from '../../config.js';
import { closeAppDatabase, createServices } from '../../main.js';
import type { AppServices } from '../../services.js';
import { studioOf } from '../../studio/index.js';
import { obsLocalOf } from '../../media/obs-local.js';
import { obsOf, type Obs } from '../../studio/obs.js';
import { freePort, waitFor } from '../../studio/test-helpers.js';
import { buildApp } from '../app.js';
import { bundleWebUi } from './web-ui-test-helpers.js';

const STUB = fileURLToPath(new URL('../../../../tools/ctd-obs-stub/ctd-obs-stub.mjs', import.meta.url));
const OBS_STATUS = '/api/system/obs';

describe.skipIf(!!process.env.CI_NO_BROWSER || process.platform === 'win32')('CTD OBS on this server in the web UI (Chromium)', () => {
  let dir: string;
  let services: AppServices;
  let app: FastifyInstance;
  let obs: Obs;
  let base: string;
  let stubPort: number;
  let browser: Browser;
  const contexts: BrowserContext[] = [];

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-obs-ui-'));
    const webDir = path.join(dir, 'web');
    await bundleWebUi(webDir);
    // A launcher as the image has one: a program with no arguments (obs.e2e.test.ts does the same).
    const launcher = path.join(dir, 'ctd-obs-server');
    fs.writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${STUB}" "$@"\n`, { mode: 0o755 });
    stubPort = await freePort();
    vi.stubEnv('WEB_DIR', webDir);
    // 0: this server runs without video until its saved switch is turned on (over the API: Relay Max's
    // web UI has no switch, it runs video always). The tests below turn it on and off that way.
    vi.stubEnv('RELAY_PRO_OBS', '0');
    vi.stubEnv('RELAY_PRO_OBS_CMD', launcher);
    vi.stubEnv('RELAY_PRO_OBS_WEB_PORT', String(stubPort));
    vi.stubEnv('RELAY_PRO_OBS_WS_PORT', String(await freePort()));
    services = await createServices(loadConfig({ DATA_DIR: path.join(dir, 'data'), TLS_MODE: 'off', LOG_LEVEL: 'fatal', RELAY_EDITION: 'max' }));
    await services.orchestrators.init();
    app = await buildApp(services, null);
    base = await app.listen({ host: '127.0.0.1', port: 0 });
    obs = obsOf(services)!;
    obs.start(); // as main() does once Relay listens; it is off, so nothing runs yet
    // A UTF-8 locale, as a person's browser has: in the bare "C" locale of a build machine Chromium
    // can't name a downloaded file that has a letter outside ASCII, and calls it "download".
    browser = await chromium.launch({ env: { ...process.env, LC_ALL: 'C.UTF-8', LANG: 'C.UTF-8' } as Record<string, string> });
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

  let n = 0;
  /** A browser of its own (its own remembered answers), signed in to Relay with this role. */
  async function signedIn(role: Role, viewport = { width: 1280, height: 900 }, colorScheme: 'dark' | 'light' = 'dark') {
    const user = services.repos.users.create({ username: `${role}${n++}`, passwordHash: 'x', role });
    const { token } = services.repos.authSessions.create(user.id, { ip: null, userAgent: null });
    // Screenshots are for people to read: twice the pixels when they are asked for.
    const context = await browser.newContext({ viewport, colorScheme, deviceScaleFactor: process.env.EDITION_SHOTS_DIR ? 2 : 1 });
    contexts.push(context);
    await context.addCookies([{ name: SESSION_COOKIE, value: token, url: base }]);
    await context.clock.install();
    const page = await context.newPage();
    const asked: { method: string; path: string; body: string | null }[] = [];
    const pending = new Set<unknown>();
    page.on('request', (req) => {
      const u = new URL(req.url());
      if (!u.pathname.startsWith('/api/') || u.pathname === '/api/ws') return;
      asked.push({ method: req.method(), path: u.pathname, body: req.postData() });
      pending.add(req);
    });
    page.on('requestfinished', (req) => void pending.delete(req));
    page.on('requestfailed', (req) => void pending.delete(req));
    /** What the page asked for has been answered, and it has had a moment to ask for more. */
    const settled = async () => {
      for (let quiet = 0; quiet < 3; ) {
        await new Promise((r) => setTimeout(r, 15));
        quiet = pending.size === 0 ? quiet + 1 : 0;
      }
    };
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));
    return {
      page,
      context,
      asked,
      errors,
      /** How often the status of CTD OBS was read. */
      reads: () => asked.filter((r) => r.method === 'GET' && r.path === OBS_STATUS).length,
      autoPuts: () => asked.filter((r) => r.method === 'PUT' && r.path === '/api/session/auto').map((r) => JSON.parse(r.body ?? 'null') as unknown),
      settled,
      /** This much time passes in the page, five seconds at a time: its timers run, and what they asked for is answered before the next five. */
      async pass(ms: number) {
        for (let left = ms; left > 0; left -= 5000) {
          await page.clock.runFor(Math.min(left, 5000));
          await settled();
        }
      },
      /** The page's own script, as text (this file is compiled without the browser's types). */
      js: <T>(expression: string) => page.evaluate(expression) as Promise<T>,
    };
  }
  type Tab = Awaited<ReturnType<typeof signedIn>>;

  /** The dashboard: Relay Max has it at /status (the Studio is at /). */
  const dashboard = async (t: Tab) => {
    await t.page.goto(`${base}/status`);
    await t.page.getByRole('switch', { name: 'Auto go-live' }).waitFor();
  };
  const menu = (page: Page) => page.locator('#main-nav a.nav-link').allTextContents();
  const card = (page: Page) => page.locator('.server-obs-card');
  /** EDITION_SHOTS_DIR=<folder> also saves screenshots of the pages looked at (for a pull request). */
  const shots = process.env.EDITION_SHOTS_DIR ?? '';
  const shot = async (page: Page, name: string, fullPage = false) => {
    if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`), fullPage });
  };
  /** The Video chip in Relay's header. */
  const chip = (page: Page) => page.locator('.topbar .video-chip');
  /** Settings › Health and logs, where the Video card is (admins). */
  const healthTab = async (t: Tab) => {
    await t.page.goto(`${base}/settings?tab=health`);
    await card(t.page).waitFor();
  };
  const stub = (p: string, body: unknown) => fetch(`http://127.0.0.1:${stubPort}/__stub/${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const defaultSession = (): SessionState => services.orchestrators.get('default').state();
  const studioOn = () => studioOf(services)?.config.enabled === true;

  it('off (RELAY_PRO_OBS=0): nothing of it on any page, nothing asked for it; Settings › Video asks once and says why', async () => {
    const t = await signedIn('admin');
    await dashboard(t);
    expect(await menu(t.page)).toEqual(shellNav('admin', studioOn(), 'max').map((i) => i.label));
    expect(await menu(t.page)).not.toContain('OBS');
    expect(await card(t.page).count()).toBe(0);
    expect(await t.page.locator('#server-obs-card-title').count()).toBe(0);
    // The stream status card's words are the ones it always had.
    expect(await t.page.locator('.status-auto').textContent()).toContain('Start automatically when video starts arriving');
    expect(await t.page.locator('.status-auto').textContent()).not.toMatch(/OBS feeds|video is sent/i);

    // A minute on the dashboard, then on two other pages: not one request for it.
    await t.pass(60_000);
    for (const label of ['Reports', 'Settings']) {
      await t.page.locator('#main-nav').getByRole('link', { name: label, exact: true }).click();
      await t.pass(30_000);
    }
    expect(t.reads()).toBe(0);
    expect(t.asked.filter((r) => r.path.startsWith(OBS_STATUS))).toEqual([]);

    // Settings › Video says why it is off and the way back: the one read that asks whether it is on, and no more.
    // There is no switch to turn it on with, and no OBS setup section.
    await t.page.goto(`${base}/settings?tab=video`);
    await t.page.getByText('Video is switched off for this server: RELAY_PRO_OBS=0 is set in its environment.').waitFor();
    expect(await t.page.getByRole('switch').count()).toBe(0);
    expect(await t.page.getByRole('button', { name: 'Restart video' }).count()).toBe(0);
    expect(await t.page.getByRole('link', { name: 'OBS setup' }).count()).toBe(0);
    await t.pass(120_000);
    expect(t.reads()).toBe(1);
    expect(await menu(t.page)).not.toContain('OBS');
    expect(t.errors).toEqual([]);
  }, 120_000);

  it('switched on: the menu is the same; the status is read every 5 s on every page (the Video chip), not while the tab is hidden', async () => {
    const t = await signedIn('admin');
    await obs.setEnabled(true);
    await t.page.goto(`${base}/settings?tab=video`);
    await t.page.getByRole('button', { name: 'Restart video' }).waitFor();
    // The menu is the same with video on as with it off.
    await expect.poll(() => menu(t.page)).toEqual(shellNav('admin', studioOn(), 'max').map((i) => i.label));

    await waitFor(() => obs.status().state === 'running', 20_000, 'the stand-in CTD OBS to run');
    await t.pass(5000);
    await t.page.locator('.badge', { hasText: 'Running' }).first().waitFor();

    // Every 5 s while it is on and shown.
    let before = t.reads();
    await t.pass(15_000);
    expect(t.reads() - before).toBe(3);
    // The tab is hidden: nothing is asked. Shown again: asked at once, then every 5 s again.
    const tabIs = (state: 'hidden' | 'visible') => t.js(`Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => '${state}' }); document.dispatchEvent(new Event('visibilitychange'))`);
    await tabIs('hidden');
    before = t.reads();
    await t.pass(60_000);
    expect(t.reads() - before).toBe(0);
    await tabIs('visible');
    await t.settled();
    expect(t.reads() - before).toBe(1);
    await t.pass(10_000);
    expect(t.reads() - before).toBe(3);
    // Every page has the Video chip in its header, so every page reads the status while video is
    // on: still one request each 5 s for the whole page, whatever else on it shows the status.
    await t.page.locator('#main-nav').getByRole('link', { name: 'Reports', exact: true }).click();
    await t.settled();
    before = t.reads();
    await t.pass(60_000);
    expect(t.reads() - before).toBe(12);
    expect(await menu(t.page)).toEqual(shellNav('admin', studioOn(), 'max').map((i) => i.label));
    expect(await chip(t.page).getAttribute('aria-label')).toBe('Video: Running');
    expect(await chip(t.page).getAttribute('href')).toBe('/settings?tab=health'); // an admin's way to the rest
    expect(t.errors).toEqual([]);
  }, 120_000);

  it('Settings › Health and logs has the Video card with the engine’s own numbers; the dashboard says why auto go-live is off and asks before it is turned on', async () => {
    expect(obs.status()).toMatchObject({ enabled: true, state: 'running', profileId: 'default' });
    await stub('health', { fps: 29.97, cpu: 41.2, skippedFrames: 12, outputs: { landscape: 'live', vertical: 'off' }, renderTimeMs: 4.3, renderLagged: 0, encodeLagged: 0, memoryMb: 812, record: { active: false, paused: false, timecode: '' } });
    await waitFor(() => obs.status().health?.cpu === 41.2, 20_000, 'Relay to read the new health report');
    expect(defaultSession().autoGoLive).toBe(false); // the server's rule: off for the profile it feeds
    const t = await signedIn('admin');
    // The dashboard has no card for it any more: the chip in the header, and the rest in Settings.
    await dashboard(t);
    expect(await card(t.page).count()).toBe(0);
    await expect.poll(() => chip(t.page).getAttribute('aria-label')).toBe('Video: Running');
    // Each input card of the profile says where its picture comes from. Nothing to link or unlink.
    const from = (page: Page, feed: 'landscape' | 'vertical') => page.locator(`[data-testid="feed-from-${feed}"]`);
    await from(t.page, 'landscape').waitFor();
    expect(await from(t.page, 'landscape').innerText()).toBe('From OBS.');
    expect(await from(t.page, 'vertical').innerText()).toBe('From OBS.');
    expect(await t.page.getByRole('button', { name: /Unlink|Link to/ }).count()).toBe(0);
    expect(await t.page.locator('.feeds').innerText()).not.toMatch(/Linked to|stream key/);
    // The vertical is offline here: it says what it waits for, in Relay Max's words.
    expect(await t.page.locator('.feed-card').nth(1).innerText()).toContain('Waiting for the vertical picture from OBS.');
    await shot(t.page, 'max-desktop-dashboard-video-chip');
    // An input that was unlinked (an earlier version's button, or the API) says so, and an admin gives it back.
    await obsLocalOf(services)!.setMarked('default', { landscape: false });
    await expect.poll(() => from(t.page, 'landscape').innerText()).toContain('Not fed by OBS: this input was unlinked from it.');
    expect(await t.page.locator('.feed-card').nth(0).innerText()).toContain('Nothing is sending to this input.');
    expect(await t.page.locator('.feed-card').nth(0).innerText()).not.toContain('Waiting for the picture from OBS.');
    await shot(t.page, 'max-desktop-dashboard-input-unlinked');
    await from(t.page, 'landscape').getByRole('button', { name: 'Feed it from OBS' }).click();
    await expect.poll(() => from(t.page, 'landscape').innerText()).toBe('From OBS.');
    expect(services.orchestrators.get('default').state().linkedToServerObs).toEqual(expect.arrayContaining(['landscape', 'vertical']));
    await chip(t.page).click();
    await card(t.page).getByText('30 fps').waitFor({ timeout: 20_000 });
    expect(new URL(t.page.url()).search).toContain('tab=health');
    const text = (await card(t.page).textContent()) ?? '';
    // The engine's new numbers are on it.
    expect(text).toMatch(/Time to draw a frame4\.3 ms/);
    expect(text).toMatch(/Memory812 MB/);
    expect(text).toMatch(/RecordingNot recording/);
    await t.page.locator('.logs-card').waitFor();
    await shot(t.page, 'max-desktop-settings-health-running', true);
    expect(text).toContain('Relay Max');
    expect(text).toContain('Running');
    expect(text).toContain('41%');
    // The outputs are not listed on this card any more: the feed cards say their source.
    expect(text).not.toMatch(/Outputs|Landscape output|Vertical output/);
    // Why it is off, and how to turn it on: on the card and under the switch.
    expect(text).toContain('Auto go-live is off for');
    expect(text).toContain('Video is sent all the time, so Relay doesn’t go live by itself');
    expect(text).toContain(' on the Status page (the stream status in the header opens it); you are asked to confirm.');
    // No button to open OBS there: the menu's item is the way in.
    expect(await card(t.page).getByRole('link', { name: 'Open OBS' }).count()).toBe(0);
    await dashboard(t);
    const auto = t.page.getByRole('switch', { name: 'Auto go-live' });
    expect(await auto.getAttribute('aria-checked')).toBe('false');
    expect(await t.page.locator('.status-auto').textContent()).toContain('Off because OBS feeds this profile and video is sent all the time');

    // Turning it on asks first, says what it means, and nothing is sent until the answer.
    await auto.click();
    const question = t.page.getByRole('alertdialog');
    await question.waitFor();
    expect(await question.textContent()).toMatch(/Turn on auto go-live for .+\?/);
    expect(await question.textContent()).toContain('the show goes live to every enabled destination the next time video starts being sent');
    expect(await question.textContent()).toContain('Turning it on never starts a show by itself');
    await expect.poll(() => t.js('document.activeElement?.textContent')).toBe('Cancel');
    expect(t.autoPuts()).toEqual([]);
    // Escape, like Cancel, changes nothing.
    await t.page.keyboard.press('Escape');
    await expect.poll(() => question.count()).toBe(0);
    await auto.click();
    await question.getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(() => question.count()).toBe(0);
    expect(t.autoPuts()).toEqual([]);
    expect(await auto.getAttribute('aria-checked')).toBe('false');
    expect(defaultSession().autoGoLive).toBe(false);

    // Confirmed: sent with `confirm: true`, on, and the card warns.
    await auto.click();
    await question.getByRole('button', { name: 'Turn on auto go-live' }).click();
    await expect.poll(() => auto.getAttribute('aria-checked')).toBe('true');
    expect(t.autoPuts()).toEqual([{ autoGoLive: true, confirm: true }]);
    expect(defaultSession().autoGoLive).toBe(true);
    await expect.poll(() => question.count()).toBe(0);
    expect(await t.page.locator('.status-auto').textContent()).toContain('On: the show goes live the next time video starts being sent');
    // The Video card warns too, where an admin reads the engine's state.
    await healthTab(t);
    await card(t.page).getByText('Auto go-live is on for').waitFor();
    await dashboard(t);
    // Off again: one click, no question.
    await auto.click();
    await expect.poll(() => auto.getAttribute('aria-checked')).toBe('false');
    expect(t.autoPuts()).toEqual([{ autoGoLive: true, confirm: true }, { autoGoLive: false }]);
    expect(await question.count()).toBe(0);
    expect(defaultSession().autoGoLive).toBe(false);
    expect(t.errors).toEqual([]);
  }, 120_000);

  // docs/relay-pro/ONE-APP.md, build step 7: Record, next to Go live, for admins and operators.
  it('Record on the dashboard: an operator starts, pauses, resumes and stops the recording, with its running time; a phone fits it', async () => {
    const row = (page: Page) => page.locator('[data-testid="record-control"]');
    const said = async (page: Page) => (await row(page).locator('.status-record-state').innerText()).trim();
    // (An earlier test told the stand-in what to report of its recording: from here on it says its own.)
    await stub('health', { record: null });
    await waitFor(() => obs.status().health?.record?.active === false, 20_000, 'the engine to report its recording');
    const t = await signedIn('operator');
    await dashboard(t);
    await expect.poll(() => said(t.page), { timeout: 20_000 }).toBe('Not recording.');
    // In the stream status card, under Go live.
    expect(await t.page.locator('.status-card [data-testid="record-control"]').count()).toBe(1);
    expect(await row(t.page).getByRole('button').allTextContents()).toEqual(['Record']);

    await row(t.page).getByRole('button', { name: 'Record' }).click();
    await expect.poll(() => said(t.page)).toMatch(/^00:00:0\d$/); // after the row's label "Recording": the running time
    expect(await row(t.page).getAttribute('data-state')).toBe('recording');
    await waitFor(() => obs.status().health?.record?.active === true, 5_000, 'the status to say it records');
    expect(await row(t.page).getByRole('button').allTextContents()).toEqual(['Pause', 'Stop recording']);
    // Its time runs: read again from the engine at the page's next look.
    await new Promise((r) => setTimeout(r, 1500));
    await t.pass(5000);
    await expect.poll(() => said(t.page)).toMatch(/^00:00:0[1-9]$/);
    await shot(t.page, 'max-desktop-dashboard-recording');
    // The same dashboard on a phone, while it records: inside the screen. An admin sees the same row.
    const phone = await signedIn('admin', { width: 390, height: 844 });
    await dashboard(phone);
    await expect.poll(() => said(phone.page), { timeout: 20_000 }).toMatch(/^00:00:\d\d$/);
    expect(await phone.js<boolean>('document.documentElement.scrollWidth <= window.innerWidth')).toBe(true);
    await shot(phone.page, 'max-phone-dashboard-recording', true);
    expect(phone.errors).toEqual([]);
    // The chip's page says it too: the Video card's Recording row.
    await healthTab(phone);
    await expect.poll(async () => (await card(phone.page).textContent()) ?? '', { timeout: 20_000 }).toMatch(/RecordingRecording 00:00:\d\d/);

    await row(t.page).getByRole('button', { name: 'Pause' }).click();
    await expect.poll(() => said(t.page)).toMatch(/^Paused at 00:00:\d\d$/);
    expect(await row(t.page).getByRole('button').allTextContents()).toEqual(['Resume', 'Stop recording']);
    await row(t.page).getByRole('button', { name: 'Resume' }).click();
    await expect.poll(() => row(t.page).getAttribute('data-state')).toBe('recording');
    // Stop asks once more (a second tap), so a slip does not cut a recording in two.
    const stop = row(t.page).getByRole('button', { name: 'Stop recording' });
    await stop.click();
    expect(obs.status().health?.record?.active).toBe(true);
    await row(t.page).getByRole('button', { name: 'Tap again to stop recording' }).click();
    await expect.poll(() => said(t.page)).toMatch(/^Not recording\. Last recording: stub-\d+\.mkv$/);
    expect(await row(t.page).getByRole('button').allTextContents()).toEqual(['Record']);
    expect(await row(t.page).innerText()).not.toMatch(/\/recordings|CTD OBS/);
    // No show was started or ended by any of it.
    expect(defaultSession().status).toBe('offline');
    const done = services.repos.audit.list({ limit: 20 }).filter((e) => e.action === 'obs.record').map((e) => e.detail);
    expect(done.reverse()).toEqual(['start', 'pause', 'resume', 'stop']);
    expect(t.errors).toEqual([]);
  }, 120_000);

  // Item V: the Recordings page, for admins and operators.
  it('Recordings: listed with name, date, length and size; an operator downloads, an admin also deletes (asked first); low disk space warns; a phone fits it', async () => {
    const GIB = 1024 ** 3;
    await stub('recording', { name: '2026-12-18 02-00-00.mkv', size: 3 * GIB, duration: 3723, ageMs: 7_200_000 });
    await stub('recording', { name: 'Señal principal #1 (final).mkv', size: 100_000, duration: 61, ageMs: 600_000, pattern: true });
    const rows = (page: Page) => page.locator('[data-testid="recording-row"]');
    const row = (page: Page, name: string) => rows(page).filter({ hasText: name });

    // An operator: the Library's tab, the list, Download, no Delete.
    const op = await signedIn('operator');
    await dashboard(op);
    // The Recording row on the dashboard leads here too.
    expect(await op.page.locator('[data-testid="record-control"]').getByRole('link', { name: 'Recordings' }).getAttribute('href')).toBe('/recordings');
    await op.page.locator('[data-testid="record-control"]').getByRole('link', { name: 'Recordings' }).click();
    await rows(op.page).first().waitFor({ timeout: 20_000 });
    expect(new URL(op.page.url()).pathname).toBe('/recordings');
    expect(await op.page.getByRole('heading', { level: 1, name: 'Recordings' }).count()).toBe(1);
    // It is a tab of the Library.
    expect(await op.page.locator('#main-nav a[aria-current="page"]').textContent()).toBe('Library');
    expect(await op.page.locator('.sections-library .tabs a[aria-current="page"]').textContent()).toBe('Recordings');
    const big = (await row(op.page, '2026-12-18 02-00-00.mkv').innerText()).replace(/\s+/g, ' ');
    expect(big).toContain('1:02:03');
    expect(big).toContain('3 GB');
    // The file's own date (made just now, last written two hours ago), not a date written into the test.
    const day = (ms: number) => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    expect([day(Date.now()), day(Date.now() - 7_200_000)].some((d) => big.includes(d)), big).toBe(true);
    expect(await op.page.locator('[data-testid="recordings-free"]').innerText()).toMatch(/ free of /);
    expect(await op.page.getByRole('button', { name: 'Delete' }).count()).toBe(0);
    // A download is the browser's own: a link with the file's name, and the bytes are the file's.
    const link = row(op.page, 'Señal principal #1 (final).mkv').getByRole('link', { name: 'Download' });
    expect(await link.getAttribute('href')).toBe('/api/system/recordings/Se%C3%B1al%20principal%20%231%20(final).mkv');
    const [download] = await Promise.all([op.page.waitForEvent('download'), link.click()]);
    expect(download.suggestedFilename()).toBe('Señal principal #1 (final).mkv');
    const saved = path.join(dir, 'downloaded.mkv');
    await download.saveAs(saved);
    const bytes = fs.readFileSync(saved);
    expect(bytes.length).toBe(100_000);
    expect(bytes.readUInt32BE(99_996)).toBe(99_996); // the file's own bytes, to the last
    expect(op.errors).toEqual([]);

    // An admin: the same list, with Delete, which asks first.
    const t = await signedIn('admin');
    await t.page.goto(`${base}/recordings`);
    await rows(t.page).first().waitFor({ timeout: 20_000 });
    await shot(t.page, 'max-desktop-recordings');
    const count = await rows(t.page).count();
    const del = row(t.page, 'Señal principal #1 (final).mkv').getByRole('button', { name: 'Delete Señal principal #1 (final).mkv' });
    await del.click();
    // A dialog names the file and what happens; the focus is on Cancel, and nothing is deleted yet.
    const ask = t.page.getByRole('alertdialog', { name: 'Delete "Señal principal #1 (final).mkv"?' });
    await ask.getByText('Download it first if you want to keep it.').waitFor({ timeout: 10_000 });
    expect(await ask.locator(':focus').textContent()).toBe('Cancel');
    expect(await rows(t.page).count()).toBe(count);
    await ask.getByRole('button', { name: 'Delete recording' }).click();
    await expect.poll(() => rows(t.page).count(), { timeout: 20_000 }).toBe(count - 1);
    expect(await row(t.page, 'Señal principal #1 (final).mkv').count()).toBe(0);
    expect(services.repos.audit.list({ limit: 5 }).find((e) => e.action === 'obs.recording.delete')?.detail).toBe('Señal principal #1 (final).mkv');

    // The disk runs low: the page says so at its next look, with what to do.
    await stub('recording', { freeBytes: 2 * GIB });
    await t.pass(10_000);
    const low = t.page.locator('[data-testid="recordings-low-space"]');
    await low.waitFor({ timeout: 20_000 });
    expect(await low.innerText()).toContain('The disk is nearly full.');
    expect(await low.innerText()).toMatch(/^2 GB free/);
    await shot(t.page, 'max-desktop-recordings-low-space');
    // On a phone, with a long file name: inside the screen.
    await stub('recording', { name: `${'a very long recording name '.repeat(6)}.mkv`, size: 5000, duration: 5 });
    const phone = await signedIn('admin', { width: 390, height: 844 });
    await phone.page.goto(`${base}/recordings`);
    await rows(phone.page).first().waitFor({ timeout: 20_000 });
    expect(await phone.js<boolean>('document.documentElement.scrollWidth <= window.innerWidth')).toBe(true);
    expect(await phone.js<boolean>(`[...document.querySelectorAll('.recording-row *')].every((el) => { const b = el.getBoundingClientRect(); return b.width === 0 || b.right <= innerWidth + 1; })`)).toBe(true);
    await shot(phone.page, 'max-phone-recordings', true);
    expect((await phone.page.locator('main').innerText()).match(/[^.\n]*CTD OBS[^.\n]*/)?.[0] ?? null).toBeNull();
    await stub('recording', { freeBytes: null });
    expect([...t.errors, ...phone.errors]).toEqual([]);
  }, 120_000);

  it('where the page does not know CTD OBS feeds the profile, the server asks: the same question, nothing changed before it', async () => {
    const t = await signedIn('operator');
    // The status of CTD OBS can't be read in this browser: the page can't tell which profile it feeds.
    await t.page.route(`**${OBS_STATUS}`, (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Internal error' }) }));
    await dashboard(t);
    const auto = t.page.getByRole('switch', { name: 'Auto go-live' });
    await auto.click();
    const question = t.page.getByRole('alertdialog');
    await question.waitFor();
    expect(t.autoPuts()).toEqual([{ autoGoLive: true }]); // sent without it, refused (409 confirm_required)
    expect(defaultSession().autoGoLive).toBe(false);
    expect(await auto.getAttribute('aria-checked')).toBe('false');
    await question.getByRole('button', { name: 'Turn on auto go-live' }).click();
    await expect.poll(() => auto.getAttribute('aria-checked')).toBe('true');
    expect(t.autoPuts()).toEqual([{ autoGoLive: true }, { autoGoLive: true, confirm: true }]);
    expect(defaultSession().autoGoLive).toBe(true);
    await auto.click();
    await expect.poll(() => defaultSession().autoGoLive).toBe(false);
    expect(t.errors).toEqual([]);
  }, 60_000);

  it('an operator has the chip and the menu item, with no card and no Restart; a problem the engine reports is one word on the chip and said in words to an admin', async () => {
    const t = await signedIn('operator');
    await dashboard(t);
    // An operator has the chip (a status, not a link: that section of Settings is the admins') and the same menu.
    await expect.poll(() => chip(t.page).getAttribute('aria-label')).toBe('Video: Running');
    expect(await chip(t.page).getAttribute('href')).toBeNull();
    expect(await chip(t.page).getAttribute('role')).toBe('status');
    expect(await menu(t.page)).toEqual(shellNav('operator', studioOn(), 'max').map((i) => i.label));
    expect(await card(t.page).count()).toBe(0);
    expect(await t.page.getByRole('button', { name: 'Restart video' }).count()).toBe(0);
    const admin = await signedIn('admin');
    await healthTab(admin);
    await card(admin.page).getByText('30 fps').waitFor({ timeout: 20_000 });
    // The vertical output fails: CTD OBS's health check says "not OK" while it keeps running.
    await stub('health', { outputs: { landscape: 'live', vertical: 'error' } });
    await waitFor(() => obs.status().health?.ok === false, 20_000, 'the health report to say not OK');
    await t.pass(5000);
    await admin.pass(5000);
    // The operator's chip says so in one word; the admin's card says what, in words.
    await expect.poll(() => chip(t.page).getAttribute('aria-label')).toBe('Video: Problem');
    await card(admin.page).getByText('Video reports a problem: the vertical output has an error.').waitFor();
    expect(await card(admin.page).locator('.card-actions .badge').textContent()).toBe('Problem');
    expect(await card(admin.page).locator('.server-obs-health').getAttribute('role')).toBe('status');
    expect(await chip(admin.page).getAttribute('aria-label')).toBe('Video: Problem');
    expect(admin.errors).toEqual([]);
    await stub('health', { outputs: { landscape: 'live', vertical: 'off' } });
    await waitFor(() => obs.status().health?.ok === true, 20_000, 'the health report to say OK again');
    // OBS inside the engine still loading (the engine answers, its health says "starting"): a normal
    // start, so the chip and the badge say Starting, not Problem, and the line says what goes on.
    await stub('health', { unhealthy: ['starting'] });
    await waitFor(() => obs.status().health?.obs === 'starting', 20_000, 'the health report to say OBS is starting');
    await t.pass(5000);
    await admin.pass(5000);
    await expect.poll(() => chip(t.page).getAttribute('aria-label')).toBe('Video: Starting');
    await expect.poll(() => card(admin.page).locator('.card-actions .badge').textContent()).toBe('Starting');
    await card(admin.page).getByText('Video is starting. Its outputs are not sending yet.').waitFor();
    await stub('health', { unhealthy: [] });
    await waitFor(() => obs.status().health?.ok === true, 20_000, 'the health report to say OK again');
    expect(t.errors).toEqual([]);
  }, 90_000);

  it('from the first paint: the menu is drawn once with the item, the Video card has its place before its status is read, and the dashboard\'s words are the final ones', async () => {
    const t = await signedIn('admin');
    await healthTab(t); // this browser now remembers that video is on
    await card(t.page).getByText('30 fps').waitFor({ timeout: 20_000 });

    // Load the page again, with the status slow to arrive.
    let release: () => void = () => undefined;
    let held = new Promise<void>((resolve) => (release = resolve));
    await t.page.route(`**${OBS_STATUS}`, async (route) => {
      await held;
      await route.continue();
    });
    await t.page.addInitScript(`
      window.__menus = [];
      new MutationObserver(() => {
        const labels = [...document.querySelectorAll('#main-nav a.nav-link')].map((a) => a.textContent);
        if (labels.length) window.__menus.push(labels.join('|'));
      }).observe(document, { childList: true, subtree: true });
    `);
    await t.page.goto(`${base}/settings?tab=health`);
    await card(t.page).getByText('Checking video…').waitFor();
    const box = () =>
      t.js<{ height: number; gap: number; top: number }>(`(() => {
        const el = document.querySelector('.server-obs-card');
        const next = el.nextElementSibling;
        const top = (node) => Math.round(node.getBoundingClientRect().top + scrollY);
        return { height: Math.round(el.getBoundingClientRect().height), gap: top(next) - top(el), top: top(el) };
      })()`);
    const waiting = await box();
    expect(await card(t.page).getAttribute('aria-busy')).toBe('true');
    // Until it is read the chip claims nothing either.
    expect(await chip(t.page).count()).toBe(0);
    release();
    await card(t.page).getByText('30 fps').waitFor({ timeout: 20_000 });
    await card(t.page).getByText('Auto go-live is off for').waitFor();
    // Nothing moved when its status arrived: the card is where it was and the size it was, and so
    // is the log view under it.
    expect(await box()).toEqual(waiting);

    // The dashboard, with the status slow again: the words under the auto go-live switch are the
    // final ones already (this browser remembers which profile OBS feeds), and the stream
    // status card does not change its height when the status arrives.
    held = new Promise<void>((resolve) => (release = resolve));
    await dashboard(t);
    const statusHeight = () => t.js<number>(`Math.round(document.querySelector('.status-card').getBoundingClientRect().height)`);
    const before = await statusHeight();
    expect(await t.page.locator('.status-auto').textContent()).toContain('Off because OBS feeds this profile');
    release();
    await expect.poll(() => chip(t.page).getAttribute('aria-label')).toBe('Video: Running');
    expect(await statusHeight()).toBe(before);

    // Every time the menu was drawn it was the whole menu.
    const menus = await t.js<string[]>('[...new Set(window.__menus)]');
    expect(menus).toEqual([shellNav('admin', studioOn(), 'max').map((i) => i.label).join('|')]);

    // 1280 px: every item on one row, nothing cut off or scrolled sideways.
    const row = await t.js<{ rows: number; fits: boolean; right: number; width: number; sideways: boolean }>(`(() => {
      const inner = document.querySelector('#main-nav .nav-inner');
      const links = [...inner.querySelectorAll('a.nav-link')].map((a) => a.getBoundingClientRect());
      return { rows: new Set(links.map((b) => Math.round(b.top))).size, fits: inner.scrollWidth <= inner.clientWidth, right: Math.round(Math.max(...links.map((b) => b.right))), width: innerWidth, sideways: document.documentElement.scrollWidth > innerWidth };
    })()`);
    expect(row).toMatchObject({ rows: 1, fits: true, width: 1280, sideways: false });
    expect(row.right).toBeLessThanOrEqual(1280);
    expect(t.errors).toEqual([]);
  }, 90_000);

  it('a phone, Night and Paper: Health and logs, the dashboard and the Settings section fit the screen, in the theme’s own colours', async () => {
    const colours: string[] = [];
    for (const scheme of ['dark', 'light'] as const) {
      const t = await signedIn('admin', { width: 390, height: 844 }, scheme);
      await healthTab(t);
      await card(t.page).getByText('30 fps').waitFor({ timeout: 20_000 });
      // The log view is there too: the video log, with a line far wider than a phone, which
      // scrolls inside its box and not the page. (Relay's own log is empty at this test's log level.)
      await stub('log', { lines: ['02:00:00.001: stand-in: started', `02:00:00.002: ${'a very long line '.repeat(30)}`] });
      const logs = t.page.locator('.logs-card');
      await logs.getByText('Nothing has been logged since Relay started.').waitFor({ timeout: 20_000 });
      await logs.getByRole('tab', { name: 'Video' }).click();
      await logs.getByRole('button', { name: 'Refresh' }).click();
      await logs.locator('.log-view').waitFor({ timeout: 20_000 });
      // (The lines read when the tab opened are on screen until the refresh is answered.)
      await expect.poll(() => logs.locator('.log-view').textContent(), { timeout: 20_000 }).toContain('02:00:00.001: stand-in: started');
      expect(await t.js<boolean>(`(() => { const el = document.querySelector('.log-view'); return el.scrollWidth > el.clientWidth && el.getBoundingClientRect().right <= innerWidth; })()`)).toBe(true);
      if (scheme === 'dark') await shot(t.page, 'max-phone-settings-health-running', true);
      const fit = () =>
        t.js<{ sideways: boolean; outside: string[] }>(`(() => {
          const wide = [...document.querySelectorAll('.card, .card *')].filter((el) => {
            const b = el.getBoundingClientRect();
            return b.width > 0 && (b.right > innerWidth + 1 || b.left < -1);
          });
          return { sideways: document.documentElement.scrollWidth > innerWidth + 1, outside: wide.slice(0, 5).map((el) => String(el.className)) };
        })()`);
      expect(await fit(), `health and logs, ${scheme}`).toEqual({ sideways: false, outside: [] });
      // The card's header is a column on a phone: the badge sits right under the subtitle, with
      // no empty band between them (a general heading rule once made one of 146 px).
      const gap = await t.js<number>(`(() => {
        const head = document.querySelector('.server-obs-card > .card-header');
        const text = head.querySelector('.card-header-text').getBoundingClientRect();
        const actions = head.querySelector('.card-actions').getBoundingClientRect();
        const last = [...head.querySelector('.card-header-text').children].at(-1).getBoundingClientRect();
        return Math.round(Math.max(actions.top - last.bottom, text.bottom - last.bottom));
      })()`);
      expect(gap, `gap under the card's subtitle, ${scheme}`).toBeLessThanOrEqual(24);
      colours.push(await t.js<string>(`(() => { const css = getComputedStyle(document.querySelector('.server-obs-card')); return css.backgroundColor + ' ' + css.color; })()`));
      // The dashboard, and the question on a phone: inside the screen, both answers reachable.
      await dashboard(t);
      expect(await fit(), `dashboard, ${scheme}`).toEqual({ sideways: false, outside: [] });
      await t.page.getByRole('switch', { name: 'Auto go-live' }).click();
      await t.page.getByRole('alertdialog').waitFor();
      expect(await fit(), `the question, ${scheme}`).toEqual({ sideways: false, outside: [] });
      await t.page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();

      await t.page.goto(`${base}/settings?tab=video`);
      await t.page.getByRole('button', { name: 'Restart video' }).waitFor();
      await t.page.getByRole('form', { name: 'Video settings' }).waitFor();
      expect(await fit(), `settings, ${scheme}`).toEqual({ sideways: false, outside: [] });
      expect(t.errors).toEqual([]);
    }
    expect(colours[0]).not.toBe(colours[1]); // Night and Paper are not the same card
  }, 120_000);

  it('a phone, no graphics card: the vertical feed card says "Made by Relay from the landscape picture (no graphics card)." in full; the camera notes are at the vertical switch in Settings › Video', async () => {
    const t = await signedIn('admin', { width: 390, height: 844 });
    // What the status says on a server without a graphics card (the stand-in here has one): the same answer, with those fields.
    let noGpu: Record<string, unknown> = { verticalCanvas: false };
    let made: unknown = { state: 'running', message: null };
    let drawnFps: number | null = null;
    await t.page.route(`**${OBS_STATUS}`, async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const res = await route.fetch();
      const body = (await res.json()) as Record<string, any>;
      if (body.health) body.health = { ...body.health, renderer: 'software', rendererName: 'llvmpipe (LLVM 19.1.7, 256 bits)', ...noGpu, outputs: { ...body.health.outputs, ...(noGpu.verticalCanvas === false ? { vertical: 'off' } : {}) } };
      if (made) body.verticalFromLandscape = made;
      if (body.health && drawnFps !== null) body.health.fps = drawnFps;
      await route.fulfill({ response: res, json: body });
    });
    // The landscape input as Relay measures it while CTD OBS sends: online, 30 fps. Nothing sends in
    // this test, so the media server's word for it is given here, as it would arrive. Auto go-live is off.
    expect(defaultSession().autoGoLive).toBe(false);
    const offline = services.media.feed('default', 'landscape');
    services.bus.emit('feed', { ...offline, online: true, since: new Date().toISOString(), video: { codec: 'h264', width: 1280, height: 720, fps: 30 }, audio: { codec: 'aac' } });
    const fit = () =>
      t.js<{ sideways: boolean; outside: string[]; cut: boolean }>(`(() => {
        const wide = [...document.querySelectorAll('.card, .card *')].filter((el) => {
          const b = el.getBoundingClientRect();
          return b.width > 0 && (b.right > innerWidth + 1 || b.left < -1);
        });
        const notes = [...document.querySelectorAll('.feed-from, [data-testid="video-vertical-note"], .server-obs-repeats, .server-obs-stats dd')];
        return { sideways: document.documentElement.scrollWidth > innerWidth + 1, outside: wide.slice(0, 5).map((el) => String(el.className)), cut: notes.some((el) => el.scrollWidth > el.clientWidth + 1) };
      })()`);
    const from = (feed: 'landscape' | 'vertical') => t.page.locator(`[data-testid="feed-from-${feed}"]`);
    const note = t.page.locator('[data-testid="video-vertical-note"]');
    // The dashboard: where each picture comes from. The vertical is Relay's own, said in full.
    await dashboard(t);
    await expect.poll(() => from('vertical').innerText(), { timeout: 20_000 }).toBe('Made by Relay from the landscape picture (no graphics card).');
    expect(await from('landscape').innerText()).toBe('From OBS.');
    // No vertical picture arrives in this test: the card waits for Relay's, not OBS's.
    expect(await t.page.locator('.feed-card').nth(1).innerText()).toContain('Waiting for the vertical picture Relay makes from the landscape.');
    expect(await fit()).toEqual({ sideways: false, outside: [], cut: false });
    await shot(t.page, 'max-phone-dashboard-no-graphics-card', true);
    // The camera this server supports, said once, next to the vertical switch.
    await t.page.goto(`${base}/settings?tab=video`);
    await note.waitFor({ timeout: 20_000 });
    expect(await note.innerText()).toBe('A 720p camera is the supported setup without a graphics card.');
    expect(await fit()).toEqual({ sideways: false, outside: [], cut: false });
    // The Video card of Health and logs keeps "Software rendering" and has neither outputs nor these notes.
    await healthTab(t);
    await card(t.page).getByText('Software rendering (no GPU)').waitFor({ timeout: 20_000 });
    expect(await card(t.page).innerText()).not.toMatch(/Outputs|made by Relay|720p camera/i);
    expect(await fit()).toEqual({ sideways: false, outside: [], cut: false });

    // Video draws fewer frames than it sends: said only where Relay has measured what arrives.
    drawnFps = 26.3;
    await t.pass(5000);
    const repeats = card(t.page).locator('.server-obs-repeats');
    await repeats.waitFor({ timeout: 20_000 });
    expect(await repeats.textContent()).toBe(
      'Video draws 26.3 frames a second but sends 30: about 1 frame in 8 is a repeat. Relay counts the frames sent, so the frame rates on its feed and destination cards still read 30.',
    );
    expect(await card(t.page).locator('.server-obs-stats').textContent()).toContain('26.3 fps drawn, 30 fps sent');
    expect(await fit()).toEqual({ sideways: false, outside: [], cut: false });
    // It keeps up again: the row reads its own frame rate and the line is gone.
    drawnFps = 30;
    await t.pass(5000);
    await repeats.waitFor({ state: 'detached', timeout: 20_000 });
    drawnFps = null;
    services.bus.emit('feed', { ...offline });
    expect(defaultSession().status).toBe('offline'); // the feed coming and going started no show

    // Someone turned the vertical canvas on: the vertical is OBS's again, and its own warning is at the switch, in full.
    noGpu = { verticalCanvas: true };
    made = null;
    await dashboard(t);
    await expect.poll(() => from('vertical').innerText(), { timeout: 20_000 }).toBe('From OBS.');
    await t.page.goto(`${base}/settings?tab=video`);
    await note.waitFor({ timeout: 20_000 });
    expect(await note.innerText()).toBe('Without a graphics card, a 720p camera is the supported setup. Both formats at once also need 24 fps and use most of this server.');
    expect(await fit()).toEqual({ sideways: false, outside: [], cut: false });
    // The canvas off with nobody making the vertical: the card says so and where it is turned on.
    noGpu = { verticalCanvas: false };
    await dashboard(t);
    await expect.poll(() => from('vertical').innerText(), { timeout: 20_000 }).toBe('From OBS, whose vertical canvas is off. Turn on the vertical canvas in Settings › Video.');
    expect(await fit()).toEqual({ sideways: false, outside: [], cut: false });
    expect(t.errors).toEqual([]);
  }, 120_000);

  it('a phone, test mode on, a long profile name: nothing in the top bar covers anything else', async () => {
    // Found on the dev machine: at 390 px the profile button ran over the TEST pill. Its box was
    // squeezed to nothing between the pills, and the button stuck out of it.
    services.repos.profiles.update('default', { name: 'Friday Night Showcase' });
    services.orchestrators.get('default').setTestMode(true);
    try {
      for (const width of [390, 360, 320]) {
        const t = await signedIn('admin', { width, height: 844 });
        await dashboard(t);
        await t.page.locator('.live-pill.is-test').waitFor({ timeout: 20_000 });
        const measure = () =>
          t.js<{ overlaps: string[]; outside: string[]; names: string[]; profile: number; test: number }>(`(() => {
            const items = [...document.querySelectorAll('.topbar-inner > *')]
              .map((el) => ({ el, b: (el.querySelector('.profile-button') ?? el).getBoundingClientRect(), name: String(el.className).split(' ').slice(0, 2).join('.') }))
              .filter((x) => x.b.width > 0 && !x.name.startsWith('spacer'));
            const overlaps = [];
            for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
              const a = items[i].b, b = items[j].b;
              if (a.right > b.left + 0.5 && b.right > a.left + 0.5) overlaps.push(items[i].name + ' over ' + items[j].name);
            }
            const outside = items.filter((x) => x.b.right > innerWidth + 0.5 || x.b.left < -0.5).map((x) => x.name);
            return { overlaps, outside, names: items.map((x) => x.name), profile: document.querySelector('.profile-button').getBoundingClientRect().width, test: document.querySelector('.live-pill.is-test').getBoundingClientRect().width };
          })()`);
        // As it is (offline), and as it is while a show runs: "LIVE" and the running clock, the widest the status pill gets.
        for (const state of ['offline', 'live'] as const) {
          if (state === 'live') {
            await t.js(`(() => {
              const pill = [...document.querySelectorAll('.topbar-inner > .live-pill')].find((el) => !el.classList.contains('is-test'));
              pill.classList.add('is-live');
              pill.lastChild.textContent = 'LIVE';
              pill.insertAdjacentHTML('beforeend', '<span class="live-elapsed">01:23:45</span>');
            })()`);
          }
          const bar = await measure();
          expect(bar.names, `top bar at ${width}px, ${state}`).toEqual(expect.arrayContaining(['profile-switcher', 'live-pill.is-test']));
          expect({ overlaps: bar.overlaps, outside: bar.outside }, `top bar at ${width}px, ${state}`).toEqual({ overlaps: [], outside: [] });
          // The profile button keeps its arrow and a touch target; the TEST pill keeps at least its flask.
          expect(bar.profile, `profile button at ${width}px, ${state}`).toBeGreaterThanOrEqual(40);
          expect(bar.test, `TEST pill at ${width}px, ${state}`).toBeGreaterThanOrEqual(30);
        }
        expect(t.errors).toEqual([]);
      }
    } finally {
      services.orchestrators.get('default').setTestMode(false);
      services.repos.profiles.update('default', { name: 'Main' });
    }
  }, 120_000);

  it('a wide window: the header is one row of 48 px with the whole menu in it, whatever else is in the bar, and the Tab key goes through it from left to right', async () => {
    services.repos.profiles.update('default', { name: 'Friday Night Showcase' });
    services.orchestrators.get('default').setTestMode(true);
    try {
      const t = await signedIn('admin', { width: 1440, height: 900 });
      await dashboard(t);
      await t.page.locator('.live-pill.is-test').waitFor({ timeout: 20_000 });
      const measure = () =>
        t.js<{ height: number; overlaps: string[]; outside: string[]; backwards: string[]; gaps: string[]; menu: string[]; cut: boolean; profile: number; names: string[]; edges: number[] }>(`(() => {
          const items = [...document.querySelectorAll('.topbar-inner > *')]
            .map((el) => ({ b: (el.querySelector('.profile-button') ?? el).getBoundingClientRect(), name: String(el.className).split(' ').slice(0, 2).join('.') }))
            .filter((x) => x.b.width > 0);
          const overlaps = [], backwards = [], gaps = [];
          for (let i = 1; i < items.length; i++) {
            if (items[i].b.left < items[i - 1].b.right - 0.5) overlaps.push(items[i - 1].name + ' over ' + items[i].name);
            if (items[i].b.left < items[i - 1].b.left) backwards.push(items[i].name);
            // One free space, after the menu: what is right of it stands together.
            if (i > 2 && items[i].b.left > items[i - 1].b.right + 8.5) gaps.push(items[i - 1].name + ' and ' + items[i].name);
          }
          const row = document.querySelector('#main-nav .nav-inner');
          const edge = row.getBoundingClientRect();
          return {
            height: document.querySelector('.topbar').getBoundingClientRect().height,
            overlaps, backwards, gaps,
            outside: items.filter((x) => x.b.right > innerWidth + 0.5 || x.b.left < -0.5 || x.b.top < 0 || x.b.bottom > 48.5).map((x) => x.name),
            menu: [...row.querySelectorAll('a.nav-link')].filter((a) => { const b = a.getBoundingClientRect(); return b.left >= edge.left - 0.5 && b.right <= edge.right + 0.5; }).map((a) => a.textContent),
            cut: row.scrollWidth > row.clientWidth,
            profile: document.querySelector('.profile-button').getBoundingClientRect().width,
            names: items.map((x) => x.name),
            edges: [items[0].b.left, items.at(-1).b.right].map(Math.round),
          };
        })()`);
      const labels = shellNav('admin', studioOn(), 'max').map((i) => i.label);
      const widths = [1101, 1180, 1279, 1280, 1366, 1439, 1440, 1512, 1728, 1799, 1800, 1920, 2560];
      // As it is (offline, in test mode), and with all there can be: on air with the clock running, another
      // profile on air too, video starting again, a long user name.
      for (const state of ['offline', 'everything'] as const) {
        if (state === 'everything') {
          await t.js(`(() => {
            const pill = [...document.querySelectorAll('.topbar-inner > .live-pill')].find((el) => !el.classList.contains('is-test') && !el.classList.contains('video-chip'));
            if (!document.querySelector('.video-chip')) pill.insertAdjacentHTML('beforebegin', '<a class="live-pill video-chip"><span class="dot"></span><span class="video-chip-name">Video</span><span class="video-chip-state"></span></a>');
            document.querySelector('.video-chip').classList.replace('is-quiet', 'is-warn');
            document.querySelector('.video-chip-state').textContent = 'Restarting';
            pill.classList.add('is-live');
            pill.lastChild.textContent = 'LIVE';
            pill.insertAdjacentHTML('beforeend', '<span class="live-elapsed">01:23:45</span>');
            document.querySelector('.topbar-inner > .spacer').insertAdjacentHTML('afterend', '<a href="/profiles" class="live-pill is-live live-summary"><span class="dot"></span><span class="live-summary-short">2<span class="live-summary-word"> live</span></span><span class="live-summary-long truncate">2 live: Friday Night Showcase · Miami or Bust</span></a>');
            document.querySelector('.user-name').textContent = 'the-friday-night-operator';
          })()`);
        }
        for (const width of widths) {
          await t.page.setViewportSize({ width, height: 900 });
          const bar = await measure();
          const where = `${width}px, ${state}`;
          expect({ where, height: bar.height, overlaps: bar.overlaps, outside: bar.outside, backwards: bar.backwards, gaps: bar.gaps, menu: bar.menu, cut: bar.cut }).toEqual({ where, height: 48, overlaps: [], outside: [], backwards: [], gaps: [], menu: labels, cut: false });
          // The brand and the menu first; the profile keeps its arrow and the start of its name.
          expect(bar.names.slice(0, 3), where).toEqual(['brand', 'nav', 'profile-switcher']);
          expect(bar.profile, where).toBeGreaterThanOrEqual(64);
          // As wide as the window, as the Studio is.
          expect(bar.edges, where).toEqual([16, width - 16]);
        }
        if (state === 'everything') await shot(t.page, 'max-header-everything');
      }
      // One pixel less and it is the menu button's: the bar alone, as on a phone.
      await t.page.setViewportSize({ width: 1100, height: 900 });
      expect(await t.js(`({ height: document.querySelector('.topbar').getBoundingClientRect().height, menu: getComputedStyle(document.querySelector('#main-nav')).display, button: getComputedStyle(document.querySelector('.nav-toggle')).display })`)).toEqual({ height: 56, menu: 'none', button: 'flex' });
      expect(t.errors).toEqual([]);
    } finally {
      services.orchestrators.get('default').setTestMode(false);
      services.repos.profiles.update('default', { name: 'Main' });
    }
  }, 60_000);

  // docs/relay-pro/ONE-APP.md, build step 5: what a person needs of the engine's settings is in Relay.
  it('Settings › Video: the engine\'s settings are read and saved in Relay; a change that needs the show stopped is refused in words and nothing is stopped; the vertical switch asks first under a show', async () => {
    const outputs = () => obs.status().health?.outputs;
    const engineOutputs = async () => ((await (await fetch(`http://127.0.0.1:${stubPort}/healthz`)).json()) as { outputs: Record<string, string> }).outputs;
    await stub('health', { outputs: null, renderer: null, verticalCanvas: null });
    await waitFor(() => obs.status().state === 'running' && outputs()?.landscape !== 'live' && outputs()?.vertical !== 'live', 20_000, 'nothing being sent');

    const t = await signedIn('admin');
    await t.page.goto(`${base}/settings?tab=video`);
    const form = t.page.getByRole('form', { name: 'Video settings' });
    await form.waitFor();
    // The tab is Video, where Relay Pro has OBS setup; nothing here is about an OBS on a person's computer.
    expect(await t.page.locator('.sections-list a[aria-current="page"]').textContent()).toBe('Video');
    expect(await t.page.getByRole('link', { name: 'OBS setup' }).count()).toBe(0);
    expect(await t.page.locator('[data-testid="video-fed-profile"]').innerText()).toMatch(/^OBS feeds .+’s landscape and vertical inputs\.$/);
    expect(await t.page.getByRole('switch', { name: /Run video/ }).count()).toBe(0);
    const save = form.getByRole('button', { name: 'Save' });
    const bitrate = form.getByLabel('Bitrate (kbps)');
    expect(await bitrate.inputValue()).toBe('6000');
    expect(await form.getByLabel('Canvas width').inputValue()).toBe('1920');
    expect(await save.isDisabled()).toBe(true); // nothing changed yet
    await shot(t.page, 'max-desktop-settings-video', true);

    // A change with nothing being sent: saved in the engine, and still there after a reload.
    await bitrate.fill('4500');
    await save.click();
    await t.page.getByText('Video settings saved.').waitFor();
    await form.getByLabel('Channels').selectOption({ label: 'Mono' });
    await save.click();
    await t.page.locator('[data-testid="video-restart-note"]').waitFor();
    expect(await t.page.locator('[data-testid="video-restart-note"]').innerText()).toBe('The sound change is saved. It applies after Restart video.');
    await t.page.reload();
    await form.waitFor();
    expect(await bitrate.inputValue()).toBe('4500');
    expect(await form.getByLabel('Channels').inputValue()).toBe('1');

    // A show starts while the page still shows none (its next look at the status is seconds away):
    // Save is tried, the engine refuses in words, nothing changes and nothing is stopped.
    await bitrate.fill('3000');
    await stub('health', { outputs: { landscape: 'live', vertical: 'live' } });
    await waitFor(() => outputs()?.landscape === 'live' && outputs()?.vertical === 'live', 20_000, 'both outputs to report sending');
    await save.click();
    const refused = t.page.locator('[data-testid="video-save-error"]');
    await refused.waitFor();
    expect(await refused.innerText()).toBe('Stop the show to change the encoder or bitrate. Nothing was changed.');
    expect(await engineOutputs()).toEqual({ landscape: 'live', vertical: 'live' });
    expect(obs.status().state).toBe('running');
    expect(await bitrate.inputValue()).toBe('3000'); // what the person typed is theirs to keep or Reset
    // The same moment, the vertical switch: the page does not know yet that the vertical is being
    // sent, so the server asks, and the page shows its question. Cancel changes nothing.
    expect(await t.page.locator('[data-testid="video-locked"]').count()).toBe(0);
    await form.getByRole('switch', { name: 'Vertical canvas' }).click();
    await form.getByRole('alertdialog').waitFor();
    expect(await form.getByRole('alertdialog').innerText()).toContain('Turning the vertical canvas off ends the vertical picture of the show. Turn it off?');
    expect(obs.status().health?.verticalCanvas).not.toBe(false);
    await form.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();
    expect(await form.getByRole('switch', { name: 'Vertical canvas' }).getAttribute('aria-checked')).toBe('true');

    // Once the page knows a show is on, it says so before Save: which change needs it stopped, in words.
    await t.pass(5000);
    await t.page.locator('[data-testid="video-locked"]').waitFor();
    expect(await t.page.locator('[data-testid="video-locked"]').innerText()).toContain('The landscape and the vertical are being sent.');
    const needed = t.page.locator('[data-testid="video-stop-needed"]');
    expect(await needed.innerText()).toContain('Stop the show to change the encoder or bitrate.');
    expect(await needed.innerText()).toContain('nothing here stops the show');
    expect(await save.isDisabled()).toBe(true);

    // The vertical canvas switch under a show: asked first, the safe answer has the focus, Cancel changes nothing.
    const vertical = form.getByRole('switch', { name: 'Vertical canvas' });
    expect(await vertical.getAttribute('aria-checked')).toBe('true');
    await vertical.click();
    const question = form.getByRole('alertdialog');
    await question.waitFor();
    expect(await question.innerText()).toContain('The vertical is being sent. Turning the vertical canvas off ends the vertical picture of the show. Turn it off?');
    await expect.poll(() => t.js('document.activeElement?.textContent')).toBe('Cancel');
    await shot(t.page, 'max-desktop-settings-video-show-on', true);
    // The same page on a phone, with the show on: inside the screen.
    const phone = await signedIn('admin', { width: 390, height: 844 });
    await phone.page.goto(`${base}/settings?tab=video`);
    await phone.page.getByRole('form', { name: 'Video settings' }).waitFor();
    await phone.page.locator('[data-testid="video-locked"]').waitFor();
    expect(await phone.js<boolean>('document.documentElement.scrollWidth <= window.innerWidth')).toBe(true);
    await shot(phone.page, 'max-phone-settings-video-show-on', true);
    expect(phone.errors).toEqual([]);
    await question.getByRole('button', { name: 'Cancel' }).click();
    expect(await question.count()).toBe(0);
    expect(await vertical.getAttribute('aria-checked')).toBe('true');
    expect(obs.status().health?.verticalCanvas).not.toBe(false);
    expect(await engineOutputs()).toEqual({ landscape: 'live', vertical: 'live' });

    // The show is stopped (by a person, somewhere else): the page follows, and the switch applies at once.
    await stub('health', { outputs: null });
    await waitFor(() => outputs()?.landscape !== 'live' && outputs()?.vertical !== 'live', 20_000, 'nothing being sent');
    await t.pass(5000);
    await expect.poll(() => t.page.locator('[data-testid="video-locked"]').count()).toBe(0);
    await form.getByRole('button', { name: 'Reset' }).click();
    expect(await bitrate.inputValue()).toBe('4500');
    await vertical.click();
    await expect.poll(() => vertical.getAttribute('aria-checked')).toBe('false');
    expect(await form.getByRole('alertdialog').count()).toBe(0);
    await waitFor(() => obs.status().health?.verticalCanvas === false, 5_000, 'Relay to hear the canvas is off');
    await vertical.click();
    await expect.poll(() => vertical.getAttribute('aria-checked')).toBe('true');
    await stub('health', { verticalCanvas: null });

    // Relay can't find out what is being sent (the read fails): the switch is not thrown on a guess,
    // the person is asked in words that say so. Cancel changes nothing.
    const engineCanvas = async () => ((await (await fetch(`http://127.0.0.1:${stubPort}/healthz`)).json()) as { verticalCanvas?: boolean }).verticalCanvas;
    await stub('video', { failReads: 1 });
    await vertical.click();
    await question.waitFor();
    expect(await question.innerText()).toContain('Relay couldn’t check whether the vertical is being sent right now.');
    await question.getByRole('button', { name: 'Cancel' }).click();
    expect(await vertical.getAttribute('aria-checked')).toBe('true');
    expect(await engineCanvas()).not.toBe(false); // the engine itself: still on
    await stub('video', { failReads: 0 });

    // The recording: the engine's own choices by their names; a change is saved for the next recording.
    const format = form.getByLabel('Recording format');
    expect(await format.inputValue()).toBe('mkv');
    expect(await form.getByLabel('Recording quality').locator('option').allInnerTexts()).toEqual(['Same as stream', 'High quality, medium file size', 'Indistinguishable quality, large file size']);
    await format.selectOption({ label: 'MP4 (.mp4)' });
    await save.click();
    await t.page.getByText('Video settings saved.').last().waitFor();
    await t.page.reload();
    await form.waitFor();
    expect(await format.inputValue()).toBe('mp4');
    // A recording runs: said above the form; its format and the picture wait for it, in words, and Save waits.
    await stub('health', { record: { active: true, paused: false, timecode: '00:00:05.000' } });
    await waitFor(() => obs.status().health?.record?.active === true, 20_000, 'the status to say it records');
    await t.pass(5000);
    await t.page.locator('[data-testid="video-locked"]').waitFor();
    expect(await t.page.locator('[data-testid="video-locked"]').innerText()).toBe('A recording is running. The picture, the encoder and the recording’s format and quality can be changed once it is stopped; nothing here stops it.');
    await format.selectOption({ label: 'QuickTime (.mov)' });
    await form.getByLabel('Frame rate').selectOption({ label: '60 fps' });
    expect(await needed.innerText()).toContain('Stop the recording to change the picture size or frame rate.');
    expect(await needed.innerText()).toContain('Stop the recording to change its format or quality.');
    expect(await save.isDisabled()).toBe(true);
    await shot(t.page, 'max-desktop-settings-video-recording', true);
    const recPhone = await signedIn('admin', { width: 390, height: 844 });
    await recPhone.page.goto(`${base}/settings?tab=video`);
    await recPhone.page.getByRole('form', { name: 'Video settings' }).waitFor();
    await recPhone.page.getByLabel('Recording format').scrollIntoViewIfNeeded();
    expect(await recPhone.js<boolean>('document.documentElement.scrollWidth <= window.innerWidth')).toBe(true);
    await shot(recPhone.page, 'max-phone-settings-video-recording', true);
    expect(recPhone.errors).toEqual([]);
    // The recording ends (a person stopped it on the dashboard): the same change can be saved.
    await stub('health', { record: null });
    await waitFor(() => obs.status().health?.record?.active !== true, 20_000, 'the status to say it does not record');
    await t.pass(5000);
    await expect.poll(() => t.page.locator('[data-testid="video-locked"]').count()).toBe(0);
    await form.getByRole('button', { name: 'Reset' }).click();
    await format.selectOption({ label: 'Matroska (.mkv)' });
    await save.click();
    await expect.poll(async () => ((await (await t.page.request.get(`${base}/api/system/video`)).json()) as { recording?: { format: string } }).recording?.format).toBe('mkv');

    // Settings › API has no card about an OBS on a person's own computer, and nothing on these pages names the engine.
    expect((await t.page.locator('main').innerText()).match(/[^.\n]*CTD OBS[^.\n]*/)?.[0] ?? null).toBeNull();
    await t.page.goto(`${base}/settings?tab=api`);
    await t.page.locator('.card-title', { hasText: 'Connect a phone' }).waitFor();
    expect(await t.page.locator('.card-title', { hasText: 'OBS on your computer' }).count()).toBe(0);
    expect(t.errors).toEqual([]);
  }, 120_000);

  it('switched off again: the menu item, the chip and the card are gone, and nothing is read any more', async () => {
    const t = await signedIn('admin');
    await obs.setEnabled(false);
    await waitFor(() => obs.status().state === 'disabled', 40_000, 'the stand-in CTD OBS to stop');
    expect(obs.status()).toMatchObject({ enabled: false, state: 'disabled' });
    await dashboard(t);
    expect(await menu(t.page)).not.toContain('OBS');
    expect(await chip(t.page).count()).toBe(0);
    expect(await card(t.page).count()).toBe(0);
    const before = t.reads();
    await t.pass(60_000);
    expect(t.reads()).toBe(before);
    expect(await t.page.locator('.status-auto').textContent()).toContain('Start automatically when video starts arriving');
    expect(t.errors).toEqual([]);
  }, 120_000);

  // docs/relay-pro/ONE-APP.md, build step 3: while OBS can't be shown, its address is
  // Relay's own page, inside Relay's header. (Video is off when this starts: the test above.)
  it('/obs/ while video is off, stopped or starting: Relay\'s own page, with what can be done; it opens OBS by itself when video runs', async () => {
    const heading = (page: Page) => page.locator('#switcher-wait-title');
    const isStub = async (page: Page) => (await page.title()) === 'CTD OBS (stub)';
    expect(obs.status()).toMatchObject({ enabled: false });

    // Switched off, at a desktop and a phone, for an admin and an operator.
    for (const [name, viewport] of [['desktop', { width: 1280, height: 900 }], ['phone', { width: 390, height: 844 }]] as const) {
      const t = await signedIn('admin', viewport);
      const res = await t.page.goto(`${base}/obs/`);
      expect(res?.status()).toBe(503); // the honest answer, with Relay's page as its body
      await heading(t.page).waitFor();
      // ("Checking video…" for the moment before its first read of the status is answered.)
      await expect.poll(() => heading(t.page).textContent()).toBe('Video is switched off');
      expect(await t.page.locator('.brand-text').first().textContent()).toBe('Relay Max');
      expect(await t.page.getByRole('heading', { level: 1, name: 'OBS' }).count()).toBe(1);
      expect(await t.page.title()).toMatch(/^OBS · .*Relay Max$/);
      // Why, and the way back. Nothing sends the person to a switch: there is none.
      expect(await t.page.locator('.switcher-wait').innerText()).toContain('Video is switched off for this server: RELAY_PRO_OBS=0 is set in its environment. Take that setting away and start Relay Max again to have video back.');
      expect(await t.page.getByRole('link', { name: 'Open Settings' }).count()).toBe(0);
      expect(await t.page.getByRole('button', { name: 'Restart video' }).count()).toBe(0);
      expect(new URL(t.page.url()).pathname).toBe('/obs/'); // the address is not rewritten
      // It is the Studio's: that item of the menu is marked.
      expect(await t.page.locator('#main-nav a.nav-link[aria-current="page"]').allTextContents()).toEqual(['Studio']);
      expect(await t.js<boolean>('document.documentElement.scrollWidth <= window.innerWidth')).toBe(true);
      expect((await t.page.locator('main, #root').first().innerText()).match(/CTD OBS/)).toBeNull();
      await shot(t.page, `max-${name}-switcher-off`);
      expect(t.errors).toEqual([]);
    }
    const op = await signedIn('operator');
    await op.page.goto(`${base}/obs/scenes`); // any address under it
    await heading(op.page).waitFor();
    await expect.poll(() => op.page.locator('.switcher-wait').innerText()).toContain('The person who runs this server can change that.');
    expect(await op.page.getByRole('link', { name: 'Open Settings' }).count()).toBe(0);

    // Switched on: starting, then running. The page that was waiting opens OBS by itself.
    const t = await signedIn('admin');
    await t.page.goto(`${base}/obs/`);
    await heading(t.page).waitFor();
    await obs.setEnabled(true);
    await waitFor(() => obs.status().state === 'running' && obs.status().health?.ok === true, 30_000, 'the stand-in CTD OBS to run and answer');
    await t.pass(5000); // its next read of the status
    await expect.poll(() => isStub(t.page), { timeout: 20_000 }).toBe(true);
    expect(new URL(t.page.url()).pathname).toBe('/obs/');

    // Stopped by an admin while someone has OBS's address open.
    await obs.stopNow();
    const down = await signedIn('admin');
    const res = await down.page.goto(`${base}/obs/`);
    expect(res?.status()).toBe(502);
    expect(res?.headers()['retry-after']).toBe('5');
    await heading(down.page).waitFor();
    await expect.poll(() => heading(down.page).textContent()).toBe('Video is not running');
    const said = await down.page.locator('.switcher-wait').innerText();
    expect(said).toContain('Stopped by an administrator. Restart video to run it again.');
    expect(said).toContain('A show fed by OBS has no picture until video is back.');
    await shot(down.page, 'max-desktop-switcher-not-running');
    // An operator at the same address: told who can, with no button.
    const opDown = await signedIn('operator', { width: 390, height: 844 });
    await opDown.page.goto(`${base}/obs/`);
    await heading(opDown.page).waitFor();
    await expect.poll(() => opDown.page.locator('.switcher-wait').innerText()).toContain('An administrator can restart video.');
    expect(await opDown.page.getByRole('button', { name: 'Restart video' }).count()).toBe(0);
    await shot(opDown.page, 'max-phone-switcher-not-running-operator');

    // The admin restarts video from here: asked first, then OBS opens by itself.
    const restart = down.page.getByRole('button', { name: 'Restart video' });
    await restart.click();
    expect(obs.status().state).toBe('stopped'); // the first click only asks
    await down.page.getByRole('button', { name: /Restart video now\?|Restart video\?/ }).click();
    await waitFor(() => obs.status().state === 'running' && obs.status().health?.ok === true, 30_000, 'the stand-in CTD OBS to run again');
    await down.pass(5000);
    await expect.poll(() => isStub(down.page), { timeout: 20_000 }).toBe(true);
    expect([...t.errors, ...down.errors, ...op.errors, ...opDown.errors]).toEqual([]);
  }, 180_000);
});
