// The recording, watched (obs-record-watch.ts): from the engine's reports alone, with a clock the
// test moves. A look every 5 s, as studio/obs.ts reads the engine.

import { describe, expect, it } from 'vitest';
import { RECORD_RECOVER_MS, RECORD_STALL_MS, RECORD_STOP_MS } from '../../../shared/server-obs.js';
import type { RecordStuckReason } from '../api/issues.js';
import { parseObsHealth, type ObsHealth } from './obs-health.js';
import { createRecordWatch, type WatchedStatus } from './obs-record-watch.js';

type Rec = NonNullable<ObsHealth['record']>;
const LOOK_MS = 5000;

function setup() {
  let t = 1_800_000_000_000;
  const said: (RecordStuckReason | null)[] = [];
  const watch = createRecordWatch({ now: () => t });
  watch.onStuck((s) => said.push(s));
  let pid = 100;
  const status = (record?: Rec | null, state: WatchedStatus['state'] = 'running'): WatchedStatus => ({
    state,
    pid: state === 'running' || state === 'starting' ? pid : null,
    // null: the engine did not answer. undefined: it answered and said nothing of a recording.
    health: record === null ? null : parseObsHealth({ ok: true, obs: 'running', outputs: {}, ...(record ? { record } : {}) }, new Date(t).toISOString()),
  });
  const code = (ms: number): string => `00:${String(Math.floor(ms / 60_000)).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.000`;
  return {
    watch,
    said,
    status,
    code,
    /** Time passes, then one look that finds this. */
    look(record?: Rec | null, state?: WatchedStatus['state']) {
      t += LOOK_MS;
      const s = status(record, state);
      watch.look(s);
      return watch.trouble(s)?.kind ?? null;
    },
    wait: (ms: number) => (t += ms),
    newProcess: () => pid++,
    now: () => t,
  };
}

describe('a recording whose file does not grow', () => {
  it('the running time stands still: said after RECORD_STALL_MS, not before, and once', () => {
    const w = setup();
    const stuck: Rec = { active: true, paused: false, timecode: '00:00:00.000' };
    expect(w.look({ active: false, paused: false, timecode: '00:00:00.000' })).toBeNull();
    expect(w.look(stuck)).toBeNull(); // first seen: the count starts here
    for (let ms = LOOK_MS; ms < RECORD_STALL_MS; ms += LOOK_MS) expect(w.look(stuck), `${ms} ms`).toBeNull();
    expect(w.look(stuck)).toBe('not-writing');
    expect(w.look(stuck)).toBe('not-writing');
    expect(w.said).toEqual(['not-writing']);
    // Since when: the last time it moved (when it was first seen), never a file or a folder.
    const trouble = w.watch.trouble(w.status(stuck));
    expect(Object.keys(trouble!).sort()).toEqual(['kind', 'since']);
    expect(Date.parse(trouble!.since)).toBe(w.now() - RECORD_STALL_MS - LOOK_MS);
  });

  it('the bytes stand still while the running time goes on: the bytes are what counts when the engine says them', () => {
    const w = setup();
    let ms = 0;
    const next = (): Rec => ({ active: true, paused: false, timecode: w.code((ms += LOOK_MS)), bytes: 0 });
    expect(w.look(next())).toBeNull();
    for (let i = 0; i < RECORD_STALL_MS / LOOK_MS - 1; i++) expect(w.look(next())).toBeNull();
    expect(w.look(next())).toBe('not-writing');
    // Without the bytes the same reports are a recording that runs: that is what the running time can't show.
    const blind = setup();
    ms = 0;
    for (let i = 0; i < 12; i++) expect(blind.look({ active: true, paused: false, timecode: blind.code((ms += LOOK_MS)) })).toBeNull();
    expect(blind.said).toEqual([]);
  });

  it('the engine stops saying anything of the recording (OBS inside it does not answer): it has not moved either', () => {
    const w = setup();
    expect(w.look({ active: true, paused: false, timecode: '00:00:03.000' })).toBeNull();
    for (let i = 0; i < RECORD_STALL_MS / LOOK_MS - 1; i++) expect(w.look(undefined)).toBeNull();
    expect(w.look(undefined)).toBe('not-writing');
    // No answer at all is another problem (video is not answering): nothing is concluded from it.
    const silent = setup();
    silent.look({ active: true, paused: false, timecode: '00:00:03.000' });
    for (let i = 0; i < 12; i++) expect(silent.look(null)).toBeNull();
  });
});

describe('a recording that works', () => {
  it('one that grows is never said, however long it runs, also when looked at many times a second', () => {
    const w = setup();
    for (let ms = 0; ms < 10 * 60_000; ms += LOOK_MS) expect(w.look({ active: true, paused: false, timecode: w.code(ms), bytes: ms * 300 })).toBeNull();
    // The quick looks after a change (every 250 ms) find the same bytes twice: that is not standing still.
    const rec: Rec = { active: true, paused: false, timecode: '00:10:00.000', bytes: 42 };
    for (let i = 0; i < 8; i++) {
      w.wait(250);
      w.watch.look(w.status(rec));
    }
    expect(w.watch.trouble(w.status(rec))).toBeNull();
    expect(w.said).toEqual([]);
  });

  it('a paused one is never said, and a resume starts the count anew', () => {
    const w = setup();
    const paused: Rec = { active: true, paused: true, timecode: '00:00:07.000' };
    expect(w.look({ active: true, paused: false, timecode: '00:00:05.000' })).toBeNull();
    for (let i = 0; i < 20; i++) expect(w.look(paused)).toBeNull();
    // Resumed, with the running time where the pause left it: judged only RECORD_STALL_MS from now.
    const resumed: Rec = { ...paused, paused: false };
    for (let ms = 0; ms < RECORD_STALL_MS; ms += LOOK_MS) expect(w.look(resumed), `${ms} ms after the resume`).toBeNull();
    expect(w.look(resumed)).toBe('not-writing');
    // Pausing a recording that stands still takes the word away: paused is standing still on purpose.
    expect(w.look({ ...resumed, paused: true })).toBeNull();
    expect(w.said).toEqual(['not-writing', null]);
  });

  it('one that just started is not judged: a slow start (nothing for 15 s, then it runs) says nothing', () => {
    const w = setup();
    const zero: Rec = { active: true, paused: false, timecode: '00:00:00.000' };
    expect(w.look(zero)).toBeNull();
    expect(w.look(zero)).toBeNull();
    expect(w.look(zero)).toBeNull();
    expect(w.look(zero)).toBeNull(); // 15 s without a frame
    for (let ms = LOOK_MS; ms < 60_000; ms += LOOK_MS) expect(w.look({ ...zero, timecode: w.code(ms) })).toBeNull();
    expect(w.said).toEqual([]);
  });

  it('one that stood still and moves again is fine only after RECORD_RECOVER_MS of moving: no flipping', () => {
    const w = setup();
    const stuck: Rec = { active: true, paused: false, timecode: '00:00:01.000' };
    for (let i = 0; i <= RECORD_STALL_MS / LOOK_MS; i++) w.look(stuck);
    expect(w.look(stuck)).toBe('not-writing');
    let ms = 1000;
    const moved = (): Rec => ({ ...stuck, timecode: w.code((ms += LOOK_MS)) });
    expect(w.look(moved())).toBe('not-writing'); // one frame more is not "fine"
    expect(w.look(stuck.timecode === w.code(ms) ? stuck : { ...stuck, timecode: w.code(ms) })).toBe('not-writing'); // stands again
    expect(w.look(moved())).toBe('not-writing');
    for (let at = LOOK_MS; at < RECORD_RECOVER_MS; at += LOOK_MS) expect(w.look(moved())).toBe('not-writing');
    expect(w.look(moved())).toBeNull();
    expect(w.said).toEqual(['not-writing', null]);
  });
});

describe('Stop', () => {
  it('a stop that works: nothing is said', () => {
    const w = setup();
    w.look({ active: true, paused: false, timecode: '00:00:05.000' });
    expect(w.watch.stopTaken(w.status(), { active: false, paused: false, timecode: '00:00:00.000', lastFile: 'a.mkv' })).toBeNull();
    expect(w.look({ active: false, paused: false, timecode: '00:00:00.000', lastFile: 'a.mkv' })).toBeNull();
    expect(w.said).toEqual([]);
  });

  it('a stop that takes a moment: stopping, then nothing, and never an issue', () => {
    const w = setup();
    const rec: Rec = { active: true, paused: false, timecode: '00:00:05.000' };
    w.look(rec);
    expect(w.watch.stopTaken(w.status(rec), rec)?.kind).toBe('stopping');
    expect(w.look(rec)).toBe('stopping');
    expect(w.look({ active: false, paused: false, timecode: '00:00:00.000' })).toBeNull();
    expect(w.said).toEqual([]);
  });

  it('a stop that does not work: stopping until RECORD_STOP_MS, then did not stop; pressed again, it stays that', () => {
    const w = setup();
    let ms = 0;
    const rec = (): Rec => ({ active: true, paused: false, timecode: w.code((ms += LOOK_MS)) });
    w.look(rec());
    const first = rec();
    const taken = w.watch.stopTaken(w.status(first), first);
    expect(taken?.kind).toBe('stopping');
    for (let at = LOOK_MS; at < RECORD_STOP_MS; at += LOOK_MS) expect(w.look(rec()), `${at} ms after Stop`).toBe('stopping');
    expect(w.look(rec())).toBe('not-stopped');
    expect(w.said).toEqual(['not-stopped']);
    // Stop again: the engine takes it again and still records. Not "stopping" once more.
    const again = rec();
    expect(w.watch.stopTaken(w.status(again), again)).toEqual({ kind: 'not-stopped', since: taken!.since });
    expect(w.said).toEqual(['not-stopped']);
    // It ends after all: over.
    expect(w.look({ active: false, paused: false, timecode: '00:00:00.000' })).toBeNull();
    expect(w.said).toEqual(['not-stopped', null]);
  });

  it('a stop of a recording that stands still: the stop is what is said', () => {
    const w = setup();
    const stuck: Rec = { active: true, paused: false, timecode: '00:00:00.000' };
    for (let i = 0; i <= RECORD_STALL_MS / LOOK_MS; i++) w.look(stuck);
    expect(w.look(stuck)).toBe('not-writing');
    expect(w.watch.stopTaken(w.status(stuck), stuck)?.kind).toBe('stopping');
    expect(w.said).toEqual(['not-writing', null]); // "stopping" is not an issue
    for (let at = 0; at < RECORD_STOP_MS; at += LOOK_MS) w.look(stuck);
    expect(w.watch.trouble(w.status(stuck))?.kind).toBe('not-stopped');
    expect(w.said).toEqual(['not-writing', null, 'not-stopped']);
  });
});

describe('after Restart video', () => {
  it('video restarting, stopped or switched off: nothing holds any more, at once', () => {
    for (const state of ['restarting', 'stopped', 'disabled'] as const) {
      const w = setup();
      const stuck: Rec = { active: true, paused: false, timecode: '00:00:00.000' };
      for (let i = 0; i <= RECORD_STALL_MS / LOOK_MS + 1; i++) w.look(stuck);
      w.watch.stopTaken(w.status(stuck), stuck);
      w.wait(RECORD_STOP_MS);
      expect(w.watch.trouble(w.status(stuck))?.kind, state).toBe('not-stopped');
      // What a page reads while video is down has no word of the recording, before any look.
      expect(w.watch.trouble(w.status(null, state)), state).toBeNull();
      expect(w.look(null, state)).toBeNull();
      expect(w.said.at(-1), state).toBeNull();
    }
  });

  it('the new process starts clean: not recording, and a new recording is counted from its own start', () => {
    const w = setup();
    const stuck: Rec = { active: true, paused: false, timecode: '00:00:00.000' };
    for (let i = 0; i <= RECORD_STALL_MS / LOOK_MS + 1; i++) w.look(stuck);
    expect(w.said).toEqual(['not-writing']);
    w.newProcess();
    // Even if the new process reported the very same thing, it is another recording.
    expect(w.look(stuck)).toBeNull();
    expect(w.said).toEqual(['not-writing', null]);
    expect(w.look({ active: false, paused: false, timecode: '00:00:00.000' })).toBeNull();
    for (let ms = 0; ms < 60_000; ms += LOOK_MS) expect(w.look({ active: true, paused: false, timecode: w.code(ms) })).toBeNull();
    expect(w.said).toEqual(['not-writing', null]);
  });
});
