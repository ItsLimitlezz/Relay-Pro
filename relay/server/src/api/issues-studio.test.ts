// studio.down (docs/API.md §17.2): Relay Pro's Studio is one per server, so the tracker opens the
// issue in every profile, critical where a session runs, and clears it everywhere on recovery.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { issueAffects } from '../../../shared/issues.js';
import { IssueTracker, STUDIO_ISSUE_ID, type StudioDownReason } from './issues.js';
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

describe('studio.down', () => {
  it('opens in every profile at once (the hold is the health check\'s), in plain words, and clears everywhere as recovered', () => {
    tracker.studio('restarting');
    expect(sent).toEqual([`${A}:raised:studio.down:warning`, `${B}:raised:studio.down:warning`]);
    expect(raised[0]).toMatchObject({
      id: STUDIO_ISSUE_ID,
      kind: 'studio.down',
      rule: null,
      severity: 'warning',
      title: "Overlays and shows aren't running",
      subject: { type: 'studio' },
      onProgram: null,
      scene: null,
      update: false,
    });
    expect(raised[0]?.message).toContain('Restart Relay');
    expect(tracker.list(A).map((i) => i.id)).toEqual(['studio.down']);
    expect(tracker.list(B).map((i) => i.id)).toEqual(['studio.down']);

    vi.advanceTimersByTime(90_000);
    tracker.studio(null);
    expect(sent.slice(2)).toEqual([`${A}:cleared:studio.down:recovered`, `${B}:cleared:studio.down:recovered`]);
    expect(cleared[0]).toMatchObject({ kind: 'studio.down', subject: { type: 'studio' }, title: "Overlays and shows aren't running", durationMs: 90_000 });
    expect(tracker.list(A)).toEqual([]);
    expect(tracker.list(B)).toEqual([]);
  });

  it('is critical in a profile that is live and a warning elsewhere; the severity follows the session', () => {
    tracker.session(A, true);
    tracker.studio('restarting');
    expect(sent).toEqual([`${A}:raised:studio.down:critical`, `${B}:raised:studio.down:warning`]);

    // The session ends: the issue stays (it isn't the stream's) and is a warning again.
    tracker.session(A, false);
    expect(sent.slice(2)).toEqual([`${A}:updated:studio.down:warning`]);
    // Going live while it is down: critical, as an update of the open issue.
    tracker.session(B, true);
    expect(sent.slice(3)).toEqual([`${B}:updated:studio.down:critical`]);
    expect(tracker.list(B)[0]).toMatchObject({ severity: 'critical' });
  });

  it('the same report again changes nothing; another reason updates the text', () => {
    tracker.studio('starting');
    const first = raised[0]?.message;
    tracker.studio('starting');
    expect(sent).toHaveLength(2);
    tracker.studio('restarting');
    expect(sent.slice(2)).toEqual([`${A}:updated:studio.down:warning`, `${B}:updated:studio.down:warning`]);
    expect(raised[2]?.message).not.toBe(first);
    expect(raised[2]?.firstSeen).toBe(raised[0]?.firstSeen);
  });

  it('a profile made while it is down has the issue too; a deleted one loses it as removed', () => {
    tracker.studio('failed');
    tracker.profile('prof-c');
    expect(sent.slice(2)).toEqual(['prof-c:raised:studio.down:warning']);
    tracker.profile('prof-c'); // told again: nothing
    expect(sent).toHaveLength(3);
    tracker.forgetProfile('prof-c');
    expect(sent.slice(3)).toEqual(['prof-c:cleared:studio.down:removed']);
    tracker.studio(null);
    expect(sent.slice(4)).toEqual([`${A}:cleared:studio.down:recovered`, `${B}:cleared:studio.down:recovered`]);
    // Fine again: a profile made now has nothing.
    tracker.profile('prof-d');
    expect(tracker.list('prof-d')).toEqual([]);
  });

  it('never raises when nothing was reported, and clearing what isn\'t open is silent', () => {
    tracker.studio(null);
    tracker.session(A, true);
    tracker.session(A, false);
    expect(sent).toEqual([]);
  });

  it('every reason: short text that says what to do and names no path, setting or address', () => {
    const reasons: StudioDownReason[] = ['starting', 'restarting', 'failed', 'setup'];
    for (const reason of reasons) {
      tracker.studio(reason);
      const issue = tracker.list(A)[0];
      expect(issue?.title).toBe("Overlays and shows aren't running");
      const message = issue?.message ?? '';
      expect(message.length).toBeGreaterThan(40);
      expect(message.length).toBeLessThanOrEqual(300);
      expect(message).toMatch(/restart Relay/i);
      expect(message).toContain('log');
      expect(message).not.toMatch(/[\\/]|SKP_|STUDIO|OVERLAY|\d{2,}|[Tt]oken|[Ss]ecret|\bkeys?\b/);
      tracker.studio(null);
    }
  });

  it('is said to affect "Overlays and shows"', () => {
    expect(issueAffects({ type: 'studio' })).toBe('Overlays and shows');
  });
});
