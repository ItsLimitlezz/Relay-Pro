// The Studio's health (health.ts) with fake timers: a normal start and a single restart say
// nothing, a Studio that stays down or keeps crashing is reported once after the grace period, a
// wrong setting at once, a Studio switched off never; then "fine again" once it has run a while.
// Last, the real supervisor with a stand-in child process (no process is started, no network).

import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { silentLog } from '../api/test-helpers.js';
import type { StudioDownReason } from '../api/issues.js';
import { createStudioHealth, STUDIO_BACK_NOTICE, STUDIO_GRACE_MS, STUDIO_HEALTH_INTERVAL_MS, STUDIO_STABLE_MS, studioHealthReporter, type StudioHealth } from './health.js';
import { createStudioSupervisor, EXIT_CONFIG, type StudioState, type StudioStatus } from './supervisor.js';

type Seen = Pick<StudioStatus, 'state' | 'problem' | 'restarts'>;

let status: Seen;
let reports: (StudioDownReason | null)[];
let health: StudioHealth;

const set = (state: StudioState, more: Partial<Seen> = {}): void => {
  status = { ...status, state, ...more };
};
const pass = (ms: number): void => {
  vi.advanceTimersByTime(ms);
};

beforeEach(() => {
  vi.useFakeTimers();
  status = { state: 'stopped', problem: null, restarts: 0 };
  reports = [];
  health = createStudioHealth({ status: () => status, report: (down) => reports.push(down) });
});
afterEach(() => {
  health.close();
  vi.useRealTimers();
});

describe('Studio health', () => {
  it('a normal start says nothing', () => {
    set('starting');
    health.start();
    pass(3000);
    set('running');
    pass(10 * 60_000);
    expect(reports).toEqual([]);
    expect(health.down()).toBeNull();
  });

  it('a single restart says nothing', () => {
    set('running');
    health.start();
    pass(60_000);
    set('restarting');
    pass(1000);
    set('starting', { restarts: 1 });
    pass(4000);
    set('running');
    pass(10 * 60_000);
    expect(reports).toEqual([]);
  });

  it('a start that takes longer than the grace period is reported once, and cleared once it has run a while', () => {
    set('starting');
    health.start();
    pass(STUDIO_GRACE_MS - STUDIO_HEALTH_INTERVAL_MS);
    expect(reports).toEqual([]);
    pass(STUDIO_HEALTH_INTERVAL_MS);
    expect(reports).toEqual(['starting']);
    pass(60_000);
    expect(reports).toEqual(['starting']);

    set('running');
    pass(STUDIO_STABLE_MS - STUDIO_HEALTH_INTERVAL_MS);
    expect(reports).toEqual(['starting']); // not yet: it may exit again
    pass(2 * STUDIO_HEALTH_INTERVAL_MS);
    expect(reports).toEqual(['starting', null]);
    expect(health.down()).toBeNull();
  });

  it('a crash loop is reported as restarting, even when it runs for a moment each time; one report, not one per crash', () => {
    set('running');
    health.start();
    pass(60_000);
    let restarts = 0;
    // exits, waits, starts, runs 2 s, exits again…
    for (let i = 0; i < 12; i++) {
      set('restarting');
      pass(1000);
      set('starting', { restarts: ++restarts });
      pass(1000);
      set('running');
      pass(2000);
    }
    expect(reports).toEqual(['restarting']);

    // Then it stays up.
    pass(STUDIO_STABLE_MS);
    expect(reports).toEqual(['restarting', null]);
  });

  it('a second problem after a recovery is a new report, with a new grace period', () => {
    set('restarting');
    health.start();
    pass(STUDIO_GRACE_MS);
    set('running');
    pass(STUDIO_STABLE_MS + STUDIO_HEALTH_INTERVAL_MS);
    expect(reports).toEqual(['restarting', null]);

    // Seen down at the next look; the grace period counts from there.
    set('restarting');
    pass(STUDIO_GRACE_MS);
    expect(reports).toEqual(['restarting', null]);
    pass(STUDIO_HEALTH_INTERVAL_MS);
    expect(reports).toEqual(['restarting', null, 'restarting']);
  });

  it('stopped on a wrong setting is reported at once: waiting changes nothing', () => {
    set('starting');
    health.start();
    pass(2000);
    set('stopped', { problem: 'configuration error (see the log); fix the SKP_* settings and restart Relay' });
    pass(STUDIO_HEALTH_INTERVAL_MS);
    expect(reports).toEqual(['failed']);
    pass(60 * 60_000);
    expect(reports).toEqual(['failed']);
  });

  it('switched off says nothing, ever', () => {
    set('disabled');
    health.start();
    pass(60 * 60_000);
    expect(reports).toEqual([]);
  });

  it('meant to run but not set up (its files missing, a wrong setting) is reported at once', () => {
    set('disabled', { problem: 'CTD Overlay was not found (no src/main.js in /app/overlay); set OVERLAY_DIR, or STUDIO=off' });
    health.start();
    expect(reports).toEqual(['setup']);
    pass(60 * 60_000);
    expect(reports).toEqual(['setup']);
  });

  it('not started yet, or stopped by Relay (no problem), says nothing; neither does anything after close()', () => {
    health.start(); // 'stopped', no problem
    pass(5 * 60_000);
    expect(reports).toEqual([]);

    set('starting');
    pass(STUDIO_GRACE_MS - 2 * STUDIO_HEALTH_INTERVAL_MS);
    health.close();
    pass(5 * 60_000);
    expect(reports).toEqual([]);
  });

  it('a report that throws, or a status that throws, never comes out', () => {
    health.close();
    let broken = false;
    const h = createStudioHealth({
      status: () => {
        if (broken) throw new Error('boom');
        return { state: 'disabled', problem: 'x', restarts: 0 };
      },
      report: () => {
        throw new Error('boom');
      },
    });
    expect(() => h.start()).not.toThrow();
    broken = true;
    expect(() => pass(5000)).not.toThrow();
    h.close();
  });
});

describe('where a report goes', () => {
  it('the issue every time; a server-wide notice when it goes down and when it is back, not for a change of reason', () => {
    const issues: (StudioDownReason | null)[] = [];
    const notices: string[] = [];
    const report = studioHealthReporter({ issues: { studioHealth: (down) => issues.push(down) }, notice: (level, message) => notices.push(`${level}: ${message}`) });
    report('starting');
    report('restarting');
    expect(issues).toEqual(['starting', 'restarting']);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(/^warn: Overlays and shows aren't running\. They are taking too long to start\./);
    report(null);
    expect(issues).toEqual(['starting', 'restarting', null]);
    expect(notices.slice(1)).toEqual([`info: ${STUDIO_BACK_NOTICE}`]);
    report('failed');
    expect(notices).toHaveLength(3);
  });
});

/** A child process that never really runs: exit() ends it as the supervisor would see it. */
function fakeChild(pid: number): ChildProcess & { exit(code: number): void } {
  const child = new EventEmitter() as ChildProcess & { exit(code: number): void };
  Object.assign(child, { pid, stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true });
  child.exit = (code) => {
    child.emit('exit', code, null);
  };
  return child;
}

describe('Studio health on the real supervisor', () => {
  let children: ReturnType<typeof fakeChild>[];
  let up: boolean;
  const supervisor = () =>
    createStudioSupervisor({
      enabled: true,
      command: 'node',
      args: [],
      env: () => ({}),
      port: 4848,
      log: silentLog,
      ready: async () => up,
      spawn: () => {
        const c = fakeChild(1000 + children.length);
        children.push(c);
        return c;
      },
    });
  const last = () => children[children.length - 1]!;

  beforeEach(() => {
    children = [];
    up = true;
  });

  it('start, one crash and its restart: nothing. A child that exits every time: restarting, then fine once one stays up', async () => {
    const sup = supervisor();
    const h = createStudioHealth({ status: () => sup.status(), report: (down) => reports.push(down) });
    sup.start();
    h.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(sup.status().state).toBe('running');

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    last().exit(1);
    expect(sup.status().state).toBe('restarting');
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(sup.status()).toMatchObject({ state: 'running', restarts: 1 });
    expect(reports).toEqual([]);

    // Now it never comes up: every child exits a moment after it started.
    up = false;
    last().exit(1);
    for (let i = 0; i < 40 && reports.length === 0; i++) {
      await vi.advanceTimersByTimeAsync(1000);
      if (sup.status().state === 'starting') last().exit(1);
    }
    expect(reports).toEqual(['restarting']);

    // The next one stays up.
    up = true;
    await vi.advanceTimersByTimeAsync(60_000 + STUDIO_STABLE_MS);
    expect(sup.status().state).toBe('running');
    expect(reports).toEqual(['restarting', null]);

    h.close();
    const stopped = sup.stop();
    last().exit(0);
    await stopped;
  });

  it('a configuration error (exit 78) is reported as failed, and stopping Relay is not a problem', async () => {
    const sup = supervisor();
    const h = createStudioHealth({ status: () => sup.status(), report: (down) => reports.push(down) });
    sup.start();
    h.start();
    last().exit(EXIT_CONFIG);
    await vi.advanceTimersByTimeAsync(STUDIO_HEALTH_INTERVAL_MS);
    expect(reports).toEqual(['failed']);
    h.close();

    // A healthy one, stopped on purpose while the check still runs: nothing.
    reports.length = 0;
    children = [];
    const sup2 = supervisor();
    const h2 = createStudioHealth({ status: () => sup2.status(), report: (down) => reports.push(down) });
    sup2.start();
    h2.start();
    await vi.advanceTimersByTimeAsync(60_000);
    const stopped = sup2.stop();
    last().exit(0);
    await stopped;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(reports).toEqual([]);
    h2.close();
  });
});
