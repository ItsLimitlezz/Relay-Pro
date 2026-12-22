// Playwright UI test of Relay Max's words (docs/relay-pro/ONE-SCREEN.md: "Every word is checked"):
// every page of the web UI and every Settings tab, as an admin and as an operator, read the way a
// person reads them. Nothing on them names the engine, the two products Relay Max is made of, a
// plugin, or an address that could be somebody's own (FORBIDDEN, scripts/max-words-scan.ts).
//
// scripts/max-words.test.ts reads the source, so a message that needs a failure to be seen is
// covered too; this test covers what is put together at run time, and what the server sends.
// Skipped with CI_NO_BROWSER=1. Not on Windows (the launcher is a shell script).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FORBIDDEN } from '../../../../scripts/max-words-scan.js';
import { SESSION_COOKIE } from '../../../../shared/api.js';
import type { Role } from '../../../../shared/types.js';
import { wordsFor } from '../../../../shared/words.js';
import { loadConfig } from '../../config.js';
import { closeAppDatabase, createServices } from '../../main.js';
import type { AppServices } from '../../services.js';
import { buildApp } from '../app.js';
import { bundleWebUi } from './web-ui-test-helpers.js';

const PAGES = ['/', '/status', '/library', '/recordings', '/chat', '/reports', '/destinations', '/accounts', '/assets', '/profiles', '/profile'];

describe.skipIf(!!process.env.CI_NO_BROWSER || process.platform === 'win32')('Every word Relay Max shows (Chromium)', () => {
  let dir: string;
  let services: AppServices;
  let app: FastifyInstance;
  let browser: Browser;
  let base: string;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-max-words-ui-'));
    const webDir = path.join(dir, 'web');
    const launcher = path.join(dir, 'engine');
    fs.writeFileSync(launcher, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    [browser] = await Promise.all([chromium.launch(), bundleWebUi(webDir)]);
    vi.stubEnv('WEB_DIR', webDir);
    vi.stubEnv('STUDIO', 'off');
    vi.stubEnv('RELAY_PRO_OBS', '1');
    vi.stubEnv('RELAY_PRO_OBS_CMD', launcher);
    services = await createServices(loadConfig({ DATA_DIR: path.join(dir, 'data'), TLS_MODE: 'off', LOG_LEVEL: 'fatal', RELAY_EDITION: 'max' }));
    // An audit entry written with the engine's name, as the server writes some.
    services.repos.audit.log({ userId: null, username: null, action: 'obs_relay.update', detail: 'OBS at the address OBS streams from:4455' });
    await services.orchestrators.init();
    app = await buildApp(services, null);
    base = await app.listen({ host: '127.0.0.1', port: 0 });
  }, 120_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    wordsFor('pro'); // createServices said "max"
    await browser?.close();
    await app?.close();
    await services?.orchestrators.shutdown();
    if (services) closeAppDatabase(services);
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  let n = 0;
  async function signIn(role: Role): Promise<Page> {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const user = services.repos.users.create({ username: `${role}${n++}`, passwordHash: 'x', role });
    const { token } = services.repos.authSessions.create(user.id, { ip: null, userAgent: null });
    await context.addCookies([{ name: SESSION_COOKIE, value: token, url: base }]);
    return context.newPage();
  }

  /** Every word on the page: what is shown, closed parts included, and what a pointer or a screen reader gets. */
  const words = async (page: Page): Promise<string[]> =>
    (await page.evaluate(
      `[document.title,
        ...[...document.querySelectorAll('body, details, dialog')].map((e) => e.innerText + '\\n' + [...e.querySelectorAll('details:not([open])')].map((d) => d.textContent).join('\\n')),
        ...[...document.querySelectorAll('[aria-label],[title],[placeholder],[alt]')].flatMap((e) => ['aria-label', 'title', 'placeholder', 'alt'].map((a) => e.getAttribute(a) || ''))].join('\\n').split('\\n')`,
    )) as string[];

  async function clean(page: Page, where: string): Promise<void> {
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined);
    const bad = [...new Set((await words(page)).map((line) => line.trim()).filter((line) => FORBIDDEN.test(line)))];
    expect([where, bad]).toEqual([where, []]);
  }

  it('an admin: every page and every Settings tab', async () => {
    const page = await signIn('admin');
    for (const address of PAGES) {
      await page.goto(`${base}${address}`);
      await page.locator('.brand-text').first().waitFor({ state: 'attached' });
      await clean(page, address);
    }
    await page.goto(`${base}/settings`);
    const tabs = page.getByRole('tablist', { name: 'Settings sections' }).getByRole('tab');
    await tabs.first().waitFor();
    const names = (await tabs.allTextContents()).map((name) => name.trim());
    expect(names.length).toBeGreaterThanOrEqual(12);
    for (const name of names) {
      await tabs.filter({ hasText: new RegExp(`^${name}$`) }).click();
      await clean(page, `Settings › ${name}`);
    }
  }, 120_000);

  it('an operator: every page that is theirs', async () => {
    const page = await signIn('operator');
    for (const address of PAGES) {
      await page.goto(`${base}${address}`);
      await page.locator('.brand-text').first().waitFor({ state: 'attached' });
      await clean(page, `${address} (operator)`);
    }
  }, 60_000);

  it('the form of every platform', async () => {
    const page = await signIn('admin');
    await page.goto(`${base}/destinations`);
    for (const { info } of services.platforms.all()) {
      await page.getByRole('button', { name: 'Add destination' }).first().click();
      const picker = page.locator('.platform-grid button');
      await picker.first().waitFor();
      await picker.filter({ hasText: info.name }).first().click();
      await page.locator('form').first().waitFor();
      await clean(page, `Add destination › ${info.name}`);
      await page.getByRole('button', { name: 'Cancel' }).last().click();
      await page.locator('form').first().waitFor({ state: 'detached' });
    }
  }, 60_000);
});
