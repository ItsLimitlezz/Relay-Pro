// record.stuck (docs/API.md §17.2): Relay Max's recording is one per server, so the tracker opens
// the issue in every profile, a warning in each, and clears it everywhere when it is over.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { issueAffects } from '../../../shared/issues.js';
import { IssueTracker, RECORD_ISSUE_ID, recordStuckText, type RecordStuckReason } from './issues.js';
import type { ApiIssueCleared, ApiIssueRaised } from './types.js';

const A = 'default';
const B = 'prof-b';
let sent: string[];
let raised: ApiIssueRaised[];
let cleared: ApiIssueCleared[];
let tracker: IssueTracker;

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  raised = [];
  cleared = [];
  tracker = new IssueTracker({
    now: Date.now,
    raised: (p, src, d) => {
      expect(src).toEqual({ connection: 'core', platform: 'core' });
      raised.push(d);
      sent.push(`${p}:${d.update ? 'updated' : 'raised'}:${d.id}:${d.severity}`);
    },
    cleared: (p, _src, d) => {
      cleared.push(d);
      sent.push(`${p}:cleared:${d.id}:${d.resolution}`);
    },
    run: (fn) => fn(),
  });
  tracker.session(A, false);
  tracker.session(B, false);
});
afterEach(() => {
  tracker.close();
  vi.useRealTimers();
});

describe('record.stuck', () => {
  it('opens in every profile at once (the hold is the watch\'s), in plain words, and clears everywhere as recovered', () => {
    tracker.recording('not-writing');
    expect(sent).toEqual([`${A}:raised:record.stuck:warning`, `${B}:raised:record.stuck:warning`]);
    expect(raised[0]).toMatchObject({ id: RECORD_ISSUE_ID, kind: 'record.stuck', rule: null, severity: 'warning', title: "The recording isn't being saved", subject: { type: 'recording' }, onProgram: null, scene: null, update: false });
    expect(tracker.list(B).map((i) => i.id)).toEqual(['record.stuck']);
    vi.advanceTimersByTime(40_000);
    tracker.recording(null);
    expect(sent.slice(2)).toEqual([`${A}:cleared:record.stuck:recovered`, `${B}:cleared:record.stuck:recovered`]);
    expect(cleared[0]).toMatchObject({ kind: 'record.stuck', subject: { type: 'recording' }, durationMs: 40_000 });
    expect(tracker.list(A)).toEqual([]);
  });

  it('a warning also where a show is live, and it does not end with the show: a recording is not the stream', () => {
    tracker.session(A, true);
    tracker.recording('not-stopped');
    expect(sent).toEqual([`${A}:raised:record.stuck:warning`, `${B}:raised:record.stuck:warning`]);
    tracker.session(A, false);
    expect(sent).toHaveLength(2);
    expect(tracker.list(A).map((i) => i.id)).toEqual(['record.stuck']);
  });

  it('the same report again changes nothing; the other reason updates the words of the open issue', () => {
    tracker.recording('not-writing');
    tracker.recording('not-writing');
    expect(sent).toHaveLength(2);
    expect(raised[0]!.message).toMatch(/^A recording is running, but nothing is being added to it, so it may be empty or cut short\./);
    tracker.recording('not-stopped');
    expect(sent.slice(2)).toEqual([`${A}:updated:record.stuck:warning`, `${B}:updated:record.stuck:warning`]);
    expect(raised[2]).toMatchObject({ title: "The recording didn't stop", firstSeen: raised[0]?.firstSeen });
  });

  it('a profile made meanwhile has it too; beside studio.down each keeps its own id', () => {
    tracker.recording('not-writing');
    tracker.studio('restarting');
    tracker.profile('prof-c');
    expect(tracker.list('prof-c').map((i) => i.id).sort()).toEqual(['record.stuck', 'studio.down']);
    tracker.recording(null);
    expect(tracker.list('prof-c').map((i) => i.id)).toEqual(['studio.down']);
    tracker.profile('prof-d');
    expect(tracker.list('prof-d').map((i) => i.id)).toEqual(['studio.down']);
  });

  it('never raises when nothing was reported', () => {
    tracker.recording(null);
    tracker.session(A, true);
    expect(sent).toEqual([]);
  });

  it('both reasons: short words that say streaming goes on, name Restart video with what it costs a live show, and no file, folder or address', () => {
    const reasons: RecordStuckReason[] = ['not-writing', 'not-stopped'];
    for (const reason of reasons) {
      const { title, message } = recordStuckText(reason);
      expect(title.length).toBeLessThanOrEqual(120);
      expect(message.length).toBeGreaterThan(40);
      expect(message.length).toBeLessThanOrEqual(300);
      expect(message).toContain('Streaming goes on');
      expect(message).toMatch(/restart(ing)? video/);
      expect(message).toContain('a live show loses its picture');
      expect(`${title} ${message}`).not.toMatch(/[\\/]|\.mkv|\.mp4|recordings folder|CTD_|OBS|\d{2,}/);
    }
  });

  it('is said to affect "The recording"', () => {
    expect(issueAffects({ type: 'recording' })).toBe('The recording');
  });
});
