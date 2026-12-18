// Relay Max: Relay's own page at /obs/ while the Switcher can't be shown (pages/SwitcherPage.tsx).
// The view only, with fixed statuses: what it says for each state, what an admin and an operator
// may do, when it opens the Switcher again, and that the address belongs to it in Relay Max only.

import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ServerObsHealth, ServerObsStatus } from '@shared/server-obs';
import { matchRoute, SWITCHER_ROUTE } from '../router';
import type { ServerObsSnapshot } from '../state/server-obs';
import { mayReopen, SWITCHER_HEADINGS, SWITCHER_REOPEN_MS, SwitcherPageView, switcherWait } from './SwitcherPage';

const noop = () => undefined;
const health: ServerObsHealth = { ok: true, obs: 'running', outputs: { landscape: 'live', vertical: 'off' }, fps: 30, cpu: 20, skippedFrames: 0, at: '2026-12-16T00:00:05.000Z' };
const running: ServerObsStatus = { enabled: true, forced: false, setting: true, state: 'running', restarts: 0, crashes: 0, problem: null, since: '2026-12-16T00:00:00.000Z', health, profileId: 'default' };
const st = (over: Partial<ServerObsStatus> = {}): ServerObsStatus => ({ ...running, ...over });
const snap = (data: ServerObsStatus | null, error: string | null = null, available = true): ServerObsSnapshot => ({ data, available, error, loading: false });
/** A minute after the fixtures' `since`. */
const NOW = Date.parse(running.since) + 60_000;
const view = (data: ServerObsStatus | null, isAdmin: boolean, extra: Partial<Parameters<typeof SwitcherPageView>[0]> = {}) =>
  renderToStaticMarkup(<SwitcherPageView snap={snap(data)} isAdmin={isAdmin} onRestart={noop} onOpen={noop} now={NOW} {...extra} />);

describe('what the page is waiting for', () => {
  it('one word for each state the engine can be in', () => {
    expect(switcherWait(snap(null), NOW)).toBe('checking');
    expect(switcherWait(snap(null, null, false), NOW)).toBe('off');
    expect(switcherWait(snap(st({ enabled: false, state: 'disabled', health: null })), NOW)).toBe('off');
    expect(switcherWait(snap(st({ state: 'starting', health: null })), NOW)).toBe('starting');
    expect(switcherWait(snap(st({ state: 'restarting', health: null, problem: 'exited with code 1' })), NOW)).toBe('starting');
    expect(switcherWait(snap(st({ state: 'stopped', health: null, problem: 'stopped by an administrator; start video to run it again' })), NOW)).toBe('down');
    expect(switcherWait(snap(st({ state: 'stopped', health: null, problem: 'The video engine was not found at /opt/ctd-obs/bin/ctd-obs-server; set RELAY_PRO_OBS_CMD' })), NOW)).toBe('down');
    expect(switcherWait(snap(st({ health: null })), NOW)).toBe('silent'); // running, but no health answer for a minute
    expect(switcherWait(snap(st()), NOW)).toBe('back');
    // Running with a problem of its own to report: its own page can say it.
    expect(switcherWait(snap(st({ health: { ...health, ok: false } })), NOW)).toBe('back');
  });

  it('the headings name video, never the engine', () => {
    expect(SWITCHER_HEADINGS).toEqual({
      checking: 'Checking video…',
      off: 'Video is switched off',
      starting: 'Video is starting',
      silent: 'Video is not answering',
      down: 'Video is not running',
      back: 'Video is running',
    });
  });
});

describe('the page', () => {
  it('starting: says so, says it opens by itself, and an admin may still restart', () => {
    const out = view(st({ state: 'starting', health: null }), true);
    expect(out).toContain('<h1>Switcher</h1>');
    expect(out).toContain('Video is starting');
    expect(out).toContain('Starting video…');
    expect(out).toContain('The Switcher opens here by itself as soon as video runs.');
    expect(out).toContain('aria-busy="true"');
    expect(out).toMatch(/<button[^>]*>(<[^>]+>)*Restart video/);
    expect(out).toContain('Try again');
    expect(out).not.toContain('role="alert"');
  });

  it('not running: an alert with the reason; an admin gets Restart video, an operator is told who can', () => {
    const held = st({ state: 'stopped', health: null, problem: 'stopped by an administrator; start video to run it again' });
    const admin = view(held, true);
    expect(admin).toContain('Video is not running');
    expect(admin).toContain('role="alert"');
    expect(admin).toContain('Stopped by an administrator. Restart video to run it again.');
    expect(admin).toContain('A show the Switcher feeds has no picture until video is back. Restart video to bring it back.');
    expect(admin).toMatch(/<button[^>]*btn-primary[^>]*>(<[^>]+>)*Restart video/);
    const operator = view(held, false);
    expect(operator).toContain('Video is not running');
    expect(operator).toContain('An administrator can restart video.');
    expect(operator).not.toMatch(/<button[^>]*>(<[^>]+>)*Restart video/);
    expect(operator).toContain('Try again');
  });

  it('a problem the engine can\'t get past is shown in words', () => {
    const out = view(st({ state: 'stopped', health: null, problem: 'The video engine was not found at /opt/ctd-obs/bin/ctd-obs-server; set RELAY_PRO_OBS_CMD' }), true);
    expect(out).toContain('Video can’t run: The video engine was not found at /opt/ctd-obs/bin/ctd-obs-server');
  });

  it('switched off (RELAY_PRO_OBS=0, the one way): why, and the way back for an admin; nothing to restart, no switch to look for', () => {
    const off = st({ enabled: false, setting: false, state: 'disabled', health: null });
    const admin = view(off, true);
    expect(admin).toContain('Video is switched off');
    expect(admin).toContain('Video is switched off for this server: RELAY_PRO_OBS=0 is set in its environment. Take that setting away and start Relay Max again to have video back.');
    expect(admin).not.toContain('Settings');
    expect(admin).not.toContain('Restart video');
    const operator = view(off, false);
    expect(operator).toContain('RELAY_PRO_OBS=0 is set in its environment. The person who runs this server can change that.');
    expect(operator).not.toContain('Take that setting away');
  });

  it('not read yet, or the read failed: claims nothing', () => {
    const out = renderToStaticMarkup(<SwitcherPageView snap={snap(null)} isAdmin onRestart={noop} onOpen={noop} now={NOW} />);
    expect(out).toContain('Checking video…');
    expect(out).toContain('The Switcher opens here as soon as video answers.');
    expect(out).not.toContain('Restart video');
    const failed = renderToStaticMarkup(<SwitcherPageView snap={snap(null, 'Network error')} isAdmin onRestart={noop} onOpen={noop} now={NOW} />);
    expect(failed).toContain('Couldn’t read the video status: Network error. Trying again.');
  });

  it('video is back: it is opening the Switcher, and the button does the same', () => {
    const out = view(st(), true);
    expect(out).toContain('Video is running');
    expect(out).toContain('Opening the Switcher…');
    expect(out).toContain('Open the Switcher');
    expect(out).not.toContain('Restart video');
  });

  it('never names the engine', () => {
    for (const data of [null, st(), st({ state: 'starting', health: null }), st({ state: 'stopped', health: null, problem: 'exited' }), st({ enabled: false, state: 'disabled', health: null }), st({ health: null })]) {
      for (const isAdmin of [true, false]) expect(view(data, isAdmin)).not.toMatch(/\bOBS\b/);
    }
  });
});

describe('opening the Switcher again by itself', () => {
  const stored = (value: string | null) => ({ getItem: () => value });
  it('at once the first time, then not again for ten seconds: a page that lands here again does not spin', () => {
    expect(mayReopen(null, NOW)).toBe(true);
    expect(mayReopen(stored(null), NOW)).toBe(true);
    expect(mayReopen(stored(String(NOW - 500)), NOW)).toBe(false);
    expect(mayReopen(stored(String(NOW - SWITCHER_REOPEN_MS + 1)), NOW)).toBe(false);
    expect(mayReopen(stored(String(NOW - SWITCHER_REOPEN_MS)), NOW)).toBe(true);
    expect(mayReopen(stored('rubbish'), NOW)).toBe(true);
    expect(
      mayReopen(
        {
          getItem: () => {
            throw new Error('blocked');
          },
        },
        NOW,
      ),
    ).toBe(true);
  });
});

describe('the address', () => {
  it('Relay Max: every address under /obs is this page, as it was typed', () => {
    for (const path of ['/obs', '/obs/', '/obs/scenes', '/obs/api/x', '/obs/Scenes']) expect(matchRoute(path, true)).toBe(SWITCHER_ROUTE);
    // The server's /obs/ is lower case only: /OBS/ is an unknown address there, and so it is here.
    for (const path of ['/OBS', '/OBS/', '/Obs/scenes']) expect(matchRoute(path, true).name).toBe('dashboard');
    expect(matchRoute('/obstacles', true).name).toBe('dashboard');
    expect(matchRoute('/chat', true).name).toBe('chat');
    expect(SWITCHER_ROUTE).toEqual({ name: 'switcher', path: '/obs', label: 'Switcher', adminOnly: false, nav: false });
  });

  it('Relay Pro has no such page: /obs is an unknown address like any other', () => {
    for (const path of ['/obs', '/obs/', '/obs/scenes']) expect(matchRoute(path, false).name).toBe('dashboard');
    expect(matchRoute('/obs/').name).toBe('dashboard'); // a page without the edition tag is Relay Pro's
  });
});
