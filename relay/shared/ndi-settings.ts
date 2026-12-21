// Relay Max, Settings › Video › NDI: what the video engine says of its NDI (sending the show as
// NDI® on the local network) and what a person can change. The engine holds all of it (its own
// `GET`/`PUT /api/ndi`, loopback only); Relay passes it through `GET`/`PUT /api/system/ndi` for an
// admin and keeps nothing.
//
// `status` is what runs now and what is saved: `mode` runs now, `configured` is saved (`program`
// and `vertical` are running now; `sendProgram`/`sendVertical` are the saved choices). An engine
// without the NDI module answers `{available: false}`, and the page says that as a fact.

export const NDI_MODES = ['off', 'send'] as const;
export type NdiMode = (typeof NDI_MODES)[number];

export interface NdiStatus {
  /** What runs now: `off` or `send`. */
  mode: NdiMode;
  /** The saved choice. */
  configured: NdiMode;
  /** Sending is held, not stopped. */
  paused: boolean;
  /** CTD OBS was started with NDI switched off: nothing is sent, whatever is saved. */
  launchDisabled: boolean;
  /** The NDI module is loaded. */
  loaded: boolean;
  version: string;
  installed: string;
  /** The engine's own words about the NDI (the Runtime's state, a refusal); '' when none. */
  message: string;
  /** How many NDI senders run now, of `maxSenders`. */
  senders: number;
  maxSenders: number;
  /** Dropped frames, as the engine counts them. */
  dropped: number;
  /** Running now: the program (landscape) and the vertical as NDI senders. */
  program: boolean;
  vertical: boolean;
  /** The saved choices. An older engine doesn't say them: readNdiState defaults program to true, vertical to false. */
  sendProgram: boolean;
  sendVertical: boolean;
}

/** A per-source NDI sender, as the engine names it. */
export interface NdiFilter {
  sourceName: string;
  filterName: string;
  enabled: boolean;
  state: string;
}

/** 200 from `GET`/`PUT /api/system/ndi`. */
export interface NdiState {
  available: boolean;
  /** null when this engine has no NDI module. */
  status: NdiStatus | null;
  filters: NdiFilter[];
  /** The engine's words after a change that says something (a setup), when it sent any. */
  message?: string;
}

/** Any part of the NDI settings (`PUT /api/system/ndi`). `setup: true` asks the engine to set NDI up. */
export interface NdiChange {
  mode?: NdiMode;
  program?: boolean;
  vertical?: boolean;
  paused?: boolean;
  setup?: true;
}

export const NDI_WORDS = {
  title: 'NDI®',
  none: 'This video engine has no NDI. It needs a CTD OBS build with the NDI module.',
  trademark: 'NDI® is a registered trademark of Vizrt NDI AB.',
} as const;

const obj = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

/**
 * The engine's answer, read field by field: only what is listed above gets through, and an answer
 * with a usable status is one whose `mode` and `configured` are NDI modes (null otherwise).
 */
export function readNdiState(body: unknown): NdiState | null {
  const o = obj(body);
  if (!o) return null;
  if (o.available !== true) return { available: false, status: null, filters: [] };
  const s = obj(o.status);
  if (!s || !NDI_MODES.includes(s.mode as NdiMode) || !NDI_MODES.includes(s.configured as NdiMode)) return null;
  const filters: NdiFilter[] = (Array.isArray(o.filters) ? o.filters : [])
    .slice(0, 64)
    .flatMap((f) => {
      const item = obj(f);
      if (!item) return [];
      return [{ sourceName: text(item.sourceName, 120), filterName: text(item.filterName, 120), enabled: item.enabled === true, state: text(item.state, 120) }];
    });
  const state: NdiState = {
    available: true,
    status: {
      mode: s.mode as NdiMode,
      configured: s.configured as NdiMode,
      paused: s.paused === true,
      launchDisabled: s.launchDisabled === true,
      loaded: s.loaded === true,
      version: text(s.version, 200),
      installed: text(s.installed, 200),
      message: text(s.message, 200),
      senders: count(s.senders),
      maxSenders: count(s.maxSenders),
      dropped: count(s.dropped),
      program: s.program === true,
      vertical: s.vertical === true,
      // An engine from before it said them: the saved choices default the careful way (program on, vertical off).
      sendProgram: s.sendProgram === undefined ? true : s.sendProgram === true,
      sendVertical: s.sendVertical === undefined ? false : s.sendVertical === true,
    },
    filters,
  };
  if (typeof o.message === 'string') state.message = o.message.slice(0, 300);
  return state;
}
