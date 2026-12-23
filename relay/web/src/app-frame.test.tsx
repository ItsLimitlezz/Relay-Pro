// The frame from the first paint (App.tsx, components/AppShell.tsx, state/frame.ts): a page load
// (coming back from the Studio is one) draws the header for the person this browser remembers
// while the session is being read, the page loading inside it; with nobody remembered, the
// spinner alone, as it was.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { shellNav } from '@shared/shell';
import App from './App';
import { BUILD_STORAGE_KEY, PERSON_STORAGE_KEY } from './state/frame';

const html = (el: ReactElement) => renderToStaticMarkup(el);
const SPINNER = '<div class="full-center"><span class="spinner spinner-lg" role="status" aria-label="Loading…"></span></div>';

/** The app as it first draws (the session not read yet), in a browser that remembers `stored`. */
function firstDraw(stored: Record<string, string>): string {
  const data = new Map(Object.entries(stored));
  vi.stubGlobal('localStorage', { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) });
  // Without where toasts show, which is beside the app whatever it draws.
  const out = html(<App />);
  const toasts = '<div class="toast-viewport" aria-live="polite" aria-relevant="additions"></div>';
  expect(out.endsWith(toasts)).toBe(true);
  return out.slice(0, -toasts.length);
}
const person = (username: string, role: string) => JSON.stringify({ v: 1, id: `id-${username}`, username, role });
const navLabels = (out: string) => [...out.matchAll(/<a [^>]*class="nav-link"[^>]*>([^<]*)<\/a>/g)].map((m) => m[1]);

beforeEach(() => vi.unstubAllGlobals());

describe('the frame while the session is being read', () => {
  it('is the whole frame for the person remembered: the header with their menu, the page loading inside it', () => {
    const out = firstDraw({ [PERSON_STORAGE_KEY]: person('alex', 'admin') });
    expect(out).toContain('<header class="topbar"><div class="topbar-inner">');
    expect(out).toContain('<span class="brand-text">Relay Pro</span>');
    // The menu complete, not a row that fills in later: the page under it never moves. (Drawn
    // without a browser, as here, the Studio counts as off: state/shell.ts.)
    expect(navLabels(out)).toEqual(shellNav('admin', false).map((item) => item.label));
    expect(navLabels(out)).toContain('Settings');
    expect(out).not.toContain('aria-busy');
    expect(out).toContain('aria-label="Account menu for alex"');
    expect(out).toContain('<span class="user-name truncate">alex</span>');
    // The page is loading inside the frame: one spinner, in <main>.
    expect(out).toContain(`<main class="main" id="main" tabindex="-1">${SPINNER}</main>`);
    expect(out.split('class="spinner').length - 1).toBe(1);
  });

  it('has the bottom line too, from the build this browser last read: the whole frame at once', () => {
    const build = JSON.stringify({ v: 1, version: '0.2.120', commit: null, buildDate: null, apiRevision: '1.24' });
    const out = firstDraw({ [PERSON_STORAGE_KEY]: person('alex', 'admin'), [BUILD_STORAGE_KEY]: build });
    expect(out).toContain('<footer class="app-footer muted small">Relay Pro v0.2.120 · dev build · API 1.24</footer>');
    // Not remembered (a first visit), or not what was stored: the line comes with the server's answer.
    expect(firstDraw({ [PERSON_STORAGE_KEY]: person('alex', 'admin') })).not.toContain('<footer');
    expect(firstDraw({ [PERSON_STORAGE_KEY]: person('alex', 'admin'), [BUILD_STORAGE_KEY]: build.replace('null', '"<b>x</b>"') })).not.toContain('<footer');
  });

  it('is the same menu for an operator: what is for admins is not an item of it', () => {
    const out = firstDraw({ [PERSON_STORAGE_KEY]: person('sam', 'operator') });
    expect(navLabels(out)).toEqual(shellNav('operator', false).map((item) => item.label));
    for (const label of ['Destinations', 'Accounts', 'My account']) expect(navLabels(out)).not.toContain(label);
    expect(navLabels(out)).toContain('Settings'); // their own account, and the overlays' settings, are in it
    expect(out).toContain('aria-label="Account menu for sam"');
  });

  it('is the spinner alone with nobody remembered (signed out, most likely: the sign-in page has no frame)', () => {
    expect(firstDraw({})).toBe(SPINNER);
    expect(firstDraw({ 'relaypro.studio': '1', 'relaypro.brand': 'Relay Pro' })).toBe(SPINNER);
  });

  it('is the spinner alone when what is remembered can\'t be used', () => {
    for (const junk of ['{', person('alex', 'owner'), JSON.stringify({ v: 9, id: 'x', username: 'alex', role: 'admin' })]) {
      expect(firstDraw({ [PERSON_STORAGE_KEY]: junk }), junk).toBe(SPINNER);
    }
  });
});
