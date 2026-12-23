// Playwright UI test for the two products of one codebase (docs/relay-pro/ONE-APP.md): the same
// web UI bundle served by two Relays as main() builds them, one Relay Pro and one Relay Max, in
// Chromium, at 1280 px and at a phone's width.
//
// RELAY PRO, with every engine setting of Relay Max left on in its environment: its own name
// before and after sign-in, the menu it always had, no engine card, no engine settings, no link
// to /obs/, and not one request for the engine's status on any page.
// RELAY MAX: its own name before and after sign-in, its menu of five, its pages at their old
// addresses, and what an unknown address says.
//
// EDITION_SHOTS_DIR=<folder> also saves a screenshot of each page looked at (for a pull request).
// Skipped with CI_NO_BROWSER=1. Not on Windows (the launcher is a shell script).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SESSION_COOKIE } from '../../../../shared/api.js';
import { EDITION_META, shellNav, type Edition } from '../../../../shared/shell.js';
import type { Role } from '../../../../shared/types.js';
import { loadConfig } from '../../config.js';
import { closeAppDatabase, createServices } from '../../main.js';
import type { AppServices } from '../../services.js';
import { studioOf } from '../../studio/index.js';
import { obsOf } from '../../studio/obs.js';
import { buildApp } from '../app.js';
import { bundleWebUi } from './web-ui-test-helpers.js';

const SHOTS = process.env.EDITION_SHOTS_DIR ?? '';
const WIDTHS = [
  { name: 'desktop', viewport: { width: 1280, height: 900 } },
  { name: 'phone', viewport: { width: 390, height: 844 } },
] as const;

/** What only Relay Max says. ("Advanced Scene Switcher" is an OBS plugin Relay Pro's own help names.) */
const ENGINE_WORDS = /CTD OBS on this server|Relay Max|(?<!Advanced Scene )Switcher|\bOBS feeds\b|Feed it from OBS/i;

/** The web UI's pages besides the dashboard and Settings (web/src/router.tsx). */
const PAGES = ['/chat', '/reports', '/destinations', '/accounts', '/assets', '/profiles', '/profile'];

interface Relay {
  services: AppServices;
  app: FastifyInstance;
  base: string;
}

describe.skipIf(!!process.env.CI_NO_BROWSER || process.platform === 'win32')('Relay Pro and Relay Max in the web UI (Chromium)', () => {
  let dir: string;
  let browser: Browser;
  let pro: Relay;
  let max: Relay;
  const contexts: BrowserContext[] = [];

  async function relay(edition: Edition): Promise<Relay> {
    const services = await createServices(
      loadConfig({ DATA_DIR: path.join(dir, `data-${edition}`), TLS_MODE: 'off', LOG_LEVEL: 'fatal', ...(edition === 'max' ? { RELAY_EDITION: 'max' } : {}) }),
    );
    await services.orchestrators.init();
    const app = await buildApp(services, null);
    return { services, app, base: await app.listen({ host: '127.0.0.1', port: 0 }) };
  }

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-edition-ui-'));
    const webDir = path.join(dir, 'web');
    await bundleWebUi(webDir);
    // Everything that switches the engine on in Relay Max, for both: a launcher that exists (it is
    // never started here) and RELAY_PRO_OBS=1.
    const launcher = path.join(dir, 'ctd-obs-server');
    fs.writeFileSync(launcher, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    vi.stubEnv('WEB_DIR', webDir);
    vi.stubEnv('STUDIO', 'off');
    vi.stubEnv('RELAY_PRO_OBS', '1');
    vi.stubEnv('RELAY_PRO_OBS_CMD', launcher);
    pro = await relay('pro');
    max = await relay('max');
    browser = await chromium.launch();
    if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  }, 120_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    for (const c of contexts) await c.close().catch(() => undefined);
    await browser?.close();
    for (const r of [pro, max]) {
      await r?.app.close();
      await r?.services.orchestrators.shutdown();
      if (r) closeAppDatabase(r.services);
    }
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  let n = 0;
  async function open(r: Relay, viewport: { width: number; height: number }, role: Role | null) {
    // Screenshots are for people to read: twice the pixels when they are asked for.
    const context = await browser.newContext({ viewport, colorScheme: 'dark', deviceScaleFactor: SHOTS ? 2 : 1 });
    contexts.push(context);
    if (role) {
      const user = r.services.repos.users.create({ username: `${role}${n++}`, passwordHash: 'x', role });
      const { token } = r.services.repos.authSessions.create(user.id, { ip: null, userAgent: null });
      await context.addCookies([{ name: SESSION_COOKIE, value: token, url: r.base }]);
    }
    const page = await context.newPage();
    const asked: string[] = [];
    page.on('request', (req) => {
      const u = new URL(req.url());
      if (u.pathname.startsWith('/api/') || u.pathname.startsWith('/obs')) asked.push(`${req.method()} ${u.pathname}`);
    });
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));
    return { page, asked, errors };
  }
  const shot = async (page: Page, name: string) => {
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  };
  const menu = async (page: Page, phone: boolean) => {
    if (phone) await page.getByRole('button', { name: /menu/i }).first().click();
    const labels = await page.locator('a.nav-link:visible').allTextContents();
    if (phone) await page.keyboard.press('Escape');
    return labels.map((l) => l.trim());
  };
  /** The header: what the page says of its edition, how high it is, and whether the menu is in the top bar or under it. */
  const header = (page: Page) =>
    page.evaluate(`(() => {
      const at = (selector) => { const b = document.querySelector(selector).getBoundingClientRect(); return b.width > 0 ? b : null; };
      const nav = at('#main-nav');
      return { edition: document.documentElement.dataset.edition ?? null, height: at('.topbar').height, menu: !nav ? 'closed' : nav.top >= at('.topbar-inner').bottom ? 'under the bar' : 'in the bar' };
    })()`) as Promise<{ edition: string | null; height: number; menu: string }>;
  /** Every word a person can read on the page, and what a screen reader is told. */
  const words = (page: Page) =>
    page.evaluate(
      `[document.title, document.body.innerText, ...[...document.querySelectorAll('[aria-label],[title]')].map((e) => (e.getAttribute('aria-label') || '') + ' ' + (e.getAttribute('title') || ''))].join('\\n')`,
    ) as Promise<string>;

  for (const { name, viewport } of WIDTHS) {
    const phone = name === 'phone';

    it(`Relay Pro, ${name}: its own name, its own menu and sections, nothing of the engine on any page, nothing asked for it`, async () => {
      expect(obsOf(pro.services)).toBeNull();

      // Before signing in.
      const out = await open(pro, viewport, null);
      await out.page.goto(`${pro.base}/login`);
      await out.page.locator('.auth-brand-name').waitFor();
      expect(await out.page.locator('.auth-brand-name').textContent()).toBe('Relay Pro');
      expect(await out.page.locator(`meta[name="${EDITION_META}"]`).count()).toBe(0);
      await shot(out.page, `pro-${name}-sign-in`);

      // The dashboard.
      const t = await open(pro, viewport, 'admin');
      await t.page.goto(pro.base);
      await t.page.getByRole('switch', { name: 'Auto go-live' }).waitFor();
      expect(await t.page.locator('.brand-text').first().textContent()).toBe('Relay Pro');
      expect(await t.page.title()).toMatch(/ · Relay Pro$/);
      expect(await menu(t.page, phone)).toEqual(shellNav('admin', studioOf(pro.services)?.config.enabled === true).map((i) => i.label));
      expect(await header(t.page)).toEqual({ edition: null, height: phone ? 56 : 96, menu: phone ? 'closed' : 'under the bar' });
      expect(await t.page.locator('.server-obs-card').count()).toBe(0);
      expect(await t.page.locator('a[href^="/obs"]').count()).toBe(0);
      expect(await words(t.page)).not.toMatch(ENGINE_WORDS);
      await shot(t.page, `pro-${name}-dashboard`);

      // Settings › OBS: the desktop OBS set-up it always was, with no card for an engine here.
      await t.page.goto(`${pro.base}/settings?tab=obs`);
      await t.page.getByText('Main output (landscape)').waitFor();
      expect(await t.page.locator('a[href^="/obs"]').count()).toBe(0);
      expect(await words(t.page)).not.toMatch(ENGINE_WORDS);
      await shot(t.page, `pro-${name}-settings-obs`);

      // SRT encryption and the OBS webhook are on this tab, as they always were.
      expect(await t.page.locator('.card-title', { hasText: 'SRT encryption' }).count()).toBe(1);
      expect(await t.page.locator('.card-title', { hasText: 'OBS webhook' }).count()).toBe(1);

      // No Recordings page: not in the menu, and its address is the dashboard like any unknown one.
      expect(await t.page.locator('#main-nav').getByRole('link', { name: 'Recordings' }).count()).toBe(0);
      await t.page.goto(`${pro.base}/recordings`);
      await t.page.getByRole('switch', { name: 'Auto go-live' }).waitFor();
      expect(new URL(t.page.url()).pathname).toBe('/');
      await t.page.goto(`${pro.base}/settings?tab=obs`);
      await t.page.getByText('Main output (landscape)').waitFor();

      // Settings is a list of sections in groups, with one for OBS; the section shown is marked.
      expect(await t.page.locator('.sections-group-name').allTextContents()).toEqual(['Streaming', 'OBS', 'Overlays', 'Server', 'You']);
      expect(await t.page.locator('.sections-link[aria-current="page"]').allTextContents()).toEqual(['OBS setup']);
      expect(await t.page.getByRole('tab').count()).toBe(0);
      // No Health and logs section, no Video section, no Video chip; their addresses open General as any unknown one does.
      expect(await t.page.locator('.sections-link', { hasText: 'Health and logs' }).count()).toBe(0);
      expect(await t.page.locator('.sections-link', { hasText: /^Video$/ }).count()).toBe(0);
      await t.page.goto(`${pro.base}/settings?tab=video`);
      await t.page.locator('.page-header h1', { hasText: /^General$/ }).waitFor();
      expect(await t.page.locator('.sections-link[aria-current="page"]').allTextContents()).toEqual(['General']);
      // Settings › API keeps the card for the OBS on a person's own computer.
      await t.page.goto(`${pro.base}/settings?tab=api`);
      await t.page.locator('.card-title', { hasText: 'OBS on your computer' }).waitFor();
      await t.page.goto(`${pro.base}/settings?tab=obs`);
      await t.page.getByText('Main output (landscape)').waitFor();
      expect(await t.page.locator('.video-chip').count()).toBe(0);
      await t.page.goto(`${pro.base}/settings?tab=health`);
      await t.page.locator('.page-header h1', { hasText: /^General$/ }).waitFor();
      expect(await t.page.locator('.sections-link[aria-current="page"]').allTextContents()).toEqual(['General']);
      expect(await t.page.locator('.logs-card, .server-obs-card').count()).toBe(0);

      // Settings › About carries the product's name.
      await t.page.goto(`${pro.base}/settings?tab=about`);
      await t.page.locator('.card-title:visible', { hasText: 'Relay Pro' }).first().waitFor();
      expect(await words(t.page)).not.toMatch(/Relay Max/);

      // Every other page of the web UI and every Settings tab: not a word, not a link.
      const clean = async (where: string) => {
        await t.page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined);
        expect([where, (await words(t.page)).match(ENGINE_WORDS)?.[0] ?? null]).toEqual([where, null]);
        expect([where, await t.page.locator('a[href^="/obs"]').count()]).toEqual([where, 0]);
      };
      for (const address of PAGES) {
        await t.page.goto(`${pro.base}${address}`);
        await t.page.locator('.brand-text').first().waitFor({ state: 'attached' });
        await clean(address);
      }
      // The sections as the page itself lists them, so one added later is walked too.
      await t.page.goto(`${pro.base}/settings`);
      await t.page.locator('.sections-link').first().waitFor({ state: 'attached' });
      const sections = await t.page.locator('.sections-link').evaluateAll((links) => links.map((a) => [a.textContent?.trim() ?? '', a.getAttribute('href') ?? ''] as const));
      expect(sections.length).toBeGreaterThanOrEqual(13);
      for (const [name, href] of sections) {
        if (href.startsWith('/studio/')) continue; // an overlay page: its own tests walk it
        await t.page.goto(`${pro.base}${href}`);
        await t.page.locator('.sections-link[aria-current="page"]', { hasText: new RegExp(`^${name}$`) }).waitFor({ state: 'attached' });
        await clean(`Settings › ${name}`);
      }

      // Not one request for the engine, on any of these pages.
      expect(t.asked.filter((a) => /\/api\/system\/obs|\/api\/system\/logs|\/api\/system\/video|\/api\/system\/record|\/api\/obs-local| \/obs(\/|$)/.test(a))).toEqual([]);
      expect([...out.errors, ...t.errors]).toEqual([]);
    }, 120_000);

    it(`Relay Max, ${name}: its own name before and after sign-in, and its own menu`, async () => {
      expect(obsOf(max.services)).not.toBeNull();

      const out = await open(max, viewport, null);
      await out.page.goto(`${max.base}/login`);
      await out.page.locator('.auth-brand-name').waitFor();
      expect(await out.page.locator('.auth-brand-name').textContent()).toBe('Relay Max');
      expect(await out.page.locator(`meta[name="${EDITION_META}"]`).getAttribute('content')).toBe('max');
      expect(await out.page.title()).toMatch(/Relay Max$/);
      expect(await words(out.page)).not.toMatch(/Relay Pro/);
      await shot(out.page, `max-${name}-sign-in`);

      const t = await open(max, viewport, 'admin');
      await t.page.goto(max.base);
      await expect.poll(() => t.page.title(), { timeout: 20_000 }).toMatch(/^Studio · /); // the Studio is the first page
      expect(await t.page.locator('.brand-text').first().textContent()).toBe('Relay Max');
      expect(await t.page.title()).toMatch(/ · Relay Max$/);
      expect(await menu(t.page, phone)).toEqual(shellNav('admin', studioOf(max.services)?.config.enabled === true, 'max').map((i) => i.label));
      expect(await header(t.page)).toEqual({ edition: 'max', height: phone ? 56 : 48, menu: phone ? 'closed' : 'in the bar' });
      expect(await words(t.page)).not.toMatch(/Relay Pro/);
      // The dashboard, from the header's status chip: the page it was, at an address of its own.
      await t.page.locator('.topbar a.live-pill[href^="/status"]').first().click();
      await t.page.getByRole('switch', { name: 'Auto go-live' }).waitFor();
      expect(new URL(t.page.url()).pathname).toBe('/status');
      expect(await t.page.locator('#main-nav a[aria-current="page"]').textContent()).toBe('Studio');
      // No card for the engine on the dashboard: the chip in the header and Settings › Health and logs have it.
      expect(await t.page.locator('.server-obs-card').count()).toBe(0);
      expect((await words(t.page)).match(/[^.\n]*CTD OBS[^.\n]*/)?.[0] ?? null).toBeNull();
      await shot(t.page, `max-${name}-status`);

      // Every page at the address it always had, with its item of the menu marked, and its tab of
      // the Library or section of Settings. (No overlay pages here: the Studio is off in this test.)
      const marked = async (address: string, item: string | null, section: string | null) => {
        await t.page.goto(`${max.base}${address}`);
        await expect.poll(() => t.page.locator('#main-nav a[aria-current="page"]').allTextContents(), { timeout: 20_000 }).toEqual(item ? [item] : []);
        await expect.poll(() => t.page.locator('.sections a[aria-current="page"]').allTextContents(), { timeout: 20_000 }).toEqual(section ? [section] : []);
        await t.page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined);
        expect([address, await t.page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')]).toEqual([address, true]);
        expect([address, await t.page.locator('h1').count()]).toEqual([address, 1]);
      };
      await marked('/chat', 'Studio', null);
      await marked('/reports', 'Reports', null);
      await marked('/assets', 'Library', 'Assets');
      await shot(t.page, `max-${name}-library-assets`);
      await marked('/recordings', 'Library', 'Recordings');
      for (const [address, section] of [['/destinations', 'Destinations'], ['/accounts', 'Accounts'], ['/profiles', 'Streaming profiles'], ['/profile', 'My account'], ['/settings', 'General'], ['/settings?tab=users', 'Users']] as const) {
        await marked(address, 'Settings', section);
      }
      await shot(t.page, `max-${name}-settings-users`);
      // The Library itself is its first tab; a section with a page of its own, by its name in Settings.
      await marked('/library', 'Library', 'Assets');
      expect(new URL(t.page.url()).pathname).toBe('/assets');
      await marked('/library?tab=recordings', 'Library', 'Recordings');
      await marked('/settings?tab=destinations', 'Settings', 'Destinations');
      expect(new URL(t.page.url()).pathname).toBe('/destinations');
      // An address with no page says so, and leads to the Studio.
      await marked('/nope', null, null);
      await t.page.getByRole('heading', { level: 1, name: 'Page not found' }).waitFor();
      await shot(t.page, `max-${name}-not-found`);
      await t.page.getByRole('link', { name: 'Open the Studio' }).click();
      await expect.poll(() => t.page.title(), { timeout: 20_000 }).toMatch(/^Studio · /);

      // From one section to another by the list itself (behind its button on a phone).
      await t.page.goto(`${max.base}/settings`);
      const list = t.page.getByRole('navigation', { name: 'Settings sections' });
      const toggle = list.locator('.sections-toggle');
      expect(await toggle.isVisible()).toBe(phone);
      if (phone) {
        expect((await toggle.innerText()).replace(/\s+/g, ' ')).toBe('Settings General');
        expect(await list.getByRole('link', { name: 'HTTPS' }).isVisible()).toBe(false);
        await toggle.click();
        await shot(t.page, `max-${name}-settings-list`);
      }
      await list.getByRole('link', { name: 'HTTPS' }).click();
      await t.page.getByRole('heading', { level: 1, name: 'HTTPS' }).waitFor();
      expect(await list.getByRole('link', { name: 'HTTPS' }).isVisible()).toBe(!phone); // and the list is out of the way again
      expect(await t.page.title()).toMatch(/^Settings · HTTPS · /);
      await t.page.goBack();
      await t.page.getByRole('heading', { level: 1, name: 'General' }).waitFor();

      const section = () => t.page.locator('.sections a[aria-current="page"]').textContent();
      // Settings › Health and logs: Relay Max's section, with the Video card and the one log view.
      await t.page.goto(`${max.base}/settings?tab=health`);
      await t.page.locator('#server-obs-card-title').waitFor();
      expect(await t.page.locator('#server-obs-card-title').textContent()).toBe('Video');
      const logs = t.page.locator('section.logs-card');
      await logs.waitFor();
      expect(await logs.innerText()).toContain('Addresses, keys and tokens are masked.');
      expect(await section()).toBe('Health and logs');
      expect((await words(t.page)).match(/[^.\n]*CTD OBS[^.\n]*/)?.[0] ?? null).toBeNull();
      await shot(t.page, `max-${name}-settings-health`);

      // Settings › Video: Relay Max's tab, where Relay Pro has OBS setup. The state card says "video"
      // and "OBS", and there is no switch to run or stop the engine with.
      await t.page.goto(`${max.base}/settings?tab=video`);
      const engine = t.page.locator('section.card', { has: t.page.locator('.card-title', { hasText: /^Video$/ }) });
      await engine.waitFor();
      const said = (await engine.innerText()).replace(/\s+/g, ' ');
      expect(said).toContain('in OBS');
      expect(said).not.toMatch(/CTD OBS/);
      expect(await t.page.getByRole('switch', { name: /Run video/ }).count()).toBe(0);
      expect(await section()).toBe('Video');
      // No OBS setup section, and its address opens General.
      expect(await t.page.getByRole('link', { name: 'OBS setup', includeHidden: true }).count()).toBe(0);
      await shot(t.page, `max-${name}-settings-video-not-running`);
      await t.page.goto(`${max.base}/settings?tab=obs`);
      await t.page.getByRole('heading', { level: 1, name: 'General' }).waitFor();
      expect(await section()).toBe('General');
      expect(await t.page.getByText('Stream key').count()).toBe(0);
      // SRT encryption, which Relay Pro has on OBS setup, is on Remote access here.
      await t.page.goto(`${max.base}/settings?tab=remote`);
      await t.page.locator('.card-title', { hasText: 'SRT encryption' }).first().waitFor();
      // Settings › API: no card about an OBS on a person's own computer.
      await t.page.goto(`${max.base}/settings?tab=api`);
      await t.page.locator('.card-title', { hasText: 'Connect a phone' }).waitFor();
      expect(await t.page.locator('.card-title', { hasText: 'OBS on your computer' }).count()).toBe(0);

      await t.page.goto(`${max.base}/settings?tab=about`);
      await t.page.locator('.card-title:visible', { hasText: 'Relay Max' }).first().waitFor();
      expect(await words(t.page)).not.toMatch(/Relay Pro/);
      await shot(t.page, `max-${name}-settings-about`);

      // Someone who is not an admin: the same five, and in Settings what they may open.
      const op = await open(max, viewport, 'operator');
      await op.page.goto(`${max.base}/settings`);
      await op.page.getByRole('heading', { level: 1 }).waitFor();
      await expect.poll(() => new URL(op.page.url()).pathname, { timeout: 20_000 }).toBe('/profile');
      expect(await menu(op.page, phone)).toEqual(await menu(t.page, phone));
      expect(await op.page.locator('.sections-list a').allTextContents()).toEqual(['My account']);
      for (const address of ['/settings?tab=users', '/destinations']) {
        await op.page.goto(`${max.base}${address}`);
        await op.page.getByText('Admins only').waitFor();
      }
      expect(op.errors).toEqual([]);
      expect([...out.errors, ...t.errors]).toEqual([]);
    }, 120_000);
  }

  it('on a phone, by keyboard: the menu takes and gives back the focus, a page opened from it has it, and a question\'s answer returns it', async () => {
    const { page, errors } = await open(pro, { width: 390, height: 844 }, 'admin');
    await page.goto(`${pro.base}/`);
    const toggle = page.locator('.nav-toggle');
    await toggle.waitFor();
    const focused = () => page.evaluate('document.activeElement === document.body ? "nothing" : document.activeElement.id || document.activeElement.getAttribute("aria-label") || document.activeElement.textContent') as Promise<string>;
    const drawer = page.locator('#main-nav');

    // The first Tab offers the way past the menu.
    await page.keyboard.press('Tab');
    expect(await focused()).toBe('Skip to content');
    await page.keyboard.press('Enter');
    expect(await focused()).toBe('main');

    // Escape: closed, the focus on the menu's button.
    await toggle.focus();
    await page.keyboard.press('Enter');
    await drawer.waitFor({ state: 'visible' });
    await drawer.getByRole('link', { name: 'Chat' }).focus();
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'hidden' });
    expect(await focused()).toBe('Open menu');

    // A press on the page behind it closes it.
    await toggle.click();
    await drawer.waitFor({ state: 'visible' });
    await page.mouse.click(195, 835);
    await drawer.waitFor({ state: 'hidden' });

    // A page opened from it has the focus.
    await toggle.click();
    await drawer.getByRole('link', { name: 'Reports' }).press('Enter');
    await page.waitForURL('**/reports*');
    await drawer.waitFor({ state: 'hidden' });
    await vi.waitFor(async () => expect(await focused()).toBe('main'), 5000);

    // A dialog, and a question inside a card: Escape answers no, and the focus is where it was.
    await page.goto(`${pro.base}/settings?tab=api`);
    const newToken = page.getByRole('button', { name: 'New token' });
    await newToken.press('Enter');
    await page.locator('dialog[open]').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('dialog[open]').waitFor({ state: 'detached' });
    expect(await focused()).toBe('New token');
    await page.goto(`${pro.base}/settings?tab=obs`);
    const regenerate = page.getByRole('button', { name: 'Regenerate passphrase' });
    await regenerate.press('Enter');
    await page.locator('[role=alertdialog]').waitFor();
    expect(await focused()).toBe('Cancel');
    await page.keyboard.press('Escape');
    await page.locator('[role=alertdialog]').waitFor({ state: 'detached' });
    expect(await focused()).toBe('Regenerate passphrase');
    expect(errors).toEqual([]);
  }, 120_000);
});
