// The Studio's shows, for the dashboard (Relay Pro §9, one interface): what is on screen, or comes
// up next, next to the stream it is on. Read with the signed-in session through the Studio proxy,
// as the audit log is (pages/settings/audit-merge.ts); the Studio decides what this person may see.

export const STUDIO_SHOWS_PATH = '/studio/api/v1/shows';
export const SHOWS_POLL_MS = 10_000;
const TIMEOUT_MS = 8000;
const MAX_PAGES = 20;
const DAY_MS = 86_400_000;

export interface ShowSummary {
  id: string;
  name: string;
  /** The night it is for, YYYY-MM-DD. */
  date: string | null;
  goLiveAt: string | null;
  timezone: string | null;
  overlays: number;
  /** What feeds it is live now, as the Live page says it. */
  onAir: boolean;
  /** This server's profiles that feed it (not another server's: their ids can be the same); empty when none is known to. */
  profiles: string[];
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/** The shows of an answer; anything that isn't one is left out. */
export function parseShows(body: unknown): ShowSummary[] {
  const items = (body as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return [];
  return items.flatMap((raw: unknown) => {
    const s = (raw ?? {}) as Record<string, unknown>;
    const id = str(s.id);
    if (!id) return [];
    const stream = (s.stream ?? {}) as { onAir?: unknown; profiles?: unknown };
    const profiles = Array.isArray(stream.profiles) ? stream.profiles.flatMap((p: { profile?: unknown; builtIn?: unknown } | null) => (p?.builtIn === true && str(p.profile)) || []) : [];
    const date = str(s.date);
    return [
      {
        id,
        name: str(s.name) ?? 'Show',
        date: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
        goLiveAt: str(s.goLiveAt),
        timezone: str(s.timezone),
        overlays: Array.isArray(s.members) ? s.members.length : 0,
        onAir: stream.onAir === true,
        profiles,
      },
    ];
  });
}

/**
 * The shows worth a place on this profile's dashboard: last night's, tonight's and the ones to
 * come, nearest first. A show no profile is named for belongs to every profile.
 */
export function showsFor(shows: readonly ShowSummary[], profileId: string, now: number, max = 3): ShowSummary[] {
  const distance = (s: ShowSummary) => (s.date ? Date.parse(`${s.date}T12:00:00`) - now : Number.POSITIVE_INFINITY);
  return shows
    .filter((s) => (!s.profiles.length || s.profiles.includes(profileId)) && distance(s) > -1.5 * DAY_MS)
    .sort((a, b) => Number(b.onAir) - Number(a.onAir) || distance(a) - distance(b) || a.name.localeCompare(b.name))
    .slice(0, max);
}

/** "Fri, Dec 25 · 9:00 PM · 3 overlays", the time in the show's own zone. */
export function showLine(s: ShowSummary): string {
  const parts: string[] = [];
  if (s.date) parts.push(new Date(`${s.date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }));
  const at = s.goLiveAt ? new Date(s.goLiveAt) : null;
  if (at && Number.isFinite(at.getTime())) {
    try {
      parts.push(at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', ...(s.timezone ? { timeZone: s.timezone } : {}) }));
    } catch {
      /* a zone this browser doesn't know: the date alone */
    }
  }
  parts.push(`${s.overlays} overlay${s.overlays === 1 ? '' : 's'}`);
  return parts.join(' · ');
}

/** Every page of the list (tonight's can be on any of them); null when the Studio can't say (off, down, a refusal). */
export async function fetchShows(fetcher: typeof fetch = fetch): Promise<ShowSummary[] | null> {
  const shows: ShowSummary[] = [];
  let cursor: string | null = null;
  try {
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const url: string = `${STUDIO_SHOWS_PATH}?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const res = await fetcher(url, { headers: { accept: 'application/json' }, credentials: 'same-origin', signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) return null;
      const body = (await res.json()) as { next?: unknown } | null;
      shows.push(...parseShows(body));
      cursor = str(body?.next);
      if (!cursor) break;
    }
    return shows;
  } catch {
    return null;
  }
}
