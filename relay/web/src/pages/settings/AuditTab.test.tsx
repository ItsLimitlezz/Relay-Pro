// Settings → Audit log, as drawn: one list of both logs, the filter, and the line when the Studio can't be read.
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AuditEntry } from '@shared/types';
import { AuditView, type AuditViewProps } from './AuditTab';
import { emptyAuditState, withRelayPage, withStudioPage, type AuditState, type StudioAuditEntry } from './audit-merge';

const noop = () => {};
const relay: AuditEntry[] = [
  { id: 2, ts: '2026-12-10T20:30:00.000Z', userId: 'u1', username: 'admin', action: 'destination.update', detail: 'Twitch: title', ip: '192.0.2.1' },
  { id: 1, ts: '2026-12-10T20:00:00.000Z', userId: null, username: null, action: 'session.start', detail: null, ip: null },
];
const studio: StudioAuditEntry[] = [
  { id: 'aud_1', at: '2026-12-10T20:15:00.000Z', action: 'overlay.create', actor: 'sam', ip: '192.0.2.2', details: { name: 'Lower third' } },
  { id: 'aud_2', at: '2026-12-10T19:00:00.000Z', action: 'something.new', actor: 'sam' },
];
const both = (): AuditState => withStudioPage(withRelayPage(emptyAuditState(), relay, 100), { items: studio });

const draw = (props: Partial<AuditViewProps>) =>
  renderToStaticMarkup(
    <AuditView state={undefined} error={null} loading={false} filter="all" onFilter={noop} loadingMore={false} onLoadMore={noop} onRefresh={noop} {...props} />,
  );

describe('AuditView', () => {
  it('both logs in one list, newest first, each row saying where it is from', () => {
    const out = draw({ state: both() });
    const at = (s: string) => {
      const i = out.indexOf(s);
      expect(i, s).toBeGreaterThan(-1);
      return i;
    };
    expect(at('destination.update')).toBeLessThan(at('Created an overlay'));
    expect(at('Created an overlay')).toBeLessThan(at('session.start'));
    expect(at('session.start')).toBeLessThan(at('something.new'));
    expect(out).toContain('on Lower third');
    expect(out).toContain('>Where<');
    expect(out).toContain('Everything');
    expect(out.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(out).not.toContain('Load more');
    expect(out).not.toContain('read right now');
  });

  it('the filter shows one log alone', () => {
    const relayOnly = draw({ state: both(), filter: 'relay' });
    expect(relayOnly).toContain('destination.update');
    expect(relayOnly).not.toContain('Created an overlay');
    expect(relayOnly).not.toContain('>Where<');
    const studioOnly = draw({ state: both(), filter: 'studio' });
    expect(studioOnly).toContain('Created an overlay');
    expect(studioOnly).not.toContain('destination.update');
  });

  it("the Studio unreadable: Relay's entries and one quiet line", () => {
    const state = withStudioPage(withRelayPage(emptyAuditState(), relay, 100), null);
    const out = draw({ state });
    expect(out).toContain('destination.update');
    expect(out).toContain('The overlays and shows entries can&#x27;t be read right now.');
    expect(draw({ state, filter: 'relay' })).not.toContain('read right now');
    const only = draw({ state, filter: 'studio' });
    expect(only).toContain('read right now');
    expect(only).toContain('Nothing recorded yet.');
  });

  it('offers Load more while a log has more', () => {
    const state = withStudioPage(withRelayPage(emptyAuditState(), relay, 2), { items: studio });
    expect(draw({ state })).toContain('Load more');
  });

  it('draws what the logs say as text, never as markup', () => {
    const evil = '<img src=x onerror=alert(1)>';
    const state = withStudioPage(
      withRelayPage(emptyAuditState(), [{ id: 1, ts: '2026-12-10T20:00:00.000Z', userId: null, username: evil, action: evil, detail: evil, ip: evil }], 100),
      { items: [{ id: 'aud_1', at: '2026-12-10T20:15:00.000Z', action: evil, actor: evil, ip: evil, target: evil, details: { name: evil, reason: evil } }] },
    );
    const out = draw({ state });
    expect(out).not.toContain('<img');
    expect(out).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('loading, and a first load that failed', () => {
    expect(draw({ loading: true })).toContain('Loading…');
    const failed = draw({ error: 'Could not reach the server' });
    expect(failed).toContain('Couldn&#x27;t load the audit log');
    expect(failed).toContain('Try again');
  });
});
