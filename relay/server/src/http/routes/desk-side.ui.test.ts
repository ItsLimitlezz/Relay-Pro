// Playwright UI test for the Studio's right column in Relay Max (web/src/components/desk/DeskSide.tsx):
// the real component and Relay's real stylesheet (bundled with esbuild from web/src) in Chromium, with
// the answers of Relay's API made up here (the routes have their own tests: system-video-overlays.test.ts).
// At 300 px, as the column is on a desktop, and as a tab on a phone. Skipped with CI_NO_BROWSER=1.

import fs from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { VideoOverlay, VideoOverlaysResponse } from '../../../../shared/video-overlays.js';
import { dest } from '../../api/test-helpers.js';

const ROOT = path.resolve(import.meta.dirname, '../../../..');
const BASE = 'http://relay.test';

const ENTRY = `
import { createRoot } from 'react-dom/client';
import { DeskSide } from './components/desk/DeskSide';
import { ToastProvider } from './components/Toast';
import './styles.css';
createRoot(document.getElementById('root')).render(<ToastProvider><DeskSide /></ToastProvider>);
`;

/** The page's script and stylesheet. Who is signed in and the live socket are the app's: made up here. */
async function bundle(): Promise<{ js: string; css: string }> {
  const live = await fs.readFile(path.join(ROOT, 'web/src/state/live.tsx'), 'utf8');
  const names = [...live.matchAll(/^export (?:function|const|class) (\w+)/gm)].map((m) => m[1]!);
  const answers: Record<string, string> = {
    useSession: 'null',
    useChat: 'CHAT',
    useLiveStatus: 'true',
    useLiveSocketReady: 'true',
    useLiveActions: 'ACTIONS',
    useDestinationsVersion: '0',
    useAccountsVersion: '0',
    useOpenIssues: 'NONE',
  };
  const stubs: Record<string, string> = {
    live: `const NONE = []; const ACTIONS = { mergeChat() {}, seedSession() {}, patchSession() {} };
      const CHAT = [{ id: 'm1', platform: 'twitch', kind: 'message', author: { name: 'Sam', color: null, badges: [], roles: [] }, text: 'Hello from the chat', fragments: [], ts: '2026-12-01T20:00:00Z', at: '2026-12-01T20:00:00Z' }];
      ${names.map((n) => `export function ${n}() { return ${answers[n] ?? 'undefined'}; }`).join('\n')}`,
    auth: `export const useAuth = () => ({ status: 'authenticated', isAdmin: true, user: { id: 'u1', username: 'alex', role: 'admin' } });
      export const MIN_PASSWORD = 10; export const rememberReturnTo = () => {}; export const takeReturnTo = () => '/'; export const AuthProvider = ({ children }) => children;`,
  };
  const out = await build({
    stdin: { contents: ENTRY, resolveDir: path.join(ROOT, 'web/src'), loader: 'tsx', sourcefile: 'desk-side-entry.tsx' },
    bundle: true,
    write: false,
    outdir: 'out',
    format: 'iife',
    jsx: 'automatic',
    platform: 'browser',
    logLevel: 'silent',
    alias: { '@shared': path.join(ROOT, 'shared') },
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
    external: ['/fonts/*'],
    loader: { '.svg': 'dataurl', '.png': 'dataurl' },
    plugins: [
      {
        name: 'made-up-state',
        setup(b) {
          b.onResolve({ filter: /(\/state|^\.)\/(live|auth)$/ }, (args) => ({ path: args.path.split('/').at(-1)!, namespace: 'stub' }));
          b.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({ contents: stubs[args.path]!, loader: 'js' }));
        },
      },
    ],
  });
  const file = (ext: string) => out.outputFiles.find((f) => f.path.endsWith(ext))!.text;
  return { js: file('.js'), css: file('.css') };
}

const overlay = (name: string, over: Partial<VideoOverlay> = {}): VideoOverlay => ({ id: `id-${name}`, name, width: 1920, height: 1080, updatedAt: null, onProgram: 'absent', problem: null, ...over });

describe.skipIf(!!process.env.CI_NO_BROWSER)("the Studio's right column (Chromium)", () => {
  let browser: Browser;
  let page: Page;
  let files: { js: string; css: string };
  let state: VideoOverlaysResponse;
  let calls: string[];
  let errors: string[];
  /** The next change is refused with this. */
  let refuse: { status: number; body: object } | null;

  beforeAll(async () => {
    [files, browser] = await Promise.all([bundle(), chromium.launch()]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  });

  beforeEach(() => {
    calls = [];
    errors = [];
    refuse = null;
    state = { scene: 'Main', videoProblem: null, overlays: [overlay('lower-third'), overlay('a-very-long-name-for-an-overlay-that-goes-on-and-on-and-on'), overlay('old', { problem: 'Its template is not installed.' })] };
  });
  afterEach(async () => {
    await page?.close();
    expect(errors).toEqual([]);
  });

  /** What Relay would answer, from `state`. */
  function answer(method: string, url: URL, body: { name?: string } | null): { status?: number; body: unknown } {
    const p = url.pathname;
    if (method !== 'GET') {
      calls.push(`${method} ${p}`);
      if (refuse) {
        const no = refuse;
        refuse = null;
        return no;
      }
    }
    const act = /^\/api\/system\/video\/overlays\/([^/]+)\/(show|hide)$/.exec(p);
    if (act) {
      const o = state.overlays.find((x) => x.id === act[1])!;
      o.onProgram = act[2] === 'show' ? 'on-air' : 'hidden';
      return { body: { result: act[2] === 'show' ? 'added' : 'hidden', scene: 'Main', source: `Overlay: ${o.name}` } };
    }
    if (p === '/api/system/video/overlays/templates') return { body: { templates: [{ id: 'com.example.clock', name: 'Text clock', description: 'The time, in words.', preview: null }, { id: 'com.example.chat', name: 'Chat box', description: '', preview: null }] } };
    if (p === '/api/system/video/overlays' && method === 'POST') {
      state.overlays.push(overlay(body!.name!, { onProgram: 'on-air' }));
      return { status: 201, body: { overlay: { id: `id-${body!.name}`, name: body!.name }, shown: { result: 'added', scene: 'Main', source: 'x' }, problem: null } };
    }
    if (p === '/api/system/video/overlays') return { body: state };
    if (p === '/api/destinations') return { body: [dest('d1', { name: 'Twitch main' }), dest('d2', { name: 'Second', enabled: false })] };
    if (p === '/api/destinations/d2/enabled') return { body: dest('d2', { name: 'Second', enabled: true }) };
    if (p === '/api/system/obs') return { body: { enabled: true, profileId: 'default', state: 'running', pid: 1, uptimeSec: 60, restarts: 0, lastError: null, health: null } };
    if (p === '/api/system/desk') return { body: { scenes: [{ id: 's1', name: 'Main' }, { id: 's2', name: 'Break' }], program: 's1', preview: 's2', items: [], transitions: [], sound: [], changesWait: false } };
    if (p === '/api/system/desk/scenes/s2/items') return { body: { result: 'added', name: 'Stage left', state: null } };
    if (p.endsWith('/guest-feeds'))
      return { body: { profileId: 'default', maxSlots: 4, maxViewers: 2, warnAboveKbps: 0, maxKbps: 0, guestFeeds: [{ slot: 'g1', name: 'Stage left', key: 'active', online: true, since: null, video: null, audio: null, bitrateKbps: 4200, bitrateWarning: false, problem: null, limitedAt: null }] } };
    return { body: [] };
  }

  async function open(width: number, height = 900): Promise<void> {
    page = await browser.newPage({ viewport: { width, height } });
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>' });
      if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: files.js });
      if (url.pathname === '/app.css') return route.fulfill({ contentType: 'text/css', body: files.css });
      if (!url.pathname.startsWith('/api/')) return route.fulfill({ status: 404, body: '' });
      const res = answer(req.method(), url, req.postDataJSON() as { name?: string } | null);
      return route.fulfill({ status: res.status ?? 200, contentType: 'application/json', body: JSON.stringify(res.body) });
    });
    await page.goto(BASE);
    await page.getByRole('list', { name: 'Overlays' }).waitFor();
  }
  const row = (name: string) => page.locator(`[data-overlay="${name}"]`);
  const fits = () => page.evaluate<boolean>('document.documentElement.scrollWidth <= document.documentElement.clientWidth');
  /** What can be pressed and is cut off, or too small for a finger. */
  const small = (min: number) =>
    page.evaluate<string[]>(`[...document.querySelectorAll('.desk-side button, .desk-side a, dialog button')]
      .filter((el) => el.offsetParent !== null && !el.classList.contains('toggle') && (el.offsetHeight < ${min} || el.getBoundingClientRect().right > innerWidth + 0.5))
      .map((el) => el.textContent + ' ' + el.offsetWidth + 'x' + el.offsetHeight)`);

  it('one click puts an overlay on air and one takes it off, and the focus stays on the button', async () => {
    await open(300);
    await page.getByRole('button', { name: 'Show lower-third' }).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Hide lower-third' }).waitFor();
    await row('lower-third').getByText('On air', { exact: true }).waitFor();
    expect(await page.evaluate<string | null>("document.activeElement.getAttribute('aria-label')")).toBe('Hide lower-third');
    await page.getByText('lower-third is on air in Main.').waitFor({ state: 'attached' });
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Show lower-third' }).waitFor();
    expect(calls).toEqual(['POST /api/system/video/overlays/id-lower-third/show', 'POST /api/system/video/overlays/id-lower-third/hide']);
    // It cannot draw: it says so, and there is nothing to press but Edit.
    expect(await row('old').getByRole('button').count()).toBe(0);
    await row('old').getByText('Its template is not installed.').waitFor();
  }, 60_000);

  it('a change made elsewhere shows by itself, and a refused click says why beside the overlay', async () => {
    await open(300);
    state.overlays[0]!.onProgram = 'on-air'; // somebody else did it
    await page.getByRole('button', { name: 'Hide lower-third' }).waitFor({ timeout: 10_000 });
    refuse = { status: 409, body: { error: 'No scene is on air.', code: 'no_program_scene' } };
    await page.getByRole('button', { name: 'Hide lower-third' }).click();
    await row('lower-third').getByRole('alert').getByText('No scene is on air.').waitFor();
    await page.getByRole('button', { name: 'Hide lower-third' }).waitFor(); // still what is true
  }, 60_000);

  it('an overlay from a template: chosen, named, made and on air without leaving the page', async () => {
    await open(1280);
    await page.getByRole('button', { name: 'Overlay from a template' }).click();
    const dialog = page.getByRole('dialog', { name: 'New overlay from a template' });
    const name = dialog.getByLabel('Name');
    await name.waitFor();
    expect(await name.inputValue()).toBe('text-clock');
    await dialog.getByRole('radio', { name: /Chat box/ }).check();
    expect(await name.inputValue()).toBe('chat-box');
    await name.fill('my-chat');
    refuse = { status: 409, body: { error: 'There is an overlay with that name already.', code: 'name_taken' } };
    await dialog.getByRole('button', { name: 'Make it and show it' }).click();
    await dialog.getByText('There is an overlay with that name already.').waitFor();
    await dialog.getByRole('button', { name: 'Make it and show it' }).click();
    await dialog.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Hide my-chat' }).waitFor();
    expect(page.url()).toBe(`${BASE}/`);
  }, 60_000);

  it('a camera goes into the scene on Preview with one click, and Manage leads to /status', async () => {
    await open(300);
    await page.getByRole('button', { name: 'Add Stage left to the scene' }).click();
    await page.getByText('"Stage left" is in "Break".').waitFor();
    expect(calls).toEqual(['POST /api/system/desk/scenes/s2/items']);
    expect(await fits()).toBe(true);
    expect(await page.getByRole('link', { name: 'Manage cameras' }).getAttribute('href')).toBe('/status');
  }, 60_000);

  it('the tabs work from the keyboard, and everything fits in 300 px', async () => {
    await open(300);
    expect(await fits()).toBe(true);
    expect(await small(0)).toEqual([]);
    await page.getByRole('tab', { name: 'Overlays' }).focus();
    await page.keyboard.press('ArrowRight');
    await page.getByText('Hello from the chat').waitFor();
    expect(await fits()).toBe(true);
    await page.keyboard.press('ArrowRight');
    await page.getByText('Twitch main').waitFor();
    expect(await fits()).toBe(true);
    await page.getByRole('switch', { name: 'Send the show to Second' }).click();
    await expect.poll(() => page.getByRole('switch', { name: 'Send the show to Second' }).getAttribute('aria-checked')).toBe('true');
    expect(calls).toEqual(['PUT /api/destinations/d2/enabled']);
    await page.getByText('Stage left').waitFor();
  }, 60_000);

  it('on a phone nothing runs off the side and every button is big enough to press', async () => {
    await open(390, 844);
    for (const tab of ['Overlays', 'Chat', 'Going to']) {
      await page.getByRole('tab', { name: tab }).click();
      await page.waitForTimeout(150);
      expect(await fits(), tab).toBe(true);
      expect(await small(44), tab).toEqual([]);
    }
    await page.getByRole('tab', { name: 'Overlays' }).click();
    await page.getByRole('button', { name: 'Overlay from a template' }).click();
    await page.getByRole('dialog').getByLabel('Name').waitFor();
    expect(await fits()).toBe(true);
    expect(await small(44)).toEqual([]);
  }, 60_000);
});
