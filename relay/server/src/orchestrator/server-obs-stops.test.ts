// RELAY PRO MAX, A LIVE-SAFETY FACT, STATED SO THAT CHANGING IT IS A DECISION.
//
// In server mode CTD OBS is the feed. When it stops mid-show (a crash, a hang that ends its
// outputs, an admin's stop), the profile's inputs go offline, Relay waits the disconnect grace
// (15 s by default, Settings → `disconnectGraceSec`) and then ENDS THE STREAM ON EVERY PLATFORM.
// R1's supervisor restarts a crashed CTD OBS after 1 s, doubling to 30 s for one that keeps
// crashing, so its fifth start in a row already comes later than the grace. And because auto
// go-live is off for the profile CTD OBS feeds, a show that ended this way does not start again
// when CTD OBS is back: someone has to press Go live.
//
// A holding picture, or a longer grace for this case, is a decision that is pending with the
// owner. Nothing here builds either. This test only says what happens today, and when; the same
// sequence is measured with the real pieces in studio/obs-media.e2e.test.ts.

import os from 'node:os';
import path from 'node:path';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_APP_SETTINGS } from '../main.js';
import { bindObs, createObs } from '../studio/obs.js';
import { DEFAULT_BACKOFF } from '../studio/supervisor.js';
import { advance, dest, driver, flush, harness, prepared } from './test-helpers.js';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

/** A profile fed by the CTD OBS on this server (R1's own service says so), live to two platforms. */
async function liveFromServerObs() {
  const landscape = prepared();
  const vertical = prepared();
  // No `graceSec` given to the harness: it uses the default, the same 15 s main.ts ships with.
  const h = harness({
    dests: [dest('d1'), dest('v1', { platform: 'instagram', feed: 'vertical' })],
    drivers: [driver('custom', { prepare: async () => landscape }), driver('instagram', { prepare: async () => vertical })],
  });
  const obs = createObs({ config: { dataDir: path.join(os.tmpdir(), 'relay-obs-never-made'), logLevel: 'info' }, log: pino({ level: 'silent' }), env: { RELAY_PRO_OBS: '1' }, settings: h.services.repos.settings });
  bindObs(h.services, obs);
  await h.orch.init();
  expect(obs.feedsProfile('default')).toBe(true);
  expect(h.orch.state().autoGoLive).toBe(false); // the rule for the profile CTD OBS feeds
  // CTD OBS sends both canvases; nothing goes live by itself. Someone presses Go live.
  h.media.set('landscape', true);
  h.media.set('vertical', true);
  await flush();
  expect(h.orch.state().status).toBe('offline');
  await h.orch.start('manual');
  await flush();
  h.pushes.running('d1');
  h.pushes.running('v1');
  await flush();
  expect(h.orch.state().status).toBe('live');
  expect([h.phase('d1'), h.phase('v1')]).toEqual(['live', 'live']);
  return { h, landscape, vertical };
}

/** CTD OBS is gone: both of its outputs stop, so both inputs go offline. */
async function obsStops(h: Awaited<ReturnType<typeof liveFromServerObs>>['h']) {
  h.media.set('landscape', false);
  h.media.set('vertical', false);
  await flush();
}

describe('CTD OBS on the server stops mid-show (today\'s behaviour)', () => {
  it('the numbers: a 15 s disconnect grace, and a restart backoff of 1 s doubling to 30 s', () => {
    expect(DEFAULT_APP_SETTINGS.disconnectGraceSec).toBe(15);
    expect(DEFAULT_BACKOFF).toEqual({ initialMs: 1000, maxMs: 30_000, resetAfterMs: 60_000 });
    // What the supervisor waits before each start of a CTD OBS that keeps crashing.
    const waits = [0, 1, 2, 3, 4, 5, 6].map((attempt) => Math.min(DEFAULT_BACKOFF.initialMs * 2 ** attempt, DEFAULT_BACKOFF.maxMs));
    expect(waits).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000]);
    const graceMs = DEFAULT_APP_SETTINGS.disconnectGraceSec * 1000;
    // The fifth restart in a row (16 s) and every later one (30 s) come after the grace has run out,
    // before CTD OBS has even been started again.
    expect(waits.findIndex((ms) => ms > graceMs)).toBe(4);
    expect(DEFAULT_BACKOFF.maxMs).toBeGreaterThan(graceMs);
  });

  it('Relay waits the disconnect grace, 15 s, then ends the stream on every platform', async () => {
    const { h, landscape, vertical } = await liveFromServerObs();
    await obsStops(h);
    // At once: the pushes stop (there is nothing to send), the show itself is still live.
    expect([...h.pushes.stops].sort()).toEqual(['d1', 'v1']);
    expect(h.orch.state().status).toBe('live');
    expect([h.phase('d1'), h.phase('v1')]).toEqual(['waiting-for-feed', 'waiting-for-feed']);
    expect(landscape.end).not.toHaveBeenCalled();

    await advance(14_900);
    expect(h.orch.state().status).toBe('live'); // 14.9 s: still live, nothing ended, no holding picture is sent
    expect(landscape.end).not.toHaveBeenCalled();
    expect(vertical.end).not.toHaveBeenCalled();
    expect(h.pushes.starts).toHaveLength(2); // nothing was pushed in the meantime

    await advance(100); // 15.0 s
    await flush();
    const ended = h.orch.state();
    expect(ended.status).toBe('offline');
    expect(ended.sessionId).toBeNull();
    expect(landscape.end).toHaveBeenCalledTimes(1); // every platform's live is ended
    expect(vertical.end).toHaveBeenCalledTimes(1);
    expect([h.phase('d1'), h.phase('v1')]).toEqual(['idle', 'idle']);
    expect(h.notices.some((n) => n.message.includes('no feed from OBS'))).toBe(true);
  });

  it('CTD OBS back within the grace: the show goes on, the same lives, nothing ended', async () => {
    const { h, landscape, vertical } = await liveFromServerObs();
    await obsStops(h);
    await advance(10_000); // a restart that took 10 s
    h.media.set('landscape', true);
    h.media.set('vertical', true);
    await flush();
    h.pushes.running('d1');
    h.pushes.running('v1');
    await flush();
    expect(h.orch.state().status).toBe('live');
    expect([h.phase('d1'), h.phase('v1')]).toEqual(['live', 'live']);
    await advance(30_000);
    expect(h.orch.state().status).toBe('live');
    expect(landscape.end).not.toHaveBeenCalled();
    expect(vertical.end).not.toHaveBeenCalled();
  });

  it('CTD OBS back after the grace: the show stays ended; it does not go live again by itself', async () => {
    const { h, landscape } = await liveFromServerObs();
    await obsStops(h);
    await advance(15_000);
    await flush();
    expect(h.orch.state().status).toBe('offline');
    const startsBefore = h.pushes.starts.length;
    // The supervisor's later restart brings CTD OBS back; it sends both canvases again.
    await advance(15_000);
    h.media.set('landscape', true);
    h.media.set('vertical', true);
    await flush();
    await advance(60_000);
    expect(h.orch.state()).toMatchObject({ status: 'offline', autoGoLive: false });
    expect(h.pushes.starts).toHaveLength(startsBefore);
    expect(landscape.end).toHaveBeenCalledTimes(1);
  });
});
