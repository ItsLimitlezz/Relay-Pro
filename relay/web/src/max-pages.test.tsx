// The pages of Relay Max as the app draws them (App.tsx) with someone signed in: the edition is read
// as a page of a Relay Max server has it. And that Relay Pro's app draws nothing of it.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';
import type { ConnectedApp } from '@shared/types';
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

describe('its own parts, where the lists of Settings have them', () => {
  const app = (id: string, name: string): ConnectedApp => ({
    id, name, kind: 'ctd-obs-plugin', version: '0.1.0', baseUrl: null, capabilities: [], resources: [], tokenId: `t-${id}`, profileId: null,
    registeredAt: '2026-12-23T16:00:00Z', lastSeenAt: '2026-12-23T16:00:00Z', online: true,
  });
  const drawn = async (a: ConnectedApp) => {
    const { ConnectedAppsCard } = await import('./pages/settings/ApiTab');
    const out = html(<ConnectedAppsCard apps={[a]} profiles={[]} now={Date.parse('2026-12-23T16:00:10Z')} onRemove={() => Promise.resolve()} />);
    return out.slice(out.indexOf('<li class="item-row"'));
  };
  const who = async (actor: string) => (await import('./pages/settings/audit-merge')).studioAuditRow({ id: 'aud_1', at: '2026-12-23T16:00:00Z', action: 'user.create', actor }).who;

  it('Relay Max: the server\'s OBS is "OBS" and nothing to remove, another one is listed as before; what the server did itself is by nobody', async () => {
    edition(true);
    const own = await drawn(app('ctd-obs-server', 'OBS'));
    expect(own).toContain('<span>OBS</span>');
    expect(own).toContain('Online');
    expect(own).not.toMatch(/ctd-obs|0\.1\.0|Remove/);
    const other = await drawn(app('ctd-obs-plugin-studio-pc', 'OBS on the studio PC'));
    for (const text of ['ctd-obs-plugin-studio-pc', 'v0.1.0', '>Remove<']) expect(other).toContain(text);
    expect(await who('relay-pro')).toBeNull();
    expect(await who('alex')).toBe('alex');
  });

  it('Relay Pro: both lists say what they always said', async () => {
    edition(false);
    const own = await drawn(app('ctd-obs-server', 'CTD OBS (server)'));
    for (const text of ['>ctd-obs-plugin<', 'v0.1.0', 'ctd-obs-server', '>Remove<']) expect(own).toContain(text);
    expect(await who('relay-pro')).toBe('relay-pro');
  });
});
