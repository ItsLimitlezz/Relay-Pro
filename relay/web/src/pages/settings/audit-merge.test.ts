// Settings → Audit log: Relay's log and the Studio's as one list (audit-merge.ts).
import { describe, expect, it } from 'vitest';
import type { AuditEntry } from '@shared/types';
import {
  AUDIT_MIN_STEP,
  emptyAuditState,
  fetchStudioAudit,
  loadAudit,
  loadOlderAudit,
  mergeAudit,
  parseStudioAuditPage,
  relayAuditRow,
  studioAuditRow,
  withRelayPage,
  withStudioPage,
  type AuditFetchers,
  type AuditFilter,
  type AuditState,
  type StudioAuditEntry,
  type StudioAuditPage,
} from './audit-merge';

const T0 = Date.parse('2026-12-01T00:00:00.000Z');
const iso = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();

/** A Relay entry; ids grow with time, as the table's do. */
const relayEntry = (id: number, minutes: number, extra: Partial<AuditEntry> = {}): AuditEntry => ({
  id,
  ts: iso(minutes),
  userId: 'u1',
  username: 'admin',
  action: 'session.start',
  detail: null,
  ip: '192.0.2.1',
  ...extra,
});
const studioEntry = (n: number, minutes: number, extra: Partial<StudioAuditEntry> = {}): StudioAuditEntry => ({
  id: `aud_${String(n).padStart(6, '0')}`,
  at: iso(minutes),
  action: 'overlay.create',
  actor: 'admin',
  ...extra,
});

/** Two fake paged logs (newest first), as the two servers page them, and what was asked of them. */
function fakeLogs(relay: AuditEntry[], studio: StudioAuditEntry[], opts: { studioFailsAfter?: number; relayFailsAfter?: number } = {}) {
  const calls = { relay: [] as (number | undefined)[], studio: [] as (string | undefined)[] };
  const fetchers: AuditFetchers = {
    relay: async (limit, before) => {
      calls.relay.push(before);
      if (opts.relayFailsAfter !== undefined && calls.relay.length > opts.relayFailsAfter) throw new Error('relay is down');
      return relay.filter((e) => before === undefined || e.id < before).slice(0, limit);
    },
    studio: async (limit, cursor) => {
      calls.studio.push(cursor);
      if (opts.studioFailsAfter !== undefined && calls.studio.length > opts.studioFailsAfter) return null;
      const from = cursor === undefined ? 0 : studio.findIndex((e) => e.id === cursor) + 1;
      const items = studio.slice(from, from + limit);
      const last = items[items.length - 1];
      return from + limit < studio.length && last ? { items, next: last.id } : { items };
    },
  };
  return { fetchers, calls };
}

/** The whole of both logs in the order the page must show them: by time, Relay's first on a tie, each in its own order. */
function expected(relay: AuditEntry[], studio: StudioAuditEntry[]): string[] {
  const all = [
    ...relay.map((e, i) => ({ key: `relay:${e.id}`, t: Date.parse(e.ts), s: 0, i })),
    ...studio.map((e, i) => ({ key: `studio:${e.id}`, t: Date.parse(e.at), s: 1, i })),
  ];
  return all.sort((a, b) => b.t - a.t || a.s - b.s || a.i - b.i).map((x) => x.key);
}

const keys = (state: AuditState, filter: AuditFilter = 'all') => mergeAudit(state, filter).rows.map((r) => r.key);

/** Presses "Load more" until nothing is left, checking at each step that what shows is the start of the whole list. */
async function readAll(fetchers: AuditFetchers, limit: number, want: string[], filter: AuditFilter = 'all'): Promise<{ state: AuditState; presses: number }> {
  let state = await loadAudit(fetchers, limit);
  let shown = keys(state, filter);
  expect(shown).toEqual(want.slice(0, shown.length));
  let presses = 0;
  while (mergeAudit(state, filter).waiting.length > 0) {
    if (++presses > 10_000) throw new Error('"Load more" never ends');
    const out = await loadOlderAudit(state, filter, fetchers, limit);
    expect(out.error).toBeUndefined();
    const next = keys(out.state, filter);
    // Nothing shown moves or goes, and what is added continues the list.
    expect(next.slice(0, shown.length)).toEqual(shown);
    expect(next).toEqual(want.slice(0, next.length));
    expect(next.length).toBeGreaterThan(shown.length - 1);
    state = out.state;
    shown = next;
  }
  expect(shown).toEqual(want);
  return { state, presses };
}

/** A small seeded generator (mulberry32), so a failing case can be run again. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('mergeAudit', () => {
  it('merges the two logs by time, newest first', () => {
    const relay = [relayEntry(3, 50), relayEntry(2, 30), relayEntry(1, 10)];
    const studio = [studioEntry(1, 40), studioEntry(2, 20)];
    const state = withStudioPage(withRelayPage(emptyAuditState(), relay, 100), { items: studio });
    expect(keys(state)).toEqual(['relay:3', 'studio:aud_000001', 'relay:2', 'studio:aud_000002', 'relay:1']);
    expect(mergeAudit(state, 'all').waiting).toEqual([]);
  });

  it('at the same time, Relay first, each log in its own order', () => {
    const relay = [relayEntry(2, 5), relayEntry(1, 5)];
    const studio = [studioEntry(1, 5), studioEntry(2, 5)];
    const state = withStudioPage(withRelayPage(emptyAuditState(), relay, 100), { items: studio });
    expect(keys(state)).toEqual(['relay:2', 'relay:1', 'studio:aud_000001', 'studio:aud_000002']);
  });

  it("stops where a log that has more runs out: an unread row could belong above the other's", () => {
    // Relay's page ends at minute 30 with more to come; the Studio's rows at 20 and 10 must wait.
    const relay = [relayEntry(9, 50), relayEntry(8, 30)];
    const studio = [studioEntry(1, 40), studioEntry(2, 20), studioEntry(3, 10)];
    const state = withStudioPage(withRelayPage(emptyAuditState(), relay, 2), { items: studio });
    const view = mergeAudit(state, 'all');
    expect(view.rows.map((r) => r.key)).toEqual(['relay:9', 'studio:aud_000001', 'relay:8']);
    expect(view.waiting).toEqual(['relay']);
    // Relay's next page has a row between them, and the list goes on in order.
    const next = withRelayPage(state, [relayEntry(7, 15)], 2);
    expect(keys(next)).toEqual(['relay:9', 'studio:aud_000001', 'relay:8', 'studio:aud_000002', 'relay:7', 'studio:aud_000003']);
    expect(mergeAudit(next, 'all').waiting).toEqual([]);
  });

  it('shows nothing of one log while the other has not answered at all', () => {
    const state = withRelayPage(emptyAuditState(), [relayEntry(1, 10)], 100);
    expect(mergeAudit(state, 'all')).toEqual({ rows: [], waiting: ['studio'] });
    expect(mergeAudit(emptyAuditState(), 'all')).toEqual({ rows: [], waiting: ['relay', 'studio'] });
  });

  it('waits for both when both run out together', () => {
    const state = withStudioPage(withRelayPage(emptyAuditState(), [], 1), { items: [], next: 'aud_x' });
    // Relay's short page is its last; the Studio has more.
    expect(mergeAudit(state, 'all').waiting).toEqual(['studio']);
    const both = withStudioPage(withRelayPage(emptyAuditState(), [relayEntry(5, 9)], 1), { items: [studioEntry(1, 9)], next: 'aud_000001' });
    expect(mergeAudit(both, 'all')).toMatchObject({ waiting: ['relay'] });
    expect(keys(both)).toEqual(['relay:5']);
  });

  it('one log alone is all that was read of it, and waits only for its own next page', () => {
    const relay = [relayEntry(9, 50), relayEntry(8, 30)];
    const studio = [studioEntry(1, 40), studioEntry(2, 20)];
    const state = withStudioPage(withRelayPage(emptyAuditState(), relay, 2), { items: studio });
    expect(mergeAudit(state, 'relay')).toMatchObject({ waiting: ['relay'] });
    expect(keys(state, 'relay')).toEqual(['relay:9', 'relay:8']);
    expect(mergeAudit(state, 'studio')).toMatchObject({ waiting: [] });
    expect(keys(state, 'studio')).toEqual(['studio:aud_000001', 'studio:aud_000002']);
  });

  it("keeps a log's own order when its clock went back or a time does not parse", () => {
    // Relay is newest first by id; id 2 was written with the clock an hour behind, id 1 with no time.
    const relay = [relayEntry(3, 100), relayEntry(2, 200), relayEntry(1, 0, { ts: 'not a time' })];
    const studio = [studioEntry(1, 150), studioEntry(2, 90)];
    const state = withStudioPage(withRelayPage(emptyAuditState(), relay, 100), { items: studio });
    const shown = keys(state);
    expect(shown.filter((k) => k.startsWith('relay:'))).toEqual(['relay:3', 'relay:2', 'relay:1']);
    expect(shown).toEqual(['studio:aud_000001', 'relay:3', 'relay:2', 'relay:1', 'studio:aud_000002']);
  });

  it('a row sent twice (a page that overlaps the one before) shows once', () => {
    let state = withRelayPage(emptyAuditState(), [relayEntry(3, 30), relayEntry(2, 20)], 2);
    state = withRelayPage(state, [relayEntry(2, 20), relayEntry(1, 10)], 2);
    state = withStudioPage(state, { items: [studioEntry(1, 25)], next: 'aud_000001' });
    state = withStudioPage(state, { items: [studioEntry(1, 25), studioEntry(2, 5)] });
    expect(keys(state, 'relay')).toEqual(['relay:3', 'relay:2', 'relay:1']);
    expect(keys(state, 'studio')).toEqual(['studio:aud_000001', 'studio:aud_000002']);
    expect(state.relay.cursor).toBe(1);
  });
});

describe('paging the two logs', () => {
  it('asks each log for its own next page by its own cursor', async () => {
    const relay = [5, 4, 3, 2, 1].map((id) => relayEntry(id, id * 10));
    const studio = [1, 2, 3, 4, 5].map((n) => studioEntry(n, 55 - n * 10));
    const { fetchers, calls } = fakeLogs(relay, studio);
    await readAll(fetchers, 2, expected(relay, studio));
    expect(calls.relay).toEqual([undefined, 4, 2]);
    expect(calls.studio).toEqual([undefined, 'aud_000002', 'aud_000004']);
  });

  it('one press shows at least a step of rows when there are that many', async () => {
    const relay = Array.from({ length: 300 }, (_, i) => relayEntry(300 - i, 3000 - i * 10));
    // The Studio's rows are all older than Relay's first two pages.
    const studio = Array.from({ length: 120 }, (_, i) => studioEntry(i, 400 - i));
    const { fetchers } = fakeLogs(relay, studio);
    const first = await loadAudit(fetchers, 100);
    const before = keys(first).length;
    const out = await loadOlderAudit(first, 'all', fetchers, 100);
    expect(keys(out.state).length - before).toBeGreaterThanOrEqual(AUDIT_MIN_STEP);
  });

  it('never skips or reorders, whatever the page size and however the times fall', async () => {
    for (let seed = 1; seed <= 60; seed++) {
      const rand = rng(seed);
      const relayCount = Math.floor(rand() * 40);
      const studioCount = Math.floor(rand() * 40);
      // Times in a small range, so many rows share a minute; runs where one log is far busier.
      const spread = 5 + Math.floor(rand() * 60);
      const times = (n: number) => Array.from({ length: n }, () => Math.floor(rand() * spread)).sort((a, b) => b - a);
      const relay = times(relayCount).map((m, i) => relayEntry(relayCount - i, m));
      const studio = times(studioCount).map((m, i) => studioEntry(i, m));
      const limit = 1 + Math.floor(rand() * 7);
      const want = expected(relay, studio);
      const { fetchers } = fakeLogs(relay, studio);
      for (const filter of ['all', 'relay', 'studio'] as const) {
        const only = filter === 'all' ? want : want.filter((k) => k.startsWith(`${filter}:`));
        await readAll(fetchers, limit, only, filter);
      }
    }
  });

  it('changing the filter between presses keeps the list whole', async () => {
    const relay = Array.from({ length: 23 }, (_, i) => relayEntry(23 - i, 100 - i * 3));
    const studio = Array.from({ length: 17 }, (_, i) => studioEntry(i, 99 - i * 4));
    const want = expected(relay, studio);
    const { fetchers } = fakeLogs(relay, studio);
    let state = await loadAudit(fetchers, 3);
    const order: AuditFilter[] = ['studio', 'all', 'relay', 'all', 'studio', 'relay'];
    for (let i = 0; i < 60; i++) {
      const filter = order[i % order.length]!;
      state = (await loadOlderAudit(state, filter, fetchers, 3)).state;
      const shown = keys(state);
      expect(shown).toEqual(want.slice(0, shown.length));
      expect(keys(state, 'relay')).toEqual(want.filter((k) => k.startsWith('relay:')).slice(0, state.relay.rows.length));
      expect(keys(state, 'studio')).toEqual(want.filter((k) => k.startsWith('studio:')).slice(0, state.studio.rows.length));
    }
    expect(keys(state)).toEqual(want);
  });

  it("a Studio that can't be read at all: Relay's rows alone, and it is said", async () => {
    const relay = [3, 2, 1].map((id) => relayEntry(id, id));
    const { fetchers, calls } = fakeLogs(relay, [studioEntry(1, 2)], { studioFailsAfter: 0 });
    const state = await loadAudit(fetchers, 2);
    expect(state.studioUnreadable).toBe(true);
    expect(keys(state)).toEqual(['relay:3', 'relay:2']);
    expect(mergeAudit(state, 'all').waiting).toEqual(['relay']);
    expect(mergeAudit(state, 'studio')).toEqual({ rows: [], waiting: [] });
    const out = await loadOlderAudit(state, 'all', fetchers, 2);
    expect(keys(out.state)).toEqual(['relay:3', 'relay:2', 'relay:1']);
    // The Studio isn't asked again until the list is loaded from the top.
    expect(calls.studio).toEqual([undefined]);
  });

  it('a Studio fetch that throws counts as unreadable', async () => {
    const state = await loadAudit({ relay: async () => [relayEntry(1, 1)], studio: async () => Promise.reject(new Error('boom')) }, 5);
    expect(state.studioUnreadable).toBe(true);
    expect(keys(state)).toEqual(['relay:1']);
  });

  it('a Studio that stops answering part way: what was read stays in place, Relay goes on', async () => {
    const relay = [6, 5, 4, 3, 2, 1].map((id) => relayEntry(id, id * 10));
    const studio = [studioEntry(1, 55), studioEntry(2, 45), studioEntry(3, 35), studioEntry(4, 25)];
    const { fetchers } = fakeLogs(relay, studio, { studioFailsAfter: 1 });
    let state = await loadAudit(fetchers, 2);
    expect(keys(state)).toEqual(['relay:6', 'studio:aud_000001', 'relay:5']);
    const shown = keys(state);
    for (let i = 0; i < 5; i++) state = (await loadOlderAudit(state, 'all', fetchers, 2)).state;
    expect(state.studioUnreadable).toBe(true);
    expect(keys(state).slice(0, shown.length)).toEqual(shown);
    expect(keys(state)).toEqual(['relay:6', 'studio:aud_000001', 'relay:5', 'studio:aud_000002', 'relay:4', 'relay:3', 'relay:2', 'relay:1']);
    expect(mergeAudit(state, 'all').waiting).toEqual([]);
  });

  it("Relay's own log failing: the first load rejects, a later page reports it and keeps the list", async () => {
    await expect(loadAudit(fakeLogs([], [], { relayFailsAfter: 0 }).fetchers, 2)).rejects.toThrow('relay is down');
    const relay = [4, 3, 2, 1].map((id) => relayEntry(id, id * 10));
    const { fetchers } = fakeLogs(relay, [], { relayFailsAfter: 1 });
    const state = await loadAudit(fetchers, 2);
    const out = await loadOlderAudit(state, 'all', fetchers, 2);
    expect(out.error).toBeInstanceOf(Error);
    expect(keys(out.state)).toEqual(['relay:4', 'relay:3']);
    expect(mergeAudit(out.state, 'all').waiting).toEqual(['relay']);
  });

  it('a log whose cursor never moves does not hold a press for ever', async () => {
    let asked = 0;
    const fetchers: AuditFetchers = {
      relay: async () => [],
      studio: async () => {
        asked++;
        return { items: [], next: 'aud_same' };
      },
    };
    const state = await loadAudit(fetchers, 2);
    await loadOlderAudit(state, 'all', fetchers, 2);
    expect(asked).toBeLessThan(10);
  });
});

describe("the Studio's entries", () => {
  it('reads a page, leaving out what is not an entry', () => {
    const page = parseStudioAuditPage({
      items: [
        { id: 'aud_1', at: iso(1), action: 'login', actor: 'admin', ip: '192.0.2.9', target: 'x', details: { reason: 'password' } },
        { id: 'aud_2', at: iso(0), action: 'login', actor: 7, ip: null, details: ['no'] },
        { id: 3, at: iso(0), action: 'login' },
        { id: 'aud_4', action: 'login' },
        null,
        'text',
      ],
      next: 'aud_2',
    });
    expect(page).toEqual({
      items: [
        { id: 'aud_1', at: iso(1), action: 'login', actor: 'admin', ip: '192.0.2.9', target: 'x', details: { reason: 'password' } },
        { id: 'aud_2', at: iso(0), action: 'login' },
      ],
      next: 'aud_2',
    });
    expect(parseStudioAuditPage({ items: [] })).toEqual({ items: [] });
  });

  it('anything that is not a page is null', () => {
    for (const body of [null, undefined, 'Not available', 42, [], { error: 'forbidden' }, { items: 'no' }]) expect(parseStudioAuditPage(body)).toBeNull();
  });

  it('says a known action in plain words, with who it was done to and why', () => {
    expect(studioAuditRow({ id: 'aud_1', at: iso(1), action: 'overlay.create', actor: 'admin', ip: '192.0.2.9', details: { name: 'Lower third' } })).toEqual({
      key: 'studio:aud_1',
      source: 'studio',
      ts: iso(1),
      who: 'admin',
      action: 'Created an overlay',
      plain: true,
      detail: 'on Lower third',
      ip: '192.0.2.9',
    });
    expect(studioAuditRow({ id: 'a', at: iso(1), action: 'login.failure', actor: 'unknown', target: 'sam', details: { reason: 'password' } })).toMatchObject({
      action: 'Failed sign-in',
      detail: 'on sam · wrong password',
    });
    expect(studioAuditRow({ id: 'a', at: iso(1), action: 'user.role', details: { username: 'sam', name: 'ignored', reason: 'asked' } })).toMatchObject({
      who: null,
      detail: 'on sam · asked',
      ip: null,
    });
  });

  it('leaves an internal id out, and shows an unknown action as its id', () => {
    const row = studioAuditRow({ id: 'a', at: iso(1), action: 'session.revoke', actor: 'admin', target: 'ses_01JABCDEFGHJKMNPQRSTVWXYZ0' });
    expect(row).toMatchObject({ action: 'Ended a session', detail: '' });
    expect(studioAuditRow({ id: 'a', at: iso(1), action: 'something.new', details: { name: 5 } })).toMatchObject({ action: 'something.new', plain: false, detail: '' });
    // A name of Object's own is not an action.
    expect(studioAuditRow({ id: 'a', at: iso(1), action: 'constructor', details: { reason: 'toString' } })).toMatchObject({ action: 'constructor', plain: false, detail: 'toString' });
  });

  it("a Relay entry keeps its action id and detail", () => {
    expect(relayAuditRow(relayEntry(7, 3, { action: 'destination.update', detail: 'Twitch', username: null, ip: null }))).toEqual({
      key: 'relay:7',
      source: 'relay',
      ts: iso(3),
      who: null,
      action: 'destination.update',
      plain: false,
      detail: 'Twitch',
      ip: null,
    });
  });
});

describe('fetchStudioAudit', () => {
  const answering = (status: number, body: string) => {
    const seen: { url: string; init: RequestInit | undefined }[] = [];
    const fetcher = (async (url: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(url), init });
      return new Response(body, { status, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    return { fetcher, seen };
  };

  it('asks the Studio through the proxy with the session, and reads the page', async () => {
    const page: StudioAuditPage = { items: [studioEntry(1, 1)], next: 'aud_000001' };
    const { fetcher, seen } = answering(200, JSON.stringify(page));
    expect(await fetchStudioAudit(50, undefined, fetcher)).toEqual(page);
    expect(seen[0]!.url).toBe('/studio/api/v1/system/audit?limit=50');
    expect(seen[0]!.init).toMatchObject({ method: 'GET', credentials: 'same-origin' });
    await fetchStudioAudit(50, 'aud_0 1&x', fetcher);
    expect(seen[1]!.url).toBe('/studio/api/v1/system/audit?limit=50&cursor=aud_0+1%26x');
  });

  it('is null when the Studio is off, refuses, answers a page of HTML, or cannot be reached', async () => {
    expect(await fetchStudioAudit(50, undefined, answering(503, '<h1>Not available</h1>').fetcher)).toBeNull();
    expect(await fetchStudioAudit(50, undefined, answering(403, '{"error":"forbidden"}').fetcher)).toBeNull();
    expect(await fetchStudioAudit(50, undefined, answering(200, '<!doctype html><title>Sign in</title>').fetcher)).toBeNull();
    expect(await fetchStudioAudit(50, undefined, answering(200, '{"menu":[]}').fetcher)).toBeNull();
    const failing = (async () => {
      throw new TypeError('network');
    }) as typeof fetch;
    expect(await fetchStudioAudit(50, undefined, failing)).toBeNull();
  });
});
