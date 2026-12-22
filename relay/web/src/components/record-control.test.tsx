// Record on the dashboard (Relay Max): the running time, what the row says in each state of the
// engine, and what can be pressed.

import { RECORD_STALL_MS, RECORD_STOP_MS, RECORD_TROUBLE_ASK_ADMIN, RECORD_TROUBLE_TEXT, type RecordTrouble, type ServerObsStatus } from '@shared/server-obs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { recordingValue, restartQuestion } from '../state/server-obs';
import { afterRecord, clock, recordUi, RecordControlView, runningTime, timecodeMs } from './RecordControl';

const NOW = Date.parse('2026-12-18T04:00:10.000Z');
const AT = '2026-12-18T04:00:08.000Z'; // the status was read 2 s ago
const noop = () => {};
type Rec = NonNullable<NonNullable<ServerObsStatus['health']>['record']>;
const st = (record?: Rec, more: Partial<ServerObsStatus> = {}): ServerObsStatus =>
  ({
    enabled: true,
    forced: true,
    setting: false,
    state: 'running',
    pid: 1,
    restarts: 0,
    crashes: 0,
    lastExit: null,
    problem: null,
    since: '2026-12-18T03:00:00.000Z',
    webPort: 4860,
    wsPort: 4455,
    profileId: 'default',
    health: { ok: true, obs: 'running', outputs: { landscape: 'live', vertical: 'off' }, fps: 30, cpu: 10, skippedFrames: 0, at: AT, ...(record ? { record } : {}) },
    ...more,
  }) as unknown as ServerObsStatus;
/** The engine's web server answers, OBS inside it is still starting: its health says so, and not OK. */
const engineStarting = (): ServerObsStatus => {
  const base = st({ active: false, paused: false, timecode: '00:00:00.000' });
  return { ...base, health: { ...base.health!, ok: false, obs: 'starting' } };
};
const view = (status: ServerObsStatus | null, o: { busy?: 'start' | 'stop' | 'pause' | 'resume' | null; error?: string | null } = {}) =>
  renderToStaticMarkup(<RecordControlView ui={recordUi(status, NOW)} busy={o.busy ?? null} error={o.error ?? null} onAction={noop} />);

describe('the running time', () => {
  it('reads the engine\'s timecode, with or without its thousandths', () => {
    expect(timecodeMs('00:12:34.567')).toBe(754_567);
    expect(timecodeMs('01:00:00')).toBe(3_600_000);
    expect(timecodeMs('100:00:01.5')).toBe(360_001_500);
    for (const bad of ['', '<b>', '12:34', '00:61:00', undefined]) expect(timecodeMs(bad)).toBeNull();
    expect(clock(754_567)).toBe('00:12:34');
    expect(clock(360_001_500)).toBe('100:00:01');
    expect(clock(-5)).toBe('00:00:00');
  });

  it('counts on from what the engine said while it records; stands still while paused; says nothing without a timecode', () => {
    expect(runningTime({ active: true, paused: false, timecode: '00:12:34.567' }, AT, NOW)).toBe('00:12:36');
    expect(runningTime({ active: true, paused: true, timecode: '00:12:34.567' }, AT, NOW)).toBe('00:12:34');
    expect(runningTime({ active: false, paused: false, timecode: '00:00:00.000' }, AT, NOW)).toBe('00:00:00');
    // A clock that is behind the server's never runs the time backwards; a missing time adds nothing.
    expect(runningTime({ active: true, paused: false, timecode: '00:00:05.000' }, AT, Date.parse(AT) - 60_000)).toBe('00:00:05');
    expect(runningTime({ active: true, paused: false, timecode: '00:00:05.000' }, undefined, NOW)).toBe('00:00:05');
    expect(runningTime({ active: true, paused: false, timecode: '' }, AT, NOW)).toBeNull();
  });
});

describe('what the row says, and what can be pressed', () => {
  it('not recording: Record', () => {
    expect(recordUi(st({ active: false, paused: false, timecode: '00:00:00.000' }), NOW)).toEqual({ state: 'idle', text: 'Not recording.', value: 'Not recording.', actions: ['start'] });
    const out = view(st({ active: false, paused: false, timecode: '00:00:00.000' }));
    expect(out).toContain('data-state="idle"');
    expect(out).toContain('Not recording.');
    expect(out).toMatch(/<button[^>]*>(<[^>]+>)*Record</);
    expect(out).not.toContain('disabled');
    expect(out).not.toMatch(/Pause|Stop recording|Resume/);
  });

  it('after a recording: the last file by its name', () => {
    expect(recordUi(st({ active: false, paused: false, timecode: '00:00:00.000', lastFile: '2026-12-18 04-00-00.mkv' }), NOW).text).toBe('Not recording. Last recording: 2026-12-18 04-00-00.mkv');
  });

  it('recording: its running time, Pause and Stop recording', () => {
    const ui = recordUi(st({ active: true, paused: false, timecode: '00:12:34.567' }), NOW);
    // After the row's label "Recording", the time alone: the word is not said twice.
    expect(ui).toEqual({ state: 'recording', text: 'Recording 00:12:36', value: '00:12:36', actions: ['pause', 'stop'] });
    expect(recordUi(st({ active: true, paused: false, timecode: '' }), NOW)).toMatchObject({ text: 'Recording', value: 'On' });
    const out = view(st({ active: true, paused: false, timecode: '00:12:34.567' }));
    expect(out).toContain('status-record-dot');
    expect(out.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')).toContain('Recording 00:12:36');
    expect(out).not.toContain('Recording 00:12:36'); // the label, then the time
    expect(out).toMatch(/>Pause</);
    expect(out).toMatch(/>Stop recording</);
    expect(out).not.toMatch(/>Record</);
  });

  it('paused: where it stands, Resume and Stop recording', () => {
    expect(recordUi(st({ active: true, paused: true, timecode: '00:12:34.567' }), NOW)).toEqual({ state: 'paused', text: 'Paused at 00:12:34', value: 'Paused at 00:12:34', actions: ['resume', 'stop'] });
    const out = view(st({ active: true, paused: true, timecode: '00:12:34.567' }));
    expect(out).toMatch(/>Resume</);
    expect(out).not.toContain('status-record-dot');
  });

  it('nothing to press while the status is not read, video is not running, or the engine has no recording to report; the row is there all the same', () => {
    const cases: [ServerObsStatus | null, string, string][] = [
      [null, 'checking', 'Checking video…'],
      [st(undefined, { state: 'starting', health: null }), 'down', 'Video is starting.'],
      [st(undefined, { state: 'restarting', health: null }), 'down', 'Video is starting.'],
      [st(undefined, { state: 'stopped', health: null, problem: 'x' }), 'down', 'Video is not running.'],
      [st(undefined, { health: null }), 'down', 'Video is not answering.'],
      [st(), 'none', 'This version of video can’t record from here.'],
      // The engine answers while OBS inside it is still coming up; it refuses to record until it is.
      [engineStarting(), 'down', 'Video is starting.'],
    ];
    for (const [status, state, text] of cases) {
      const ui = recordUi(status, NOW);
      expect([ui.state, ui.text, ui.actions]).toEqual([state, text, []]);
      const out = view(status);
      expect(out, text).toContain(text);
      expect(out).toMatch(/<button[^>]*disabled=""[^>]*>(<[^>]+>)*Record</); // the row keeps its height
    }
  });

  it('a refusal is said in the engine\'s words, as an alert; one action at a time', () => {
    const out = view(st({ active: true, paused: false, timecode: '00:00:05.000' }), { error: 'The record output is already running.', busy: 'pause' });
    expect(out).toContain('role="alert"');
    expect(out).toContain('The record output is already running.');
    // Pause is working: Stop waits for it.
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*>(<[^>]+>)*Stop recording/);
  });

  it('names no path and no address', () => {
    const out = view(st({ active: false, paused: false, timecode: '00:00:00.000', lastFile: 'show.mkv' }));
    const said = out.replace(/<[^>]+>/g, ' ');
    expect(said).toContain('Last recording: show.mkv');
    expect(said).not.toMatch(/\/|\\|https?:/);
  });
});

// The engine says "recording" while nothing is written, or after a stop it took: Relay says so
// (the status' `recordTrouble`), and the row offers the way out that works.
describe('a recording that stands still or did not stop', () => {
  const recording: Rec = { active: true, paused: false, timecode: '00:00:00.000' };
  const trouble = (kind: RecordTrouble['kind']): Partial<ServerObsStatus> => ({ recordTrouble: { kind, since: AT } });
  const admin = (status: ServerObsStatus, fed: 'live' | 'offline' = 'offline') => ({ question: restartQuestion(status, fed), onRestart: noop });
  const row = (status: ServerObsStatus, o: { restart?: ReturnType<typeof admin> | null; error?: string | null } = {}) =>
    renderToStaticMarkup(<RecordControlView ui={recordUi(status, NOW)} busy={null} error={o.error ?? null} onAction={noop} restart={o.restart ?? null} />);
  const words = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

  it('a file that does not grow: not "Recording" with a running time, but that it is not being saved, why it matters and what to do', () => {
    const status = st(recording, trouble('not-writing'));
    const ui = recordUi(status, NOW);
    expect(ui).toEqual({ state: 'recording', text: 'Not being saved', value: 'Not being saved', actions: ['stop'], trouble: { kind: 'not-writing', note: RECORD_TROUBLE_TEXT['not-writing'].message } });
    const out = row(status, { restart: admin(status) });
    expect(out).toContain('data-trouble="not-writing"');
    expect(words(out)).toContain('Recording Not being saved');
    expect(out).not.toContain('status-record-dot'); // no red dot that says all is well
    expect(out).not.toMatch(/00:00:\d\d/);
    expect(out).toContain('role="alert"');
    expect(words(out)).toContain(`Nothing has been added to this recording for ${RECORD_STALL_MS / 1000} seconds or more`);
    expect(words(out)).toContain('restarting video ends it');
    expect(out).toMatch(/>Stop recording</);
    expect(out).toMatch(/>Restart video</);
    expect(out).not.toMatch(/>Pause</);
  });

  it('a recording that grows, a paused one and one that just started read as before: no word of trouble, no Restart video', () => {
    for (const rec of [{ ...recording, timecode: '00:12:34.567' }, { ...recording, paused: true, timecode: '00:12:34.567' }, recording]) {
      const status = st(rec);
      expect(recordUi(status, NOW).trouble).toBeUndefined();
      const out = row(status, { restart: admin(status) });
      expect(out).not.toContain('data-trouble');
      expect(out).not.toContain('Restart video');
      expect(out).not.toContain('role="alert"');
    }
    expect(recordUi(st(recording), NOW)).toEqual({ state: 'recording', text: 'Recording 00:00:02', value: '00:00:02', actions: ['pause', 'stop'] });
  });

  it('Stop that the engine took while it still records: still stopping, nothing to press, no alarm yet', () => {
    const status = st(recording, trouble('stopping'));
    expect(recordUi(status, NOW)).toMatchObject({ value: 'Stopping…', actions: [], trouble: { kind: 'stopping' } });
    const out = row(status, { restart: admin(status) });
    expect(words(out)).toContain('Recording Stopping…');
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*>(<[^>]+>)*Stop recording/);
    expect(out).not.toMatch(/>Record</);
    expect(out).not.toContain('Restart video');
    expect(out).not.toContain('role="alert"');
  });

  it('the answer to Stop decides what the row says until the status is read again: 200 stopped, 202 still stopping', () => {
    const before = st({ ...recording, timecode: '00:00:09.000' });
    // 200, not recording: stopped, and a word of trouble from before goes with the recording.
    const stopped = afterRecord({ ...before, ...trouble('not-writing') } as ServerObsStatus, { record: { active: false, paused: false, timecode: '00:00:00.000', lastFile: 'a.mkv' } }, AT)!;
    expect(recordUi(stopped, NOW)).toMatchObject({ state: 'idle', text: 'Not recording. Last recording: a.mkv' });
    expect(stopped.recordTrouble).toBeUndefined();
    // 202: the engine took it and still records. Never "Not recording", never plain "Recording".
    const stopping = afterRecord(before, { record: { ...recording, timecode: '00:00:09.500' }, stopping: true }, AT)!;
    expect(stopping.recordTrouble).toEqual({ kind: 'stopping', since: AT });
    expect(recordUi(stopping, NOW)).toMatchObject({ value: 'Stopping…', actions: [] });
    // Pause on a recording that stands still keeps what Relay said of it until the status says otherwise.
    expect(afterRecord({ ...before, ...trouble('not-writing') } as ServerObsStatus, { record: { ...recording, paused: true } }, AT)!.recordTrouble?.kind).toBe('not-writing');
    // Nothing to go by: the status is read again.
    expect(afterRecord(before, { record: null })).toBeNull();
    expect(afterRecord(null, { record: recording })).toBeNull();
  });

  it('Stop that did not stop: said, with Stop to try again and Restart video; the server\'s refusal is not said twice', () => {
    const status = st(recording, trouble('not-stopped'));
    const out = row(status, { restart: admin(status), error: RECORD_TROUBLE_TEXT['not-stopped'].message });
    expect(words(out)).toContain('Recording Did not stop');
    expect(words(out)).toContain(`still running ${RECORD_STOP_MS / 1000} seconds after Stop. Restarting video ends it.`);
    expect(out.split(RECORD_TROUBLE_TEXT['not-stopped'].message)).toHaveLength(2);
    expect(out).toMatch(/>Stop recording</);
    expect(out).toMatch(/>Restart video</);
    // Another error is still said.
    expect(row(status, { restart: admin(status), error: 'Video did not answer in time.' })).toContain('Video did not answer in time.');
  });

  it('Restart video is the existing action with its question: while a show is live it says what the show loses', () => {
    const status = st(recording, trouble('not-stopped'));
    expect(admin(status, 'live').question).toBe('Restart video? The live show loses its picture until it is back, and ends on every platform if that takes more than 15 seconds.');
    expect(admin(status).question).toBe('Restart video? Its outputs stop for a few seconds.');
    // It takes a second tap (the confirm button): the first shows nothing but the button's name.
    const out = row(status, { restart: admin(status, 'live') });
    expect(out).toMatch(/>Restart video</);
    expect(out).not.toContain('loses its picture');
  });

  it('an operator can\'t restart video: no button, and the row says who can', () => {
    for (const kind of ['not-writing', 'not-stopped'] as const) {
      const out = row(st(recording, trouble(kind)));
      expect(out).not.toMatch(/>Restart video</);
      expect(words(out)).toContain(RECORD_TROUBLE_ASK_ADMIN);
      expect(out).toMatch(/>Stop recording</);
    }
    expect(row(st(recording, trouble('not-stopped')), { restart: admin(st(recording)) })).not.toContain(RECORD_TROUBLE_ASK_ADMIN);
  });

  it('after Restart video: the word is gone with the process; the engine left its recording out of a report: still said', () => {
    expect(recordUi(st(undefined, { state: 'restarting', health: null }), NOW)).toEqual({ state: 'down', text: 'Video is starting.', value: 'Video is starting.', actions: [] });
    expect(recordUi(st({ active: false, paused: false, timecode: '00:00:00.000' }), NOW)).toMatchObject({ state: 'idle', actions: ['start'] });
    // A stale word next to an engine that says it is not recording never wins.
    expect(recordUi(st({ active: false, paused: false, timecode: '00:00:00.000' }, trouble('not-stopped')), NOW).trouble).toBeUndefined();
    expect(recordUi(st(undefined, trouble('not-writing')), NOW)).toMatchObject({ value: 'Not being saved', actions: ['stop'] });
  });

  it('Settings › Health and logs says the same in its Recording row', () => {
    expect(recordingValue(recording, { kind: 'not-writing', since: AT })).toBe('Not being saved');
    expect(recordingValue(recording, { kind: 'stopping', since: AT })).toBe('Stopping…');
    expect(recordingValue(recording, { kind: 'not-stopped', since: AT })).toBe('Did not stop');
    expect(recordingValue({ ...recording, timecode: '00:00:09.100' })).toBe('Recording 00:00:09');
    expect(recordingValue({ active: false, paused: false, timecode: '' }, { kind: 'not-stopped', since: AT })).toBe('Not recording');
  });

  it('none of it names a file, a folder or an address', () => {
    for (const kind of ['not-writing', 'stopping', 'not-stopped'] as const) {
      const said = words(row(st({ ...recording, lastFile: 'show.mkv' }, trouble(kind)))).replace('Settings › Video', '');
      expect(said).not.toMatch(/\/|\\|https?:|\.mkv/);
    }
  });
});
