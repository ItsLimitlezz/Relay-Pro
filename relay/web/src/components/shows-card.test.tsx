// The dashboard's shows (state/shows.ts, ShowsCard): which ones, and what they say.
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { fetchShows, parseShows, showLine, showsFor } from '../state/shows';
import { ShowsView } from './ShowsCard';

const NOW = Date.parse('2026-12-22T20:00:00');
const show = (id: string, date: string | null, stream?: unknown) => ({ id, name: `Night ${id}`, date, goLiveAt: '2026-12-26T02:00:00.000Z', timezone: 'America/Toronto', members: ['a', 'b'], stream });
const fed = (...ids: string[]) => ({ profiles: ids.map((profile) => ({ profile, builtIn: true })) });

describe('the dashboard\'s shows', () => {
  it('are this profile\'s, on air first, then the nearest night; past ones are gone', () => {
    const shows = parseShows({
      items: [show('later', '2027-01-09', fed('default')), show('soon', '2026-12-25', fed('default', 'p2')), show('other', '2026-12-23', fed('p2')), show('past', '2026-12-12', { ...fed('default'), onAir: true }),
        show('live', '2027-01-20', { ...fed('default'), onAir: true }), show('anyone', '2026-12-24')],
    });
    expect(showsFor(shows, 'default', NOW).map((s) => s.id)).toEqual(['live', 'anyone', 'soon']);
    expect(showsFor(shows, 'p2', NOW).map((s) => s.id)).toEqual(['other', 'anyone', 'soon']);
  });

  it('say the night in the show\'s own time zone, and open where the show is run', () => {
    const [s] = parseShows({ items: [show('a b', '2026-12-25', { ...fed('default'), onAir: true })] });
    expect(showLine(s!)).toMatch(/Dec 25 · 9:00\sPM · 2 overlays$/);
    const out = renderToStaticMarkup(<ShowsView shows={[s!]} />);
    expect(out).toContain('href="/studio/#/live?show=a%20b"');
    expect(out).toContain('On air');
    expect(renderToStaticMarkup(<ShowsView shows={[]} />)).toBe('');
  });

  it('take anything else than a list as no answer or no shows', async () => {
    expect(parseShows(null)).toEqual([]);
    expect(parseShows({ items: [null, 5, { name: 'no id' }] })).toEqual([]);
    const answer = (status: number, body: string) => (async () => new Response(body, { status })) as unknown as typeof fetch;
    expect(await fetchShows(answer(503, '{}'))).toBeNull();
    expect(await fetchShows(answer(200, 'not json'))).toBeNull();
    expect(await fetchShows(answer(200, '{"items":[]}'))).toEqual([]);
  });

  it('are read to the last page', async () => {
    const asked: string[] = [];
    const paged = (async (url: string) => {
      asked.push(url);
      return new Response(JSON.stringify(url.includes('cursor=') ? { items: [show('tonight', '2026-12-22')] } : { items: [show('old', '2026-01-02')], next: 'b=2' }));
    }) as unknown as typeof fetch;
    expect((await fetchShows(paged))?.map((s) => s.id)).toEqual(['old', 'tonight']);
    expect(asked).toEqual(['/studio/api/v1/shows?limit=200', '/studio/api/v1/shows?limit=200&cursor=b%3D2']);
  });

  it('another server\'s profile with the same id is not this one\'s: the show is on every profile\'s dashboard', () => {
    const shows = parseShows({ items: [show('theirs', '2026-12-25', { profiles: [{ connection: 'con_2', profile: 'default' }] })] });
    expect(showsFor(shows, 'p2', NOW).map((s) => s.id)).toEqual(['theirs']);
  });
});
