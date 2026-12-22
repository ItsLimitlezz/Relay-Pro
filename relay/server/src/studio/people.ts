// Relay Pro §2, one sign-in: Relay's users, all of them, told to Overlay (docs/relay-pro/SIGN-IN.md →
// Removed users and changed roles). Overlay makes an account for a Relay user the first time it
// sees them and brings it up to date at each visit, which says nothing of a user who never comes
// back: one removed in Relay would keep their Overlay account and its API tokens, one made an
// operator their old role on those tokens. So Relay sends Overlay the whole list of its users
// ({ id, name, role, owner } each), and Overlay makes its accounts follow it
// (overlay/src/auth/index.js reconcile): not on the list, turned off.
//
// The whole list each time, never "this one was removed": a message lost while Overlay or Relay
// was down would be lost for good, and a list is right whatever was missed. It is sent
// - each time the Studio becomes ready (a start, a restart: ready()),
// - whenever Relay's users change (changed(), from the Users routes),
// - and again every `intervalMs`, changed or not: a send that failed is made up for, and so is a
//   change made past the routes or to Overlay's copy.
// One at a time, in order, straight to Overlay's port over loopback (never through the proxy),
// signed with the identity secret over this request and this body (identity.ts headersForPeople).
// Nothing here throws or waits: a send that fails is logged and tried again, and never fails the
// request that changed a user. The list holds no secret; the header is never logged.

import crypto from 'node:crypto';
import http from 'node:http';
import type { Logger } from 'pino';
import type { User } from '../../../shared/types.js';
import { overlayRoleOf, ownerIdOf, PEOPLE_HEADER, PEOPLE_METHOD, PEOPLE_PATH, type StudioIdentity } from './identity.js';

/** How often the list is sent without anything having happened (ms). */
export const PEOPLE_INTERVAL_MS = 30_000;
const PEOPLE_TIMEOUT_MS = 5_000;

export type RelayUser = Pick<User, 'id' | 'username' | 'role' | 'createdAt'>;

/** One of Relay's users as Overlay is told: what the identity header says of them when they visit. */
export interface PeopleEntry {
  id: string;
  name: string;
  role: 'admin' | 'operator';
  owner: boolean;
}

/** Relay's users as Overlay is told them, in Relay's order. */
export function peopleOf(users: readonly RelayUser[]): PeopleEntry[] {
  const owner = ownerIdOf(users);
  return users.map((u) => ({ id: u.id, name: u.username, role: overlayRoleOf(u), owner: u.id === owner }));
}

/**
 * Whether an upstream path is Overlay's for Relay itself (`/api/v1/relay/…`), read as Overlay's
 * router reads it (dot segments resolved, segments percent-decoded). The proxy never forwards one:
 * not for a signed-in person, an Overlay token or a Relay API token. Overlay refuses them anyway
 * (no signature of Relay's, and a forwarded request).
 */
export function isRelayOnlyPath(upstreamPath: string): boolean {
  let segments: string[];
  try {
    segments = new URL(upstreamPath, 'http://relay.invalid').pathname.split('/').slice(1).map((s) => decodeURIComponent(s));
  } catch {
    return false;
  }
  return segments[0] === 'api' && segments[1] === 'v1' && segments[2] === 'relay';
}

export interface StudioPeople {
  /** Relay's users changed: tell Overlay. Never throws, never waits. */
  changed(): void;
  /** The Studio just became ready: tell it (it may have been down when they changed). */
  ready(): void;
  stop(): void;
  /** Tests: resolves once nothing is being sent. */
  settled(): Promise<void>;
}

export interface StudioPeopleOptions {
  users: () => readonly RelayUser[];
  identity: StudioIdentity;
  /** Overlay's port on loopback. */
  port: number;
  /** Whether the Studio answers now; while it doesn't nothing is sent (ready() comes when it does). */
  running: () => boolean;
  log: Pick<Logger, 'info' | 'warn' | 'debug'>;
  intervalMs?: number;
  timeoutMs?: number;
}

/** PUT the list to Overlay; resolves with its answer's status and what it said (a short text). */
function put(port: number, body: Buffer, headers: Record<string, string>, timeoutMs: number): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method: PEOPLE_METHOD, path: PEOPLE_PATH, agent: false, timeout: timeoutMs, headers: { 'content-type': 'application/json', 'content-length': body.length, ...headers } },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (d: string) => {
          if (text.length < 2048) text += d;
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error(`no answer in ${timeoutMs} ms`)));
    req.on('error', reject);
    req.end(body);
  });
}

/** What Overlay said when it refused: its problem's `detail`, never more than a line. */
function detailOf(text: string): string {
  try {
    const detail = (JSON.parse(text) as { detail?: unknown }).detail;
    return typeof detail === 'string' ? detail.slice(0, 300) : '';
  } catch {
    return '';
  }
}

export function createStudioPeople(opts: StudioPeopleOptions): StudioPeople {
  const { log } = opts;
  const timeoutMs = opts.timeoutMs ?? PEOPLE_TIMEOUT_MS;
  // Overlay takes lists in order: this start of Relay, and a number counting up in it.
  const run = crypto.randomBytes(12).toString('base64url');
  let seq = 0;
  let sending: Promise<void> | null = null;
  let again = false;
  let failing = false;
  let stopped = false;

  const sync = (): void => {
    if (stopped) return;
    if (sending) {
      again = true;
      return;
    }
    if (!opts.running()) return;
    let body: Buffer;
    let headers: Record<string, string>;
    try {
      // The list and its signature in one go: the header's time is when Relay's users were read.
      const list = peopleOf(opts.users());
      // Nobody yet (before Relay's setup): nothing to say, and Overlay takes no empty list.
      if (!list.length) return;
      body = Buffer.from(JSON.stringify({ users: list }));
      headers = opts.identity.headersForPeople?.(body, { run, seq: ++seq }) ?? {};
      if (!headers[PEOPLE_HEADER]) return; // no secret yet: the Studio has not been started
    } catch (err) {
      log.warn({ error: err instanceof Error ? err.message : String(err) }, "Studio: Relay's users could not be read for Overlay");
      return;
    }
    sending = put(opts.port, body, headers, timeoutMs)
      .then(({ status, text }) => {
        if (status !== 200) throw new Error(`Overlay answered ${status}${detailOf(text) ? `: ${detailOf(text)}` : ''}`);
        let changes: unknown;
        try {
          changes = JSON.parse(text);
        } catch {
          changes = undefined;
        }
        if (failing) log.info({ changes }, "Studio: Overlay has Relay's users again");
        else log.debug({ changes }, "Studio: Overlay has Relay's users");
        failing = false;
      })
      .catch((err: unknown) => {
        // Sent again at the next change, start of the Studio or interval. One warning a streak.
        const error = err instanceof Error ? err.message : String(err);
        if (failing) log.debug({ error }, "Studio: Overlay still doesn't have Relay's users");
        else log.warn({ error, retryInMs: opts.intervalMs ?? PEOPLE_INTERVAL_MS }, "Studio: Overlay could not be told Relay's users (a removed user's Studio tokens keep working until it is); trying again");
        failing = true;
      })
      .finally(() => {
        sending = null;
        if (again) {
          again = false;
          sync();
        }
      });
  };

  const safely = (): void => {
    try {
      sync();
    } catch (err) {
      log.warn({ error: err instanceof Error ? err.message : String(err) }, "Studio: telling Overlay Relay's users failed");
    }
  };

  const timer = setInterval(safely, opts.intervalMs ?? PEOPLE_INTERVAL_MS);
  timer.unref();

  return {
    changed: safely,
    ready: safely,
    stop() {
      stopped = true;
      clearInterval(timer);
    },
    async settled() {
      while (sending) await sending;
    },
  };
}
