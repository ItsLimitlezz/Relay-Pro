// Settings → Audit log: Relay's audit log (GET /api/audit) and the Studio's (overlays and shows,
// GET /studio/api/v1/system/audit through the signed-in session: the proxy adds the identity) as
// one list, newest first. Pure: the paging and the merge are here, the page only draws them.
//
// Both logs are paged, each newest first by its own cursor. A row of one log is shown only when
// nothing still unread of the other could belong above it: the merge stops at the end of what was
// read of a log that has more (mergeAudit), and "Load more" reads that log's next page
// (loadOlderAudit). So a page that arrives later never lands above a row already shown, and no
// row is passed over.

import type { AuditEntry } from '@shared/types';
import { IS_MAX } from '../../edition';

export type AuditSource = 'relay' | 'studio';
export type AuditFilter = 'all' | AuditSource;

export const AUDIT_FILTERS: readonly { id: AuditFilter; label: string }[] = [
  { id: 'all', label: 'Everything' },
  { id: 'relay', label: 'Streams and accounts' },
  { id: 'studio', label: 'Overlays and shows' },
];

/** What each log is called on the page (the filter's own words). */
export const AUDIT_SOURCE_LABEL: Readonly<Record<AuditSource, string>> = {
  relay: 'Streams and accounts',
  studio: 'Overlays and shows',
};

/** One line of the list, from either log. Every field is plain text. */
export interface AuditRow {
  /** Unique in the list: the log and the entry's id in it. */
  key: string;
  source: AuditSource;
  /** ISO time, as the log gave it. */
  ts: string;
  who: string | null;
  /** Relay: the action id. Studio: plain words when its action is known, else its id. */
  action: string;
  /** Whether `action` is plain words (else an id, drawn in the code font). */
  plain: boolean;
  detail: string;
  ip: string | null;
}

// ---------------------------------------------------------------------------
// The Studio's entries
// ---------------------------------------------------------------------------

/** An entry of the Studio's audit log (overlay: auth/audit.js). */
export interface StudioAuditEntry {
  id: string;
  at: string;
  action: string;
  actor?: string;
  ip?: string;
  target?: string;
  details?: Record<string, unknown>;
}

export interface StudioAuditPage {
  items: StudioAuditEntry[];
  /** The cursor of the next (older) page; none on the last one. */
  next?: string;
}

// The Studio's actions in plain words, as its own Settings → Audit log says them
// (overlay/src/ui/pages/settings.js: ACTIONS). An action that isn't here shows as its id.
const STUDIO_ACTIONS: Readonly<Record<string, string>> = {
  setup: 'Owner account created',
  'setup.failure': 'Wrong setup code',
  login: 'Signed in',
  'login.failure': 'Failed sign-in',
  'session.end': 'Signed out',
  'session.revoke': 'Ended a session',
  'password.change': 'Changed their password',
  'totp.enable': 'Turned on two-factor',
  'totp.disable': 'Turned off two-factor',
  'totp.recovery-used': 'Signed in with a recovery code',
  'user.create': 'Added a user',
  'user.role': 'Changed a role',
  'user.password': "Set a user's password",
  'user.totp-reset': "Turned off a user's two-factor",
  'user.delete': 'Removed a user',
  'token.create': 'Created an API token',
  'token.revoke': 'Revoked an API token',
  'media.add': 'Uploaded media',
  'media.remove': 'Deleted media',
  'overlay.create': 'Created an overlay',
  'overlay.rename': 'Renamed an overlay',
  'overlay.delete': 'Deleted an overlay',
  'overlay.upgrade': 'Upgraded an overlay',
  'overlay.revert': 'Reverted an overlay',
  'overlay.key-required': "Changed whether an overlay's URL needs its key",
  'overlay.key-rotate': 'Made a new key for an overlay',
  'template.install': 'Installed a template',
  'template.uninstall': 'Uninstalled a template',
  'template.update': 'Updated a template by itself',
  'template.follow': "Followed a template's repository",
  'template.unfollow': "Stopped following a template's repository",
  'template.hide': 'Hid a template from the new-overlay list',
  'template.unhide': 'Put a template back in the new-overlay list',
  'github.connect': 'Connected GitHub',
  'github.disconnect': 'Disconnected GitHub',
  'github.app': 'Set the GitHub app for signing in',
  'import.v0.show.create': 'Imported a show from v0',
  'import.v0.show.delete': 'Replaced a show with one from v0',
  'import.v0.overlay.create': 'Imported an overlay from v0',
  'import.v0.overlay.update': 'Updated an overlay from v0',
  'import.v0.media.add': "Imported v0's Line clip",
  'import.v0.cues.build': "Built a v0 show's cues",
  'import.v0.cue.add': 'Imported a v0 cue',
  'import.v0.plan.add': 'Imported a v0 planned date',
  'import.v0.connection.keep': 'Kept v0 credentials for a connection',
  'show.first-scene': 'Put a show on Auto, its first scene',
  'show.rec-relay': 'Started REC: the stream went live',
  'show.found-stream': 'A show found its stream: it went live near its go-live',
  'show.found-stream-undone': 'Undid a show finding its stream',
  'plan.apply': 'Used a planned date for a show',
  'cue.rearm-all': "Re-armed a show's cues",
  'cue.skip-passed': 'Skipped cues for acts already played',
  'cue.clear': "Cleared a show's cues",
  'show.repeat': 'Moved a repeating show to its next night',
};
const STUDIO_REASONS: Readonly<Record<string, string>> = { password: 'wrong password', code: 'wrong code' };
// A target is shown by name; an internal id ("ses_01J…") says nothing to a person.
const INTERNAL_ID = /^[a-z]{3}_[0-9A-Z]{26}$/;

const text = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const own = (map: Readonly<Record<string, string>>, key: string): string | undefined => (Object.hasOwn(map, key) ? map[key] : undefined);

/**
 * A page of the Studio's audit log from whatever the request answered, or null when it isn't one
 * (the Studio's "not available" page, a sign-in page, an error body). Entries without an id, a
 * time or an action are left out; fields of another type than expected are dropped.
 */
export function parseStudioAuditPage(body: unknown): StudioAuditPage | null {
  if (typeof body !== 'object' || body === null) return null;
  const { items, next } = body as { items?: unknown; next?: unknown };
  if (!Array.isArray(items)) return null;
  const out: StudioAuditEntry[] = [];
  for (const raw of items) {
    if (typeof raw !== 'object' || raw === null) continue;
    const r = raw as Record<string, unknown>;
    const id = text(r.id);
    const at = text(r.at);
    const action = text(r.action);
    if (!id || !at || !action) continue;
    const entry: StudioAuditEntry = { id, at, action };
    const actor = text(r.actor);
    if (actor) entry.actor = actor;
    const ip = text(r.ip);
    if (ip) entry.ip = ip;
    const target = text(r.target);
    if (target) entry.target = target;
    if (typeof r.details === 'object' && r.details !== null && !Array.isArray(r.details)) entry.details = r.details as Record<string, unknown>;
    out.push(entry);
  }
  const cursor = text(next);
  return cursor ? { items: out, next: cursor } : { items: out };
}

/** Whose doing the Studio's log says it was when the server did it by itself. Relay's own log names nobody then: "system". */
const ITS_OWN = 'relay-pro';

/** A Studio entry as a line of the list, in the words its own tab uses. */
export function studioAuditRow(e: StudioAuditEntry): AuditRow {
  const words = own(STUDIO_ACTIONS, e.action);
  const target = e.target !== undefined && !INTERNAL_ID.test(e.target) ? e.target : undefined;
  const what = text(e.details?.username) ?? text(e.details?.name) ?? target;
  const code = text(e.details?.reason);
  const reason = code ? (own(STUDIO_REASONS, code) ?? code) : undefined;
  return {
    key: `studio:${e.id}`,
    source: 'studio',
    ts: e.at,
    who: IS_MAX && e.actor === ITS_OWN ? null : (e.actor ?? null),
    action: words ?? e.action,
    plain: words !== undefined,
    detail: [what ? `on ${what}` : undefined, reason].filter((s) => s !== undefined).join(' · '),
    ip: e.ip ?? null,
  };
}

/** A Relay entry as a line of the list. */
export function relayAuditRow(e: AuditEntry): AuditRow {
  return { key: `relay:${e.id}`, source: 'relay', ts: e.ts, who: e.username, action: e.action, plain: false, detail: e.detail ?? '', ip: e.ip };
}

// ---------------------------------------------------------------------------
// What has been read of the two logs
// ---------------------------------------------------------------------------

export interface AuditLogState<Cursor> {
  /** What was read so far, in the log's own order (newest first). */
  rows: AuditRow[];
  /** Where the next (older) page starts. */
  cursor: Cursor | undefined;
  /** Nothing older is left to read (or, for the Studio, can be read: `studioUnreadable`). */
  done: boolean;
}

export interface AuditState {
  relay: AuditLogState<number>;
  studio: AuditLogState<string>;
  /** The Studio's log couldn't be read (off, down, refused): what was read of it stays, nothing more is asked. */
  studioUnreadable: boolean;
}

export const emptyAuditState = (): AuditState => ({
  relay: { rows: [], cursor: undefined, done: false },
  studio: { rows: [], cursor: undefined, done: false },
  studioUnreadable: false,
});

function appendRows(existing: readonly AuditRow[], page: readonly AuditRow[]): AuditRow[] {
  const seen = new Set(existing.map((r) => r.key));
  const out = existing.slice();
  for (const r of page) {
    if (seen.has(r.key)) continue;
    seen.add(r.key);
    out.push(r);
  }
  return out;
}

/** A page of Relay's log (asked with `limit`) added: a short page is the last one. */
export function withRelayPage(state: AuditState, page: readonly AuditEntry[], limit: number): AuditState {
  let cursor = state.relay.cursor;
  for (const e of page) if (cursor === undefined || e.id < cursor) cursor = e.id;
  return { ...state, relay: { rows: appendRows(state.relay.rows, page.map(relayAuditRow)), cursor, done: page.length < limit } };
}

/** A page of the Studio's log added; null (it couldn't be read) ends it for this view of the list. */
export function withStudioPage(state: AuditState, page: StudioAuditPage | null): AuditState {
  if (page === null) return { ...state, studio: { ...state.studio, done: true }, studioUnreadable: true };
  return {
    ...state,
    studio: { rows: appendRows(state.studio.rows, page.items.map(studioAuditRow)), cursor: page.next, done: page.next === undefined },
  };
}

// ---------------------------------------------------------------------------
// The merge
// ---------------------------------------------------------------------------

export interface AuditView {
  /** The rows to show, newest first. */
  rows: AuditRow[];
  /** The logs whose next page "Load more" reads; empty when everything is shown. */
  waiting: AuditSource[];
}

/**
 * The times a log's rows are merged by: its own times, held to its own order. A log is newest
 * first by id; should a clock have been set back (or a time not parse), a row takes the time of
 * the row before it rather than move.
 */
function mergeTimes(rows: readonly AuditRow[]): number[] {
  let last = Infinity;
  return rows.map((r) => {
    const t = Date.parse(r.ts);
    if (!Number.isNaN(t) && t < last) last = t;
    return last;
  });
}

/**
 * What to show of what was read, for a filter. "Everything" is the two logs merged by time (at
 * the same time, Relay's first), each in its own order, up to the end of what was read of a log
 * that has more: past that point an unread row of that log could belong above the other's.
 */
export function mergeAudit(state: AuditState, filter: AuditFilter): AuditView {
  if (filter !== 'all') {
    const log = state[filter];
    return { rows: log.rows, waiting: log.done ? [] : [filter] };
  }
  const { relay, studio } = state;
  const rt = mergeTimes(relay.rows);
  const st = mergeTimes(studio.rows);
  const rows: AuditRow[] = [];
  let i = 0;
  let j = 0;
  for (;;) {
    const relayOut = i >= relay.rows.length;
    const studioOut = j >= studio.rows.length;
    if ((relayOut && !relay.done) || (studioOut && !studio.done) || (relayOut && studioOut)) break;
    if (studioOut || (!relayOut && rt[i]! >= st[j]!)) rows.push(relay.rows[i++]!);
    else rows.push(studio.rows[j++]!);
  }
  const waiting: AuditSource[] = [];
  if (i >= relay.rows.length && !relay.done) waiting.push('relay');
  if (j >= studio.rows.length && !studio.done) waiting.push('studio');
  return { rows, waiting };
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

export interface AuditFetchers {
  /** A page of Relay's log (api.audit); rejects when it can't be read. */
  relay: (limit: number, before?: number) => Promise<AuditEntry[]>;
  /** A page of the Studio's log; null when it can't be read (never rejects). */
  studio: (limit: number, cursor?: string) => Promise<StudioAuditPage | null>;
}

export interface AuditLoad {
  state: AuditState;
  /** Set when Relay's log couldn't be read: `state` holds what was read before that. */
  error?: unknown;
}

/** One "Load more" reads pages until this many more rows show (or nothing is left), in at most AUDIT_MAX_ROUNDS reads per log. */
export const AUDIT_MIN_STEP = 25;
export const AUDIT_MAX_ROUNDS = 4;

/**
 * Reads the next page of each log the view waits for, until at least AUDIT_MIN_STEP more rows show
 * or nothing is left. A Studio page that can't be read ends the Studio's part (studioUnreadable)
 * and Relay's rows go on; a Relay page that can't be read stops here with `error`.
 */
export async function loadOlderAudit(state: AuditState, filter: AuditFilter, fetchers: AuditFetchers, limit: number): Promise<AuditLoad> {
  const target = mergeAudit(state, filter).rows.length + AUDIT_MIN_STEP;
  let cur = state;
  for (let round = 0; round < AUDIT_MAX_ROUNDS; round++) {
    const view = mergeAudit(cur, filter);
    if (view.waiting.length === 0 || view.rows.length >= target) break;
    const at = cur;
    const [relayPage, studioPage] = await Promise.allSettled([
      view.waiting.includes('relay') ? fetchers.relay(limit, at.relay.cursor) : Promise.resolve(undefined),
      view.waiting.includes('studio') ? fetchers.studio(limit, at.studio.cursor).catch(() => null) : Promise.resolve(undefined),
    ]);
    if (studioPage.status === 'fulfilled' && studioPage.value !== undefined) cur = withStudioPage(cur, studioPage.value);
    if (relayPage.status === 'rejected') return { state: cur, error: relayPage.reason };
    if (relayPage.value !== undefined) cur = withRelayPage(cur, relayPage.value, limit);
  }
  return { state: cur };
}

/** The first page of both logs. Rejects when Relay's can't be read; the Studio's failing is `studioUnreadable`. */
export async function loadAudit(fetchers: AuditFetchers, limit: number): Promise<AuditState> {
  const [relayPage, studioPage] = await Promise.all([fetchers.relay(limit), fetchers.studio(limit).catch(() => null)]);
  return withStudioPage(withRelayPage(emptyAuditState(), relayPage, limit), studioPage);
}

/** Where the Studio's audit log is read: Relay's own origin, through the Studio proxy. */
export const STUDIO_AUDIT_PATH = '/studio/api/v1/system/audit';
const STUDIO_AUDIT_TIMEOUT_MS = 15_000;

/**
 * A page of the Studio's audit log with the signed-in session (same origin: the proxy adds the
 * identity, and the Studio decides whether this person may read it). Null for anything else than
 * a page: the Studio off or down, a refusal, an answer that isn't the log.
 */
export async function fetchStudioAudit(limit: number, cursor?: string, fetcher: typeof fetch = fetch): Promise<StudioAuditPage | null> {
  const query = new URLSearchParams({ limit: String(limit) });
  if (cursor !== undefined) query.set('cursor', cursor);
  try {
    const res = await fetcher(`${STUDIO_AUDIT_PATH}?${query.toString()}`, {
      method: 'GET',
      headers: { accept: 'application/json' },
      credentials: 'same-origin',
      signal: AbortSignal.timeout(STUDIO_AUDIT_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    return parseStudioAuditPage(await res.json());
  } catch {
    return null;
  }
}
