// Relay Max, the recording, watched (docs/relay-pro/OBS.md → Record): the engine can say
// "recording" while nothing is written (seen once: a 0-byte file that never grew; why is not
// known), and can take a stop and go on recording. Its own word is then no use, so Relay
// keeps count itself, from what the engine reports at each regular look (studio/obs.ts reads its
// /healthz every 5 s, and sooner after a change): no timer here, no disk read, no call of its own.
//
//   - It records (not paused) and its report has not moved for RECORD_STALL_MS: not-writing.
//     What moves: the bytes written so far (`record.bytes`) from an engine that says them, else
//     the running time (`record.timecode`). The count starts when the recording is first seen, so
//     one that just started is never judged, and again at a resume; a paused one is never judged.
//   - A stop the engine took, and it still records: stopping, and after RECORD_STOP_MS not-stopped.
//   - Not recording, video not running, or another process of it (a restart): nothing, and the
//     counts are forgotten.
//   - not-writing ends only once the report has moved for RECORD_RECOVER_MS: no flipping.
//   - The engine answers and leaves the recording out (it does when OBS inside it does not answer
//     the question): a recording being counted has not moved. No answer at all: nothing is concluded.
//
// What this can't see: a recording whose running time goes on while nothing reaches the disk, on
// an engine that does not report `bytes` (today's does not); bytes the engine has handed on that
// never reach the file; and a recording that writes a little every few seconds. Nothing here
// names a file or a folder, and nothing here is on the streaming path.

import { RECORD_RECOVER_MS, RECORD_STALL_MS, RECORD_STOP_MS, type RecordTrouble } from '../../../shared/server-obs.js';
import type { RecordStuckReason } from '../api/issues.js';
import type { ObsHealth, ObsStatus } from './obs.js';

/** What the watch reads of the engine's status. */
export type WatchedStatus = Pick<ObsStatus, 'state' | 'pid' | 'health'>;
type Recording = NonNullable<ObsHealth['record']>;

export interface RecordWatchOptions {
  now?: () => number;
  stallMs?: number;
  stopMs?: number;
  recoverMs?: number;
  log?: { warn(obj: object, msg: string): void; info(obj: object, msg: string): void };
}

export interface RecordWatch {
  /** After a look at the engine (a health read, or it was found not running): count on from what the status says now. */
  look(status: WatchedStatus): void;
  /**
   * The engine took a stop (it answered 200) and said this of the recording. Still recording: the
   * stop is counted from now (from the first one, if it was asked before). Returns what holds now.
   */
  stopTaken(status: WatchedStatus, record: Recording | null): RecordTrouble | null;
  /** What holds now, for the status every page reads. Null: nothing noticed. */
  trouble(status: WatchedStatus): RecordTrouble | null;
  /**
   * Told when what is worth an issue changes: a recording that stands still or did not stop, or
   * null when that is over. Never for "stopping", and never for "still the same".
   */
  onStuck(listener: (stuck: RecordStuckReason | null) => void): void;
  /** Tests: other times than the real ones. */
  tune(times: { stallMs?: number; stopMs?: number; recoverMs?: number }): void;
}

export function createRecordWatch(opts: RecordWatchOptions = {}): RecordWatch {
  const now = opts.now ?? Date.now;
  let stallMs = opts.stallMs ?? RECORD_STALL_MS;
  let stopMs = opts.stopMs ?? RECORD_STOP_MS;
  let recoverMs = opts.recoverMs ?? RECORD_RECOVER_MS;

  /** The process whose recording is being counted. */
  let pid: number | null = null;
  /** The recording being counted: what its report last said, and when that last changed. */
  let seen: { mark: string; movedAt: number; paused: boolean } | null = null;
  let stalled = false;
  /** While stalled: since when it has been moving again. */
  let movingSince: number | null = null;
  let stopAt: number | null = null;
  let reported: RecordStuckReason | null = null;
  const listeners = new Set<(stuck: RecordStuckReason | null) => void>();

  const forget = (): void => {
    seen = null;
    stalled = false;
    movingSince = null;
    stopAt = null;
  };

  /** What moves while a recording is written: the bytes when the engine says them, else its running time. */
  const markOf = (r: Recording): string => (typeof r.bytes === 'number' ? `b${r.bytes}` : `t${r.timecode}`);

  /** Whether this is still the process (and a running one) the counts are about; if not, they are forgotten. */
  const same = (status: WatchedStatus): boolean => {
    const up = status.state === 'running' || status.state === 'starting';
    if (!up || status.pid !== pid) {
      forget();
      pid = up ? status.pid : null;
    }
    return up;
  };

  /**
   * One report. `record` undefined: the engine answered and said nothing of its recording (it
   * leaves it out when OBS inside it does not answer the question): a recording being counted has
   * not moved, as far as anyone can tell. Null: no answer at all, nothing is known, the counts stand.
   */
  const count = (record: Recording | null | undefined): void => {
    if (record === null) return;
    const t = now();
    if (record === undefined) {
      if (seen && !seen.paused && t - seen.movedAt >= stallMs) {
        stalled = true;
        movingSince = null;
      }
      return;
    }
    if (!record.active) return forget();
    const mark = markOf(record);
    if (record.paused) {
      // Standing still on purpose. A resume starts the count anew.
      seen = { mark, movedAt: t, paused: true };
      stalled = false;
      movingSince = null;
      return;
    }
    if (!seen || seen.paused) {
      seen = { mark, movedAt: t, paused: false };
      return;
    }
    if (mark !== seen.mark) {
      seen = { mark, movedAt: t, paused: false };
      if (!stalled) return;
      movingSince ??= t;
      if (t - movingSince >= recoverMs) {
        stalled = false;
        movingSince = null;
      }
      return;
    }
    // The same report again. Looks can come several a second (after a change) and the engine
    // renews its own report every 2 s, so the same twice is nothing by itself: standing still is
    // RECORD_STALL_MS of it, and "moving again" is broken by half of RECORD_RECOVER_MS of it.
    if (t - seen.movedAt >= recoverMs / 2) movingSince = null;
    if (t - seen.movedAt >= stallMs) stalled = true;
  };

  const current = (): RecordTrouble | null => {
    if (!seen) return null;
    if (stopAt !== null) return { kind: now() - stopAt < stopMs ? 'stopping' : 'not-stopped', since: new Date(stopAt).toISOString() };
    return stalled ? { kind: 'not-writing', since: new Date(seen.movedAt).toISOString() } : null;
  };

  const say = (): void => {
    const kind = current()?.kind;
    const next: RecordStuckReason | null = kind === 'not-writing' || kind === 'not-stopped' ? kind : null;
    if (next === reported) return;
    reported = next;
    // Never a file or a folder: the engine's log has those.
    if (next) opts.log?.warn({ reason: next }, next === 'not-writing' ? 'The recording is running but nothing is being added to it' : 'The recording did not stop');
    else opts.log?.info({}, 'The recording is no longer stuck');
    for (const fn of listeners) {
      try {
        fn(next);
      } catch (err) {
        opts.log?.warn({ error: err instanceof Error ? err.message : String(err) }, 'Recording watch: reporting failed');
      }
    }
  };

  return {
    look(status) {
      if (same(status)) count(status.health ? status.health.record : null);
      say();
    },
    stopTaken(status, record) {
      if (same(status)) {
        count(record);
        // Still recording after a stop the engine took: counted from the first such stop.
        if (record?.active) {
          seen ??= { mark: markOf(record), movedAt: now(), paused: record.paused };
          stopAt ??= now();
        }
      }
      say();
      return current();
    },
    trouble(status) {
      if (!same(status)) return null;
      return current();
    },
    onStuck(listener) {
      listeners.add(listener);
    },
    tune(times) {
      stallMs = times.stallMs ?? stallMs;
      stopMs = times.stopMs ?? stopMs;
      recoverMs = times.recoverMs ?? recoverMs;
    },
  };
}

const bound = new WeakMap<object, RecordWatch>();

export function bindRecordWatch(services: object, watch: RecordWatch): void {
  bound.set(services, watch);
}

/** The recording watch of these services, or null when there is no video engine (Relay Pro, tests, tools). */
export function recordWatchOf(services: object): RecordWatch | null {
  return bound.get(services) ?? null;
}
