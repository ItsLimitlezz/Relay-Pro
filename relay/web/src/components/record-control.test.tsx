// Record on the dashboard (Relay Max): the running time, what the row says in each state of the
// engine, and what can be pressed.

import type { ServerObsStatus } from '@shared/server-obs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { clock, recordUi, RecordControlView, runningTime, timecodeMs } from './RecordControl';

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
