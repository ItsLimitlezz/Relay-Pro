// Relay's shutdown with CTD OBS as a third child (main.ts: stopServices, shutdownForceExitMs).
// The order holds: the lives end, the pushes stop, then CTD OBS is told to stop (it is where the
// picture comes from). The Studio is told at once, as it always was. The forced exit comes after
// 28 s as ever, and after 58 s only while CTD OBS is switched on (it gets 30 s to stop).

import { describe, expect, it, vi } from 'vitest';
import { silentLog } from './api/test-helpers.js';
import { SHUTDOWN_FORCE_EXIT_MS, SHUTDOWN_FORCE_EXIT_WITH_OBS_MS, shutdownForceExitMs, stopServices, type ShutdownParts } from './main.js';
import type { AppServices } from './services.js';
import { OBS_STOP_TIMEOUT_MS, type ObsStatus } from './studio/obs.js';
import { DEFAULT_STOP_TIMEOUT_MS } from './studio/supervisor.js';

interface Gate {
  promise: Promise<void>;
  open(): void;
}
function gate(): Gate {
  let open: () => void = () => {};
  const promise = new Promise<void>((r) => {
    open = r;
  });
  return { promise, open };
}
const settle = () => new Promise((r) => setTimeout(r, 10));

/** stopServices() with every part recorded; `gates` hold a step open until the test lets it go. */
function harness(opts: { gates?: Partial<Record<string, Gate>>; fail?: string; obs?: boolean } = {}) {
  const calls: string[] = [];
  const step = (name: string) => async () => {
    calls.push(name);
    if (opts.fail === name) throw new Error(`${name} failed`);
    await opts.gates?.[name]?.promise;
    calls.push(`${name}:done`);
  };
  const services = {
    log: silentLog,
    repos: { accounts: { list: () => [] } },
    orchestrators: { shutdown: step('lives.end') },
    pushes: { stopAll: step('pushes.stop') },
    browser: { shutdown: step('browser.shutdown'), save: vi.fn() },
    media: { stop: step('media.stop') },
    tls: { stop: step('tls.stop') },
  } as unknown as AppServices;
  const parts: ShutdownParts = {
    services,
    studio: { stop: step('studio.stop') },
    obs: opts.obs === false ? null : { stop: step('obs.stop') },
    internalLink: { close: step('internalLink.close') },
    app: { close: step('app.close') },
    closeRest: () => calls.push('rest.close'),
  };
  return { calls, parts };
}

describe('shutdown order', () => {
  it('the lives end, the pushes stop, then CTD OBS; the Studio is told at once', async () => {
    const gates = { 'lives.end': gate(), 'pushes.stop': gate(), 'obs.stop': gate() };
    const { calls, parts } = harness({ gates });
    const done = stopServices(parts);
    // The Studio stops beside everything else: when it is done doesn't matter to the order.
    const seen = () => calls.filter((c) => c !== 'studio.stop:done');
    await settle();
    // The lives are still ending: the Studio has been told, CTD OBS has not.
    expect(seen()).toEqual(['studio.stop', 'lives.end']);

    gates['lives.end'].open();
    await settle();
    expect(seen()).toEqual(['studio.stop', 'lives.end', 'lives.end:done', 'pushes.stop']);

    gates['pushes.stop'].open();
    await settle();
    // Now CTD OBS, and the rest of the teardown goes on beside it up to where it is waited for.
    expect(seen().slice(4)).toEqual(['pushes.stop:done', 'obs.stop', 'browser.shutdown', 'browser.shutdown:done', 'media.stop', 'media.stop:done', 'tls.stop', 'tls.stop:done']);
    expect(calls).not.toContain('app.close');

    gates['obs.stop'].open();
    await done;
    expect(seen().slice(12)).toEqual(['obs.stop:done', 'internalLink.close', 'internalLink.close:done', 'app.close', 'app.close:done', 'rest.close']);
    expect(calls.filter((c) => c === 'obs.stop')).toHaveLength(1);
  });

  it('without CTD OBS the order is what it was', async () => {
    const { calls, parts } = harness({ obs: false });
    await stopServices(parts);
    expect(calls.filter((c) => !c.endsWith(':done'))).toEqual(['studio.stop', 'lives.end', 'pushes.stop', 'browser.shutdown', 'media.stop', 'tls.stop', 'internalLink.close', 'app.close', 'rest.close']);
  });

  it('a teardown that fails half way still stops CTD OBS, and never throws', async () => {
    for (const fail of ['lives.end', 'pushes.stop', 'media.stop']) {
      const { calls, parts } = harness({ fail });
      await expect(stopServices(parts)).resolves.toBeUndefined();
      expect(calls, fail).toContain('obs.stop:done');
      expect(calls.filter((c) => c === 'obs.stop'), fail).toHaveLength(1);
      // Never before the lives ended, when it was the lives that failed.
      expect(calls.indexOf('obs.stop'), fail).toBeGreaterThan(calls.indexOf('lives.end'));
    }
  });

  it('CTD OBS failing to stop is a log line, not a failed shutdown', async () => {
    const { calls, parts } = harness({ fail: 'obs.stop' });
    await expect(stopServices(parts)).resolves.toBeUndefined();
    expect(calls).toContain('app.close:done');
    expect(calls).toContain('rest.close');
  });
});

describe('the forced exit', () => {
  const obs = (enabled: boolean) => ({ status: () => ({ enabled }) as ObsStatus });

  it('28 s as ever with CTD OBS off, or with no CTD OBS at all', () => {
    expect(SHUTDOWN_FORCE_EXIT_MS).toBe(28_000);
    expect(shutdownForceExitMs(null)).toBe(28_000);
    expect(shutdownForceExitMs(obs(false))).toBe(28_000);
  });

  it('58 s while CTD OBS is switched on: its 30 s after the 28 s teardown, inside a 60 s stop grace period', () => {
    expect(OBS_STOP_TIMEOUT_MS).toBe(30_000);
    expect(SHUTDOWN_FORCE_EXIT_WITH_OBS_MS).toBe(58_000);
    expect(shutdownForceExitMs(obs(true))).toBe(58_000);
    expect(shutdownForceExitMs(obs(true))).toBeGreaterThanOrEqual(SHUTDOWN_FORCE_EXIT_MS + OBS_STOP_TIMEOUT_MS);
    expect(shutdownForceExitMs(obs(true))).toBeLessThan(60_000);
    // The Studio keeps its own, shorter, time to stop.
    expect(DEFAULT_STOP_TIMEOUT_MS).toBe(10_000);
  });

  it('a status that can\'t be read is the plain limit, never a throw', () => {
    expect(
      shutdownForceExitMs({
        status: () => {
          throw new Error('closed');
        },
      }),
    ).toBe(28_000);
  });
});
