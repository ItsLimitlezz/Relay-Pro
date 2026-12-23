// The pages of Relay Max as the app draws them (App.tsx) with someone signed in: the edition is read
// as a page of a Relay Max server has it. And that Relay Pro's app draws nothing of it.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';
import { PERSON_STORAGE_KEY } from './state/frame';

const html = (el: ReactElement) => renderToStaticMarkup(el);

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
  const data = new Map([[PERSON_STORAGE_KEY, JSON.stringify({ v: 1, id: 'id-alex', username: 'alex', role: 'admin' })]]);
  vi.stubGlobal('localStorage', { getItem: (k: string) => data.get(k) ?? null, setItem: () => undefined, removeItem: () => undefined });
});

const edition = (max: boolean) => vi.doMock('./edition', () => ({ EDITION: max ? 'max' : 'pro', IS_MAX: max, PRODUCT_NAME: max ? 'Relay Max' : 'Relay Pro' }));

/** The parts of the header in the order of the document, which is the Tab key's. */
const headerParts = (out: string) => [...out.slice(out.indexOf('<header'), out.indexOf('</header>')).matchAll(/class="(brand|nav|profile-switcher|spacer|live-pill|user-menu)[ "]/g)].map((m) => m[1]);

describe('the app\'s frame, as it first draws', { timeout: 60_000 }, () => {
  it('Relay Max: its menu of five (the overlay page with the overlays on), and the status chip leads to /status', async () => {
    edition(true);
    const { default: App } = await import('./App');
    const out = html(<App />);
    expect(out).toContain('<span class="brand-text">Relay Max</span>');
    // Without a browser, as here, the Studio counts as off (state/shell.ts): four of the five.
    expect([...out.matchAll(/<a [^>]*class="nav-link"[^>]*>([^<]*)<\/a>/g)].map((m) => m[1])).toEqual(['Studio', 'Library', 'Reports', 'Settings']);
    expect((await import('./components/AppShell')).STATUS_PILL_TO).toBe('/status');
    // One row: the menu stands in the top bar, after the brand, and nothing is under the bar.
    expect(headerParts(out)).toEqual(['brand', 'nav', 'profile-switcher', 'spacer', 'live-pill', 'user-menu']);
    expect(out).toContain('</div></header>');
    expect(out).not.toContain('class="sections'); // the Studio is no page of the Library or of Settings
  });

  it('Relay Pro: its own menu, the status chip leads to the dashboard, and no frame of sections around the dashboard', async () => {
    edition(false);
    const { default: App } = await import('./App');
    const out = html(<App />);
    expect([...out.matchAll(/<a [^>]*class="nav-link"[^>]*>([^<]*)<\/a>/g)].map((m) => m[1])).toEqual(['Dashboard', 'Chat', 'Assets', 'Reports', 'Settings']); // the Studio counts as off here
    expect((await import('./components/AppShell')).STATUS_PILL_TO).toBe('/');
    // Two rows: the top bar, and the menu under it.
    expect(headerParts(out)).toEqual(['brand', 'profile-switcher', 'spacer', 'live-pill', 'user-menu', 'nav']);
    expect(out).toContain('</nav></header>');
    expect(out).not.toContain('class="sections');
  });
});

describe('the pages that are only said', () => {
  it('an address with no page says so and leads to the Studio', async () => {
    const { NotFoundPage } = await import('./pages/NotFoundPage');
    const out = html(<NotFoundPage />);
    expect(out).toContain('<h1>Page not found</h1>');
    expect(out).toMatch(/<a href="\/"[^>]*>Open the Studio<\/a>/);
  });

  it('a page for admins: Relay Pro\'s way back is its dashboard, Relay Max\'s the Studio', async () => {
    edition(false);
    expect(html((await import('./pages/AdminsOnly')).AdminsOnly())).toMatch(/<a href="\/"[^>]*>Back to dashboard<\/a>/);
    vi.resetModules();
    edition(true);
    expect(html((await import('./pages/AdminsOnly')).AdminsOnly())).toMatch(/<a href="\/"[^>]*>Back to the Studio<\/a>/);
  });
});
