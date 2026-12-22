// Relay Max: one connection to the engine's obs-websocket kept open for reads that repeat (the
// Studio's overlay list, asked every few seconds while somebody has the page open).
//
// withObsWs (obs-ws.ts) opens a connection for each piece of work and closes it. That is right for
// a click; for a list on screen it would be a connection every few seconds, and the engine writes
// two lines in its log for each one ("client has connected", "has disconnected"): Settings › Health
// and logs would be little else. So these reads share one connection, opened by the first of them
// under the same rules as any (obs-ws.ts), and closed when nothing has been read for a while.
//
// For reading only. A change goes through withObsWs, a connection of its own.

import { VIDEO_CAP } from '../../../shared/words.js';
import type { Obs } from './obs.js';
import { OBS_WS_TIMEOUT_MS, ObsWsUnavailable, withObsWs, type ObsAsk } from './obs-ws.js';

/** Nothing read for this long: the connection is closed. */
export const KEPT_IDLE_MS = 20_000;
/** No connection is kept longer than this; the next read opens another. */
const KEPT_MAX_MS = 60 * 60_000;

type Engine = Pick<Obs, 'status' | 'config' | 'wsPassword'>;

interface Link {
  opened: Promise<ObsAsk>;
  /** Closes the connection (when it is open, or as soon as it is). */
  end: () => void;
  idle: NodeJS.Timeout | null;
}

const links = new WeakMap<object, Link>();

function openLink(obs: Engine): Link {
  let end!: () => void;
  const ended = new Promise<void>((resolve) => (end = resolve));
  const opened = new Promise<ObsAsk>((resolve, reject) => {
    withObsWs(
      obs,
      (ask) => {
        resolve(ask);
        return ended;
      },
      { timeoutMs: KEPT_MAX_MS },
    )
      .catch(reject)
      .finally(() => {
        if (links.get(obs) === link) links.delete(obs);
      });
  });
  opened.catch(() => {}); // said to whoever is reading
  const link: Link = { opened, end, idle: null };
  return link;
}

/** Closes the kept connection, if there is one (Relay is stopping). */
export function closeKeptObsWs(obs: object): void {
  const link = links.get(obs);
  if (!link) return;
  links.delete(obs);
  if (link.idle) clearTimeout(link.idle);
  link.end();
}

function inTime<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ObsWsUnavailable(`${VIDEO_CAP} did not answer in time.`)), ms);
    timer.unref();
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** As withObsWs, for reading, over the kept connection. Throws the same errors. */
export async function readObsWs<T>(obs: Engine, work: (ask: ObsAsk) => Promise<T>, opts: { timeoutMs?: number; idleMs?: number } = {}): Promise<T> {
  const timeoutMs = opts.timeoutMs ?? OBS_WS_TIMEOUT_MS;
  const status = obs.status();
  // Not running: the old connection is no use, and opening one says why in the right words.
  if (!status.enabled || status.state !== 'running') closeKeptObsWs(obs);
  for (;;) {
    const had = links.get(obs);
    const link = had ?? openLink(obs);
    links.set(obs, link);
    if (link.idle) clearTimeout(link.idle);
    link.idle = null;
    try {
      return await inTime(
        link.opened.then((ask) => work(ask)),
        timeoutMs,
      );
    } catch (err) {
      if (!(err instanceof ObsWsUnavailable)) throw err;
      if (links.get(obs) === link) closeKeptObsWs(obs);
      // The engine went away and came back since the last read: once more, on a new connection.
      if (!had) throw err;
    } finally {
      if (links.get(obs) === link) {
        if (link.idle) clearTimeout(link.idle);
        link.idle = setTimeout(() => {
          if (links.get(obs) === link) closeKeptObsWs(obs);
        }, opts.idleMs ?? KEPT_IDLE_MS);
        link.idle.unref();
      }
    }
  }
}
