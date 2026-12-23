// The show a stream was for, in its report (docs/REPORTS.md → The show). Shows are the overlay
// half's: Relay asks it for them over loopback, signed as a read-only token of its own (nobody has
// to be signed in while a stream runs), and picks the one this stream belongs to. An id and a name
// are kept, nothing else of the answer.
//
// Whether a show is "on air" says only that a profile feeding it is live, which is as true of next
// month's show as of tonight's. So it is picked by its night, as Overlay picks the show a stream
// starts (overlay/src/shows/find-stream.js).

import http from 'node:http';
import { STUDIO_PREFIX } from '../studio/config.js';
import { IDENTITY_HEADER } from '../studio/identity.js';
import type { Studio } from '../studio/index.js';

export interface ReportShowRef {
  id: string;
  name: string;
}

/** The show a profile's stream that started at `startedAt` (ms) was for; null when there is none, or nobody can say. */
export type ShowProvider = (profileId: string, startedAt: number, signal: AbortSignal) => Promise<ReportShowRef | null>;

/** A go-live this close to the stream's start is tonight's whatever the date says (Overlay's WINDOW_MS). */
export const SHOW_WINDOW_MS = 90 * 60_000;
/** How far apart a stream's start and the moment a show found it can be. */
const FOUND_MS = 5 * 60_000;
const TIMEOUT_MS = 5000;
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_PAGES = 20;
const NAME_MAX = 200;

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const objects = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObject) : []);
const timeOf = (v: unknown): number | null => {
  const t = typeof v === 'string' ? Date.parse(v) : Number.NaN;
  return Number.isFinite(t) ? t : null;
};

/** The night an instant belongs to (YYYY-MM-DD) in a zone, where a night begins at `boundary` (HH:MM). */
export function nightOf(at: number, timeZone: string, boundary: string): string | null {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at);
    const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
    const date = `${get('year')}-${get('month')}-${get('day')}`;
    if (`${get('hour')}:${get('minute')}` >= boundary) return date;
    return new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  } catch {
    return null; // a zone this machine doesn't know
  }
}

/**
 * The show among `shows` (Overlay's GET /api/v1/shows items) that this profile's stream was for:
 * one that found this very stream, else tonight's show this profile feeds, the nearest go-live
 * first and, of two as near, the one that is running. Still two: neither, rather than a guess.
 */
export function pickShow(shows: readonly unknown[], profileId: string, startedAt: number): ReportShowRef | null {
  const tonight: { ref: ReportShowRef; found: boolean; distance: number; live: boolean }[] = [];
  for (const s of objects(shows)) {
    if (typeof s.id !== 'string' || !s.id) continue;
    // Only this server's own profiles: another server's can have the same id.
    const feeds = objects(isObject(s.stream) ? s.stream.profiles : null).filter((p) => p.builtIn === true && p.profile === profileId);
    if (feeds.length === 0) continue;
    const foundStream = isObject(s.foundStream) ? s.foundStream : {};
    const foundAt = timeOf(foundStream.at);
    const found = foundAt !== null && Math.abs(foundAt - startedAt) <= FOUND_MS && feeds.some((p) => `${String(p.connection)}/${profileId}` === foundStream.profile);
    const goLiveAt = timeOf(s.goLiveAt);
    const distance = goLiveAt === null ? Number.POSITIVE_INFINITY : Math.abs(goLiveAt - startedAt);
    const boundary = typeof s.dayBoundary === 'string' && /^\d{2}:\d{2}$/.test(s.dayBoundary) ? s.dayBoundary : '12:00';
    const itsNight = typeof s.date === 'string' && typeof s.timezone === 'string' && nightOf(startedAt, s.timezone, boundary) === s.date;
    if (!found && !itsNight && distance > SHOW_WINDOW_MS) continue;
    const name = (typeof s.name === 'string' ? s.name.trim() : '').slice(0, NAME_MAX) || 'Show';
    tonight.push({ ref: { id: s.id, name }, found, distance, live: s.live === true });
  }
  const order = (a: (typeof tonight)[number], b: (typeof tonight)[number]): number =>
    Number(b.found) - Number(a.found) || (a.distance === b.distance ? 0 : a.distance - b.distance) || Number(b.live) - Number(a.live);
  tonight.sort(order);
  const [first, second] = tonight;
  if (!first || (second && order(first, second) === 0)) return null;
  return first.ref;
}

function getJson(port: number, path: string, identity: Record<string, string>, signal: AbortSignal): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path,
        agent: false,
        timeout: TIMEOUT_MS,
        signal,
        // As the proxy sends a request on: Overlay takes an identity only with a forwarded address.
        headers: { accept: 'application/json', ...identity, 'x-forwarded-for': '127.0.0.1', 'x-forwarded-proto': 'http', 'x-forwarded-prefix': STUDIO_PREFIX },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > MAX_BYTES) req.destroy(new Error('the answer is too long'));
          else chunks.push(c);
        });
        res.on('error', reject);
        res.on('end', () => {
          if (res.statusCode !== 200) return reject(new Error(`the overlays answered ${res.statusCode ?? 0}`));
          try {
            const json: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            resolve(isObject(json) ? json : {});
          } catch {
            reject(new Error('the answer is not JSON'));
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('no answer in time')));
    req.on('error', reject);
    req.end();
  });
}

/** Asks this server's own overlay half; null while it is off or not running. Rejects when it can't be read. */
export function createShowProvider(studio: () => Studio | null): ShowProvider {
  return async (profileId, startedAt, signal) => {
    const s = studio();
    if (!s?.config.enabled || s.status().state !== 'running') return null;
    const shows: unknown[] = [];
    let cursor = '';
    for (let page = 0; page < MAX_PAGES; page++) {
      const path = `/api/v1/shows?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const identity = s.identity.headersForToken?.({ id: 'relay-reports', name: 'Stream reports', level: 'read' }, 'GET', path) ?? {};
      if (!identity[IDENTITY_HEADER]) return null;
      const body = await getJson(s.config.port, path, identity, signal);
      shows.push(...objects(body.items));
      if (typeof body.next !== 'string' || !body.next) break;
      cursor = body.next;
    }
    return pickShow(shows, profileId, startedAt);
  };
}
