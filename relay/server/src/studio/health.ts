// The Studio's health, for Relay's issues (docs/API.md §17.2, kind studio.down). The supervisor
// (supervisor.ts) knows the Studio's state; this decides when that state is a problem a person
// should hear about, and says so once: to the event hub, which opens studio.down in every profile,
// and as a server-wide notice (studioHealthReporter).
//
//   - It runs, or is switched off (STUDIO=off): nothing.
//   - It doesn't run for GRACE_MS: down. A normal start and a single restart take a few seconds and
//     never get there. A Studio that comes up and exits again within STABLE_MS has not recovered:
//     the time it has been down goes on counting, so a crash loop is reported too.
//   - It stopped on a wrong setting (the supervisor won't restart it), or should run and could not
//     be set up at all: down at once, waiting changes nothing.
//   - Down, and then running for STABLE_MS: fine again.
//
// Only the reason leaves this file, never the supervisor's `problem` text (it can name paths and
// settings). Nothing here throws into Relay, and nothing here is on the streaming path.

import { studioDownText, type StudioDownReason } from '../api/issues.js';
import type { StudioStatus } from './supervisor.js';

/** How long the Studio may be down before it is a problem (its first start included). */
export const STUDIO_GRACE_MS = 20_000;
/** How long it must have run to count as up again (and for a restart to start a new count). */
export const STUDIO_STABLE_MS = 10_000;
export const STUDIO_HEALTH_INTERVAL_MS = 1000;

export const STUDIO_BACK_NOTICE = 'Overlays and shows are running again.';

/**
 * Where a report goes: the issue (every profile's list, the history, the API's issue.* events), and
 * a server-wide notice like Relay's other problems have, which is what the web UI's toast, sound
 * and browser notification follow. One notice when it goes down and one when it is back, not one
 * per change of reason.
 */
export function studioHealthReporter(to: {
  issues: { studioHealth(down: StudioDownReason | null): void };
  notice: (level: 'info' | 'warn', message: string) => void;
}): (down: StudioDownReason | null) => void {
  let wasDown = false;
  return (down) => {
    to.issues.studioHealth(down);
    if (down && !wasDown) {
      const { title, message } = studioDownText(down);
      to.notice('warn', `${title}. ${message}`);
    } else if (!down && wasDown) to.notice('info', STUDIO_BACK_NOTICE);
    wasDown = down !== null;
  };
}

export interface StudioHealthOptions {
  status: () => Pick<StudioStatus, 'state' | 'problem' | 'restarts'>;
  /** Called when what is wrong changes: a reason, or null when it is fine again. Never for "still the same". */
  report: (down: StudioDownReason | null) => void;
  log?: { warn(obj: object, msg: string): void };
  graceMs?: number;
  stableMs?: number;
  intervalMs?: number;
  now?: () => number;
}

export interface StudioHealth {
  /** Looks now, then every intervalMs. */
  start(): void;
  /** Stops looking. Call it before the Studio is stopped: a Studio stopped on purpose is not down. */
  close(): void;
  /** What was last reported. */
  down(): StudioDownReason | null;
}

export function createStudioHealth(opts: StudioHealthOptions): StudioHealth {
  const graceMs = opts.graceMs ?? STUDIO_GRACE_MS;
  const stableMs = opts.stableMs ?? STUDIO_STABLE_MS;
  const intervalMs = opts.intervalMs ?? STUDIO_HEALTH_INTERVAL_MS;
  const now = opts.now ?? Date.now;

  let timer: NodeJS.Timeout | null = null;
  let reported: StudioDownReason | null = null;
  /** When it was first seen not running; kept through runs shorter than stableMs. */
  let downSince: number | null = null;
  /** When it was first seen running, this time. */
  let upSince: number | null = null;
  /** The supervisor's restart count when this time down began. */
  let restartsAtDown = 0;
  /** It exited and was restarted during this time down (it stays said: no flipping between two texts). */
  let restarted = false;

  const say = (next: StudioDownReason | null): void => {
    if (next === reported) return;
    reported = next;
    try {
      opts.report(next);
    } catch (err) {
      opts.log?.warn({ error: err instanceof Error ? err.message : String(err) }, 'Studio health: reporting failed');
    }
  };

  const look = (): void => {
    let s: Pick<StudioStatus, 'state' | 'problem' | 'restarts'>;
    try {
      s = opts.status();
    } catch {
      return;
    }
    const t = now();
    switch (s.state) {
      case 'disabled':
        // Off by choice says nothing. Off with a problem was meant to run (a wrong STUDIO or
        // OVERLAY_PORT, Overlay's files not found): that never changes while Relay runs.
        say(s.problem ? 'setup' : null);
        return;
      case 'running':
        upSince ??= t;
        if (t - upSince < stableMs) return;
        downSince = null;
        restarted = false;
        say(null);
        return;
      case 'stopped':
        // With a problem: its configuration is wrong and it won't be restarted. Without one it was
        // never started, or Relay is stopping it: neither is a failure.
        upSince = null;
        if (s.problem) say('failed');
        return;
      default: {
        // starting | restarting
        upSince = null;
        if (downSince === null) {
          downSince = t;
          restartsAtDown = s.restarts;
        }
        if (s.state === 'restarting' || s.restarts > restartsAtDown) restarted = true;
        if (t - downSince >= graceMs) say(restarted ? 'restarting' : 'starting');
      }
    }
  };

  return {
    start() {
      if (timer) return;
      look();
      timer = setInterval(look, intervalMs);
      timer.unref();
    },
    close() {
      if (timer) clearInterval(timer);
      timer = null;
    },
    down: () => reported,
  };
}
