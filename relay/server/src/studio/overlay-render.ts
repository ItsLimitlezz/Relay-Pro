// Relay Max: what the video engine draws the overlays from (docs/relay-pro/OBS.md → The engine's
// own Overlay source). A source of the engine's kind `ctd_overlay_source` holds an overlay's id and
// nothing else; the engine asks Relay where that overlay's page is now:
//
//   GET /api/v1/video/overlays      (api/v1-video-overlays.ts) every overlay with its addresses;
//   event video.overlays.changed    (/api/v1/events) one of them is not what it was: ask again.
//
// This file reads the overlays from the overlay half for that answer, and watches them for the event.
//
// THE ADDRESSES HOLD THE OVERLAYS' KEYS. They go from the overlay half to the engine's own token on
// the internal link, and nowhere else: never logged, never in an error, never in the event. They are
// written here from the constant loopback host and the overlay half's own port, never from a host
// the overlay half named.
//
// How a change is noticed. An overlay carries a revision that goes up with every change of it (its
// key, its name, its settings, its template), so one short request for the list says which ones to
// read again, and only those are. The list is read when the overlay half tells Relay's hub of a
// change (within a second of it), and every few seconds besides, for the overlays it shares with no
// app. All of it only while an engine is listening for the event (`hold`): with nobody to tell,
// nothing is read.

import crypto from 'node:crypto';
import type { Logger } from 'pino';
import type { VideoOverlayRender } from '../../../shared/video-overlays.js';
import type { AppServices } from '../services.js';
import { studioOf, type Studio } from './index.js';
import { listStudioItems, loopbackUrl, readOverlayCanvases, studioCallerForRelay, StudioUnavailable, type OverlayCanvas, type StudioItem } from './video-overlays.js';

/** The most overlays in one answer, by name; what is past it is not in it. */
export const RENDER_OVERLAYS_MAX = 500;
/** With nothing having been heard, the overlays are looked at this often. */
export const RENDER_LOOK_MS = 3000;
/** Whether the overlay half restarted is looked at this often (nothing is asked for it). */
const TICK_MS = 500;
/** After the hub heard of a change: once the overlay half has said everything it has to say. */
const RENDER_SOON_MS = 250;
/** How many overlays' addresses are asked for at once. */
const AT_ONCE = 4;

export interface OverlayRender {
  /** Every overlay as the engine gets it. Holds keys. Throws StudioUnavailable while the overlay half can't be asked. */
  read(): Promise<VideoOverlayRender[]>;
  /** Watches the overlays, and tells the engine of a change, until the returned function is called. */
  hold(): () => void;
  /** Relay changed an overlay itself: look now rather than at the next turn. */
  soon(): void;
  stop(): void;
}

export interface OverlayRenderOptions {
  lookMs?: number;
}

export function createOverlayRender(services: Pick<AppServices, 'bus'>, studio: Studio, log: Pick<Logger, 'debug'>, opts: OverlayRenderOptions = {}): OverlayRender {
  const lookMs = opts.lookMs ?? RENDER_LOOK_MS;
  const caller = studioCallerForRelay(studio, 'relay-video-engine');
  /** Each overlay's canvases as last read, for the revision they were read at. */
  const kept = new Map<string, { at: string; canvases: OverlayCanvas[] }>();
  /** Which run of the overlay half `kept` is from: another one may have another key for the same revision (a restored backup). */
  let run = '';
  /** What the engine knows: a hash of the last answer or of the last change it was told of; 'down': that there was none. Null: nothing yet. */
  let told: string | null = null;
  /** The run of the overlay half at the last look that worked. */
  let seen: string | null = null;
  let reading: Promise<VideoOverlayRender[]> | null = null;
  let holders = 0;
  let timer: NodeJS.Timeout | null = null;
  let nudge: NodeJS.Timeout | null = null;
  let lastLook = -Infinity;
  let looking = false;
  let again = false;
  let stopped = false;

  const running = (): boolean => studio.config.enabled && studio.status().state === 'running';
  const runNow = (): string => {
    const s = studio.status();
    return `${s.pid ?? ''}:${s.restarts}`;
  };
  const revision = (o: StudioItem): string => `${o.rev}\n${o.name}\n${o.template}\n${o.problem ?? ''}`;

  async function readNow(): Promise<VideoOverlayRender[]> {
    const from = runNow();
    if (from !== run) kept.clear();
    run = from;
    const items = await listStudioItems(studio, caller, RENDER_OVERLAYS_MAX);
    const ids = new Set(items.map((o) => o.id));
    for (const id of kept.keys()) if (!ids.has(id)) kept.delete(id);
    const ask = items.filter((o) => kept.get(o.id)?.at !== revision(o));
    let next = 0;
    let failed: unknown = null;
    const worker = async (): Promise<void> => {
      for (let i = next++; i < ask.length && failed === null; i = next++) {
        const o = ask[i]!;
        try {
          const canvases = await readOverlayCanvases(studio, caller, o.id);
          // Null: deleted since the list was read.
          if (canvases) kept.set(o.id, { at: revision(o), canvases });
          else kept.delete(o.id);
        } catch (err) {
          failed = err;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, ask.length) }, worker));
    // What was read is kept, so the next time goes on from there.
    if (failed !== null) throw failed;
    if (!running() || runNow() !== from) throw new StudioUnavailable('Overlays are restarting. Try again in a moment.');
    return items.flatMap((o) => {
      const have = kept.get(o.id);
      if (!have) return [];
      return [{ id: o.id, name: o.name, problem: o.problem, canvases: have.canvases.map((c) => ({ id: c.id, width: c.width, height: c.height, url: loopbackUrl(studio.config.port, c.target) })) }];
    });
  }
  /** One reading at a time; who asks meanwhile gets that one. */
  const readOnce = (): Promise<VideoOverlayRender[]> => {
    reading ??= readNow().finally(() => {
      reading = null;
    });
    return reading;
  };
  const hashOf = (list: readonly VideoOverlayRender[]): string => crypto.createHash('sha256').update(JSON.stringify(list)).digest('base64');

  async function look(): Promise<void> {
    if (stopped || holders === 0) return;
    if (looking) {
      again = true;
      return;
    }
    if (!running()) {
      told = 'down';
      return;
    }
    looking = true;
    lastLook = Date.now();
    try {
      const now = hashOf(await readOnce());
      const changed = told !== null && told !== now;
      // It restarted: every page of it was cut off, whatever its address is now.
      const back = seen !== null && seen !== run;
      told = now;
      seen = run;
      // The first look with nobody having asked yet is where the watching begins, not a change.
      if (changed || back) services.bus.emit('video-overlays-changed');
    } catch (err) {
      // Looked at again at the next turn. The reason is one of Relay's own sentences.
      log.debug({ reason: err instanceof Error ? err.name : 'error' }, "the overlays' addresses could not be read now");
    } finally {
      looking = false;
      if (again) {
        again = false;
        void look();
      }
    }
  }

  const tick = (): void => {
    if (!running()) {
      told = 'down';
      return;
    }
    const since = Date.now() - lastLook;
    const due = told === 'down' || runNow() !== seen || since >= lookMs;
    if (due && !looking && since >= Math.min(lookMs, TICK_MS)) void look();
  };

  const soon = (): void => {
    if (stopped || holders === 0 || nudge) return;
    nudge = setTimeout(() => {
      nudge = null;
      void look();
    }, RENDER_SOON_MS);
    nudge.unref();
  };
  const off = services.bus.on('apps-changed', soon);

  const rest = (): void => {
    if (timer) clearInterval(timer);
    if (nudge) clearTimeout(nudge);
    timer = null;
    nudge = null;
  };

  return {
    async read() {
      try {
        if (!running()) throw new StudioUnavailable(studio.config.enabled ? "Overlays aren't running right now. Try again in a moment." : 'Overlays are switched off on this server.');
        const list = await readOnce();
        told = hashOf(list);
        return list;
      } catch (err) {
        told = 'down'; // it is told when they can be read again
        throw err;
      }
    },
    hold() {
      holders++;
      if (!timer && !stopped) {
        timer = setInterval(tick, Math.min(TICK_MS, lookMs));
        timer.unref();
        // What changed while nobody listened is said now.
        void look();
      }
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        holders--;
        if (holders === 0) rest();
      };
    },
    soon,
    stop() {
      stopped = true;
      rest();
      off();
    },
  };
}

const bound = new WeakMap<object, OverlayRender>();

/** The one of these services, made when it is first asked for; null without an overlay half. */
export function overlayRenderOf(services: AppServices): OverlayRender | null {
  const have = bound.get(services);
  if (have) return have;
  const studio = studioOf(services);
  if (!studio) return null;
  const made = createOverlayRender(services, studio, services.log.child({ mod: 'obs' }));
  bound.set(services, made);
  return made;
}
