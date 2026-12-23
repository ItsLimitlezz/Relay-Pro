// Relay Max: the one connection to the video engine behind the Studio's page (studio/desk.ts).
// It is opened when the page first asks for something, stays open while someone looks at the page,
// and is closed DESK_LINK_IDLE_MS after the last time anything was asked: with nobody looking,
// Relay holds nothing open and the engine sends nothing.
//
// Over it come the engine's own words that something changed (whoever changed it: this page, the
// Switcher, a phone), which make what was read here out of date, and how loud every source is.
// It is the same loopback connection with the same rules as every other one (studio/obs-ws.ts).

import { DESK_FLOOR_DB, DESK_LEVELS_MS } from '../../../shared/desk.js';
import { VIDEO_CAP } from '../../../shared/words.js';
import type { Obs } from './obs.js';
import { OBS_WS_TIMEOUT_MS, ObsWsUnavailable, withObsWs, type ObsAsk } from './obs-ws.js';

export const DESK_LINK_IDLE_MS = 20_000;

/** obs-websocket's EventSubscription bits: config, scenes, inputs, transitions, scene items, UI (the two-screen mode), meters, active state. */
const EVENTS = (1 << 1) | (1 << 2) | (1 << 3) | (1 << 4) | (1 << 7) | (1 << 10) | (1 << 16) | (1 << 17);
const METERS = 'InputVolumeMeters';
/** A meter shows the loudest moment since the page last asked, and a little more so none is missed. */
const METER_WINDOW_MS = DESK_LEVELS_MS + 100;

interface Session {
  ask: ObsAsk;
  end: () => void;
}

export interface DeskLinkOptions {
  idleMs?: number;
  timeoutMs?: number;
}

export class DeskLink {
  /** Goes up whenever something in the engine may have changed, and when the connection was lost. */
  version = 0;
  private session: Session | null = null;
  private dialing: Promise<Session> | null = null;
  private idle: NodeJS.Timeout | null = null;
  private stopped = false;
  private meters = new Map<string, { at: number; peak: number }[]>();

  constructor(
    private readonly obs: Pick<Obs, 'status' | 'config' | 'wsPassword'>,
    private readonly opts: DeskLinkOptions = {},
  ) {}

  /** Runs `work` on the open connection (opened if it isn't). Throws ObsWsUnavailable and ObsWsRefused, as withObsWs does. */
  async run<T>(work: (ask: ObsAsk) => Promise<T>): Promise<T> {
    // The process is gone or on its way: the words for that are said by the dial below.
    if (this.obs.status().state !== 'running') this.end();
    const session = this.session ?? (await this.dial());
    this.touch();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        session.end(); // an engine that hangs: the next one asking starts anew
        reject(new ObsWsUnavailable(`${VIDEO_CAP} did not answer in time.`));
      }, this.opts.timeoutMs ?? OBS_WS_TIMEOUT_MS);
      timer.unref();
    });
    const done = work(session.ask);
    done.catch(() => undefined); // it may still fail after `late` has
    try {
      return await Promise.race([done, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** The loudest each input was in the last moments, in dB, by the input's id. Silent ones are left out. */
  levels(now: number = Date.now()): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [id, samples] of this.meters) {
      const peak = Math.max(0, ...samples.filter((s) => now - s.at <= METER_WINDOW_MS).map((s) => s.peak));
      const db = peak > 0 ? 20 * Math.log10(peak) : -Infinity;
      if (db > DESK_FLOOR_DB) out[id] = Math.round(Math.min(0, db) * 10) / 10;
    }
    return out;
  }

  /** Whether the connection is open now. */
  get up(): boolean {
    return this.session !== null;
  }

  stop(): void {
    this.stopped = true;
    this.end();
  }

  private end(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    this.session?.end();
    this.session = null;
  }

  private touch(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => this.end(), this.opts.idleMs ?? DESK_LINK_IDLE_MS);
    this.idle.unref();
  }

  private dial(): Promise<Session> {
    if (this.stopped) return Promise.reject(new ObsWsUnavailable(`${VIDEO_CAP} can't be reached right now.`));
    this.dialing ??= new Promise<Session>((resolve, reject) => {
      let mine: Session | null = null;
      withObsWs(
        this.obs,
        async (ask, closed) => {
          let end = (): void => {};
          const ended = new Promise<void>((r) => (end = r));
          mine = { ask, end };
          this.session = mine;
          this.version++;
          resolve(mine);
          await Promise.race([closed, ended]);
        },
        { hold: true, events: { subscriptions: EVENTS, on: (type, data) => this.heard(type, data) }, ...(this.opts.timeoutMs ? { timeoutMs: this.opts.timeoutMs } : {}) },
      )
        .catch(reject)
        .finally(() => {
          if (mine && this.session !== mine) return; // a newer one is open
          this.session = null;
          this.version++;
          this.meters.clear();
        });
    }).finally(() => {
      this.dialing = null;
    });
    return this.dialing;
  }

  private heard(type: string, data: Record<string, unknown>): void {
    if (type !== METERS) {
      this.version++;
      return;
    }
    const at = Date.now();
    const next = new Map<string, { at: number; peak: number }[]>();
    for (const input of Array.isArray(data.inputs) ? (data.inputs as Record<string, unknown>[]) : []) {
      const id = typeof input?.inputUuid === 'string' ? input.inputUuid : null;
      if (!id) continue;
      // One row for each channel: [average, peak, peak before its own level].
      let peak = 0;
      for (const channel of Array.isArray(input.inputLevelsMul) ? input.inputLevelsMul : []) {
        const p: unknown = Array.isArray(channel) ? channel[1] : 0;
        if (typeof p === 'number' && Number.isFinite(p)) peak = Math.max(peak, p);
      }
      next.set(id, [...(this.meters.get(id) ?? []).filter((s) => at - s.at <= METER_WINDOW_MS), { at, peak }]);
    }
    this.meters = next;
  }
}
