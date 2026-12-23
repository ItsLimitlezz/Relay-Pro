import { describe, expect, it } from 'vitest';
import { listSessions, sessionDetail } from './report.js';
import { collect, renderExport, tables } from './export.js';
import { nightOf, pickShow, type ReportShowRef } from './show.js';
import { createRig, T0 } from './test-helpers.js';

const MIN = 60_000;
const iso = (ms: number): string => new Date(ms).toISOString();
/** A show as Overlay lists it, fed by this server's `default` profile, on T0's night (15:00 in New York). */
const show = (id: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  name: `Show ${id}`,
  date: '2026-11-19',
  timezone: 'America/New_York',
  dayBoundary: '12:00',
  live: false,
  stream: { onAir: true, profiles: [{ connection: 'c1', profile: 'default', builtIn: true }] },
  ...more,
});
const settle = (): Promise<void> => new Promise((r) => setImmediate(r));

describe('the show a stream was for (show.ts)', () => {
  it("an hour after midnight is still the night before, in the show's own zone", () => {
    expect(nightOf(Date.parse('2026-11-20T06:00:00Z'), 'America/New_York', '12:00')).toBe('2026-11-19');
    expect(nightOf(Date.parse('2026-11-20T17:00:00Z'), 'America/New_York', '12:00')).toBe('2026-11-20');
    expect(nightOf(Date.parse('2026-11-01T05:00:00Z'), 'UTC', '12:00')).toBe('2026-10-31');
    expect(nightOf(T0, 'Not/AZone', '12:00')).toBeNull();
  });

  it("is tonight's, though every show the profile feeds counts as on air", () => {
    expect(pickShow([show('later', { date: '2026-12-31' }), show('tonight'), show('past', { date: '2026-11-12' })], 'default', T0)).toEqual({ id: 'tonight', name: 'Show tonight' });
    expect(pickShow([show('later', { date: '2026-12-31' })], 'default', T0)).toBeNull();
  });

  it('of two the same night, is the one whose go-live is nearest; as near, the one running; else neither', () => {
    const early = show('early', { goLiveAt: iso(T0 + 5 * MIN) });
    const late = show('late', { goLiveAt: iso(T0 + 180 * MIN), live: true });
    expect(pickShow([late, early], 'default', T0)?.id).toBe('early');
    expect(pickShow([show('a'), show('b', { live: true })], 'default', T0)?.id).toBe('b');
    expect(pickShow([show('a'), show('b')], 'default', T0)).toBeNull();
  });

  it('is the one that found this stream, before any other', () => {
    const found = show('found', { goLiveAt: iso(T0 + 60 * MIN), foundStream: { at: iso(T0 + 2000), profile: 'c1/default' } });
    expect(pickShow([show('near', { goLiveAt: iso(T0) }), found], 'default', T0)?.id).toBe('found');
    // What it found last week is not this stream.
    const old = show('old', { goLiveAt: iso(T0 + 60 * MIN), foundStream: { at: iso(T0 - 7 * 86_400_000), profile: 'c1/default' } });
    expect(pickShow([show('near', { goLiveAt: iso(T0) }), old], 'default', T0)?.id).toBe('near');
  });

  it("is never another profile's, or another server's with the same profile id", () => {
    const by = (p: Record<string, unknown>) => show('x', { stream: { profiles: [p] } });
    expect(pickShow([by({ connection: 'c1', profile: 'club', builtIn: true })], 'default', T0)).toBeNull();
    expect(pickShow([by({ connection: 'c2', profile: 'default' })], 'default', T0)).toBeNull();
    expect(pickShow([null, 'x', {}, { id: 'y', stream: null }], 'default', T0)).toBeNull();
  });
});

describe('the show in a report', () => {
  it('is recorded at the start, follows a rename, and stays when nobody can say any more', async () => {
    let answer: ReportShowRef | null | Error = { id: 'sh1', name: 'Friday' };
    const asked: [string, number][] = [];
    const rig = createRig({
      show: async (profileId, startedAt) => {
        asked.push([profileId, startedAt]);
        if (answer instanceof Error) throw answer;
        return answer;
      },
    });
    rig.startSession('s1');
    await settle();
    expect(asked).toEqual([['default', T0]]);
    expect(sessionDetail(rig.reports.context(), 's1')?.show).toEqual({ id: 'sh1', name: 'Friday' });
    answer = { id: 'sh1', name: 'Friday, late' };
    await rig.reports.recorder.showTick();
    answer = null;
    await rig.reports.recorder.showTick();
    answer = new Error('down');
    await rig.reports.recorder.showTick();
    rig.stopSession();
    expect(listSessions(rig.reports.context(), {})[0]?.show).toEqual({ id: 'sh1', name: 'Friday, late' });
    // The last column of the summary, so the ones before it are where they were.
    const bundle = collect(rig.reports.context(), { sessionId: 's1' }, 'UTC')!;
    const summary = tables(bundle)[0]!;
    expect(summary.columns.at(-1)?.header).toBe('Show');
    expect(summary.rows[0]?.at(-1)).toBe('Friday, late');
    expect(JSON.parse(renderExport(bundle, 'json', 'r').body.toString('utf8')).sessions[0].show.name).toBe('Friday, late');
  });

  it('an answer that comes after the stream ended still counts, and none is null', async () => {
    let say!: (s: ReportShowRef | null) => void;
    const rig = createRig({ show: () => new Promise((r) => { say = r; }) });
    rig.startSession('s1');
    rig.stopSession();
    // Looked at in between: what the list keeps of an ended stream must not keep "no show".
    expect(listSessions(rig.reports.context(), {})[0]?.show).toBeNull();
    say({ id: 'sh1', name: 'Friday' });
    await settle();
    expect(sessionDetail(rig.reports.context(), 's1')?.show?.name).toBe('Friday');
    expect(listSessions(rig.reports.context(), {})[0]?.show?.name).toBe('Friday');
    const without = createRig();
    without.startSession('s2');
    expect(sessionDetail(without.reports.context(), 's2')?.show).toBeNull();
  });
});
