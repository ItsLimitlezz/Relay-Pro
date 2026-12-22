// CTD OBS on this server (Relay Max): one shared copy of GET /api/system/obs for the dashboard
// card and Settings → OBS, plus the pure helpers they render with.
//
// What it costs. Whether CTD OBS is on comes with the shell's answer every page already asks for
// (state/shell.ts), so with CTD OBS off this file asks nothing: no card, no menu item, no request.
// The one exception is Settings → OBS, which shows the switch: it reads the status once when it
// opens (one GET: the session lookup every request has, one settings row, about 300 bytes of
// JSON) and does not ask again while the answer is "off". While CTD OBS is on, the status is read
// every 5 s by whichever of the two is on screen, not while the tab is hidden, and not at all once
// neither is shown (another page, signed out).

import { useEffect, useSyncExternalStore } from 'react';
import type { Feed, SessionStatus } from '@shared/types';
import { SWITCHER, VIDEO, VIDEO_CAP } from '@shared/words';
import {
  NO_GPU_BOTH_FORMATS_WARNING,
  NO_GPU_SUPPORTED_SETUP,
  RECORD_TROUBLE_TEXT,
  SERVER_OBS_ENV,
  SERVER_OBS_HELD_PREFIX,
  SERVER_OBS_PRODUCT,
  type RecordTrouble,
  type ServerObsHealth,
  type ServerObsOutputHealth,
  type ServerObsStatus,
} from '@shared/server-obs';
import { api } from '../api';
import type { Tone } from '../components/utils';
import { useAuth } from './auth';
import { errorMessage, isApiError } from './errors';
import { setServerObsOn, useServerObsOn } from './shell';

/** How often the status is re-read while something on screen shows it (the server reads CTD OBS every 5 s). */
export const SERVER_OBS_POLL_MS = 5000;
/** A status older than this is not shown as the present: the card says it is checking until the next answer. */
export const SERVER_OBS_STALE_MS = 3 * SERVER_OBS_POLL_MS;

export interface ServerObsSnapshot {
  data: ServerObsStatus | null;
  /** False when this server has no CTD OBS at all (GET answers 404). */
  available: boolean;
  /** The last read failed: its message (the old data, if any, is kept). */
  error: string | null;
  loading: boolean;
}

const INITIAL: ServerObsSnapshot = { data: null, available: true, error: null, loading: true };

type Interval = { set: (fn: () => void, ms: number) => unknown; clear: (id: unknown) => void };
const browserInterval: Interval = { set: (fn, ms) => setInterval(fn, ms), clear: (id) => clearInterval(id as ReturnType<typeof setInterval>) };
const tabVisible = (): boolean => typeof document === 'undefined' || document.visibilityState !== 'hidden';
function whenTabShown(fn: () => void): () => void {
  if (typeof document === 'undefined') return () => undefined;
  const on = () => {
    if (document.visibilityState !== 'hidden') fn();
  };
  document.addEventListener('visibilitychange', on);
  return () => document.removeEventListener('visibilitychange', on);
}

export interface ServerObsStoreOptions {
  /** GET /api/system/obs. */
  fetch: () => Promise<ServerObsStatus>;
  /** Whether it is on, each time this store learns it (the menu and the dashboard follow: state/shell.ts). */
  onEnabled?: (enabled: boolean) => void;
  /** Each status as it is learned (null: this server has no CTD OBS). */
  onStatus?: (data: ServerObsStatus | null) => void;
  interval?: Interval;
  visible?: () => boolean;
  /** Calls back when the tab is shown again; returns how to stop. */
  onShown?: (fn: () => void) => () => void;
  now?: () => number;
}

export interface ServerObsStore {
  get(): ServerObsSnapshot;
  /** Something on screen shows the status: read it now, and every SERVER_OBS_POLL_MS while it is worth asking. */
  subscribe(listener: () => void): () => void;
  /** Re-read now (after a change, or "Try again"). */
  refresh(): Promise<void>;
  /** Put a response from PUT/POST in place without waiting for the next read. */
  set(data: ServerObsStatus): void;
  /** Whose status this is: when another person signs in, it starts from nothing. */
  forUser(userId: string | null): void;
}

export function createServerObsStore(opts: ServerObsStoreOptions): ServerObsStore {
  const interval = opts.interval ?? browserInterval;
  const visible = opts.visible ?? tabVisible;
  const onShown = opts.onShown ?? whenTabShown;
  const now = opts.now ?? Date.now;
  let snapshot: ServerObsSnapshot = INITIAL;
  const listeners = new Set<() => void>();
  let timer: unknown = null;
  let stopShown: (() => void) | null = null;
  let inFlight: Promise<void> | null = null;
  let readAt = 0;
  let owner: string | null = null;
  /** An answer that was asked for an earlier person is dropped. */
  let generation = 0;

  const emit = (next: Partial<ServerObsSnapshot>): void => {
    snapshot = { ...snapshot, ...next };
    for (const l of listeners) l();
  };
  /** Off, or no CTD OBS on this server: nothing changes by itself, so nothing is asked again. Unknown or on: keep reading. */
  const worthAsking = (): boolean => snapshot.available && snapshot.data?.enabled !== false;

  const refresh = (): Promise<void> => {
    if (inFlight) return inFlight;
    const mine = generation;
    const read = (async () => {
      try {
        const data = await opts.fetch();
        if (mine !== generation) return;
        readAt = now();
        emit({ data, available: true, error: null, loading: false });
        opts.onEnabled?.(data.enabled);
        opts.onStatus?.(data);
      } catch (err) {
        if (mine !== generation) return;
        if (isApiError(err, 404)) {
          emit({ data: null, available: false, error: null, loading: false });
          opts.onEnabled?.(false);
          opts.onStatus?.(null);
        } else emit({ error: errorMessage(err), loading: false });
      }
    })();
    inFlight = read;
    void read.finally(() => {
      if (inFlight === read) inFlight = null;
    });
    return read;
  };

  const tick = (): void => {
    if (visible() && worthAsking()) void refresh();
  };

  return {
    get: () => snapshot,
    subscribe(listener) {
      const first = listeners.size === 0;
      listeners.add(listener);
      if (first) {
        // Back on screen after a while: what was read then is not shown as the present.
        if (snapshot.data && now() - readAt > SERVER_OBS_STALE_MS) snapshot = { ...snapshot, data: null, loading: true };
        void refresh();
        timer = interval.set(tick, SERVER_OBS_POLL_MS);
        stopShown = onShown(tick);
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        if (timer !== null) interval.clear(timer);
        timer = null;
        stopShown?.();
        stopShown = null;
      };
    },
    refresh,
    set(data) {
      readAt = now();
      emit({ data, available: true, error: null, loading: false });
      opts.onEnabled?.(data.enabled);
      opts.onStatus?.(data);
    },
    forUser(userId) {
      if (userId === null || userId === owner) return;
      const first = owner === null;
      owner = userId;
      if (first) return; // nothing of anyone else's to drop
      generation += 1;
      inFlight = null;
      readAt = 0;
      emit(INITIAL);
      if (listeners.size > 0) void refresh();
    },
  };
}

/** localStorage key of the profile CTD OBS fed at the last status read in this browser (absent: none, or off). */
export const FED_PROFILE_STORAGE_KEY = 'relaypro.obs.profile';

type FedStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
function fedStorage(): FedStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null; // blocked storage throws on access
  }
}

/** Remember which profile CTD OBS feeds, for a page's first paint (rememberedFedProfile). */
export function rememberFedProfile(data: ServerObsStatus | null, storage: FedStorage | null = fedStorage()): void {
  try {
    if (data?.enabled) storage?.setItem(FED_PROFILE_STORAGE_KEY, data.profileId);
    else storage?.removeItem(FED_PROFILE_STORAGE_KEY);
  } catch {
    /* blocked storage: the words under the switch settle once the status is read */
  }
}

/** The profile CTD OBS fed when this browser last read its status, or null. A hint for words only: the server decides. */
export function rememberedFedProfile(storage: FedStorage | null = fedStorage()): string | null {
  try {
    return storage?.getItem(FED_PROFILE_STORAGE_KEY) || null;
  } catch {
    return null;
  }
}

const store = createServerObsStore({ fetch: () => api.serverObs(), onEnabled: setServerObsOn, onStatus: rememberFedProfile });
const noSubscribe = () => () => undefined;

/** Re-read now (after a change, or "Try again"). */
export const refreshServerObs = (): Promise<void> => store.refresh();
/** Put a response from PUT/POST in place without waiting for the next read. */
export const setServerObs = (data: ServerObsStatus): void => store.set(data);

/**
 * The shared status. It is read (now, then every 5 s while CTD OBS is on and the tab is shown)
 * only while a component asks with `want`: the dashboard card passes whether the shell says CTD
 * OBS is on, so a server with it off is never asked; Settings → OBS always wants it.
 */
export function useServerObs(want = true): ServerObsSnapshot {
  const userId = useAuth().user?.id ?? null;
  useEffect(() => store.forUser(userId), [userId]);
  return useSyncExternalStore(want ? store.subscribe : noSubscribe, store.get, store.get);
}

/**
 * Whether the profile on screen is the one CTD OBS on this server feeds, for the dashboard's auto
 * go-live switch. From the status once it is read; until then from what this browser remembers, so
 * the words under the switch are the same from the first paint. Never true while the shell says CTD
 * OBS is off, and nothing is asked then.
 */
export function useFedByServerObs(profileId: string | null): boolean {
  const on = useServerObsOn();
  const snap = useServerObs(on);
  if (!on || !profileId) return false;
  return snap.data ? fedByServerObs(snap.data, profileId) : rememberedFedProfile() === profileId;
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** Whether the "CTD OBS" nav item and the dashboard card show: server mode is on. */
export function serverObsOn(data: ServerObsStatus | null | undefined): boolean {
  return data?.enabled === true;
}

/**
 * What the badge shows. The supervisor's state, and while its process runs what CTD OBS itself
 * reports: "crashed" when OBS inside it crashed, "problem" when its health check says it is not
 * OK, "silent" when it gives no report (it stopped answering). "held" is an admin's stop, as
 * opposed to "stopped": on, but it can't run.
 */
export type ServerObsUiState = 'running' | 'problem' | 'silent' | 'starting' | 'restarting' | 'held' | 'stopped' | 'crashed' | 'off';

/** How long a CTD OBS that just came up may take over its first health report before "not answering" is said. */
export const SERVER_OBS_FIRST_REPORT_MS = 15_000;

export function serverObsUiState(status: ServerObsStatus, now: number = Date.now()): ServerObsUiState {
  switch (status.state) {
    case 'disabled':
      return 'off';
    case 'running': {
      const health = status.health;
      if (!health) {
        // No report: it has only just come up (its first one is on the way), or it stopped answering.
        const since = Date.parse(status.since);
        return Number.isFinite(since) && now - since < SERVER_OBS_FIRST_REPORT_MS ? 'running' : 'silent';
      }
      if (health.obs === 'crashed') return 'crashed';
      return health.ok ? 'running' : 'problem';
    }
    case 'stopped':
      return status.problem?.startsWith(SERVER_OBS_HELD_PREFIX) ? 'held' : 'stopped';
    default:
      return status.state;
  }
}

export const SERVER_OBS_STATE_UI: Record<ServerObsUiState, { label: string; tone: Tone; pulse: boolean }> = {
  running: { label: 'Running', tone: 'success', pulse: false },
  problem: { label: 'Problem', tone: 'warn', pulse: false },
  silent: { label: 'Not answering', tone: 'warn', pulse: false },
  starting: { label: 'Starting', tone: 'warn', pulse: true },
  restarting: { label: 'Restarting', tone: 'warn', pulse: true },
  held: { label: 'Stopped', tone: 'neutral', pulse: false },
  stopped: { label: 'Can’t start', tone: 'danger', pulse: false },
  crashed: { label: 'Crashed', tone: 'danger', pulse: false },
  off: { label: 'Off', tone: 'neutral', pulse: false },
};

/** A problem worth an alert (role="alert"): CTD OBS can't run, or OBS inside it crashed. */
export function serverObsAlert(status: ServerObsStatus, now: number = Date.now()): boolean {
  const ui = serverObsUiState(status, now);
  return ui === 'stopped' || ui === 'crashed';
}

/** It runs, but not well (a warning, said politely: role="status"): its health check says not OK, or it stopped answering. */
export function serverObsWarning(status: ServerObsStatus, now: number = Date.now()): boolean {
  const ui = serverObsUiState(status, now);
  return ui === 'problem' || ui === 'silent';
}

/** What a health report that says "not OK" is about, in plain words. */
function problemText(status: ServerObsStatus): string {
  const health = status.health;
  if (!health) return `${VIDEO_CAP} reports a problem.`;
  if (health.obs === 'starting') return `${VIDEO_CAP} is starting. Its outputs are not sending yet.`;
  if (health.obs === 'unknown') return `${VIDEO_CAP} answered its health check with something Relay couldn’t read, so its state is unknown. Open the ${SWITCHER} to see it.`;
  const failed = (['landscape', 'vertical'] as const).filter((f) => typeof health.outputs[f] === 'string' && String(health.outputs[f]).toLowerCase() === 'error');
  if (failed.length > 0) return `${VIDEO_CAP} reports a problem: the ${failed.join(' and ')} ${failed.length === 1 ? 'output has' : 'outputs have'} an error. Open the ${SWITCHER} to see it.`;
  return `${VIDEO_CAP} reports a problem: its health check says it is not OK. Open the ${SWITCHER} to see it.`;
}

/**
 * Relay Max runs video always. The one way it is off is the server's own environment
 * (docs/relay-pro/OBS.md): said in words wherever the off state shows, with the way back.
 */
export const VIDEO_OFF_WHY = `${VIDEO_CAP} is switched off for this server: ${SERVER_OBS_ENV}=0 is set in its environment.`;
export const VIDEO_OFF_FIX = `Take that setting away and start ${SERVER_OBS_PRODUCT} again to have ${VIDEO} back.`;

/** Plain-words health line under the state. */
export function serverObsHealth(status: ServerObsStatus, now: number = Date.now()): string {
  switch (serverObsUiState(status, now)) {
    case 'off':
      return `${VIDEO_OFF_WHY} ${VIDEO_OFF_FIX}`;
    case 'starting':
      return `Starting ${VIDEO}…`;
    case 'restarting':
      return status.problem ? `${VIDEO_CAP} stopped and is starting again: ${status.problem}` : `${VIDEO_CAP} stopped and is starting again.`;
    case 'held':
      return `Stopped by an administrator. Restart ${VIDEO} to run it again.`;
    case 'stopped':
      return status.problem ? `${VIDEO_CAP} can’t run: ${status.problem}` : `${VIDEO_CAP} can’t run. The server log says why.`;
    case 'crashed':
      return `${VIDEO_CAP} crashed. Restart ${VIDEO} to bring it back.`;
    case 'problem':
      return problemText(status);
    case 'silent':
      return `${VIDEO_CAP} runs but is not answering its health check, so its numbers and outputs are unknown. It may still be sending.`;
    case 'running':
      if (!status.health) return 'Running. Waiting for its first health report.';
      return runningText(status);
  }
}

function restartsText(n: number): string {
  return n === 1 ? 'once' : `${n} times`;
}

/**
 * "Running", with what happened since Relay started: restarts (an admin's count too) and crashes
 * (CTD OBS exited by itself, hung, or crashed while being stopped, so there can be a crash without
 * a restart and a restart without a crash).
 */
function runningText(status: Pick<ServerObsStatus, 'restarts' | 'crashes'>): string {
  const crashes = status.crashes ?? 0;
  const crashed = crashes > 0 ? `${VIDEO_CAP} crashed ${restartsText(crashes)}` : null;
  if (status.restarts === 0) return crashed ? `Running. ${crashed} since Relay started.` : 'Running.';
  return `Running. Restarted ${restartsText(status.restarts)} since Relay started; ${crashed ?? 'no crash'}.`;
}

/** The card's line when CTD OBS says it draws its picture on the CPU (its /healthz `renderer: "software"`). */
export const SOFTWARE_RENDERING_TEXT = 'Software rendering (no GPU)';
export function softwareRenderingTitle(rendererName: string | null | undefined): string {
  const what = rendererName ? ` (${rendererName})` : '';
  return `The picture is drawn on the CPU${what}: this server has no graphics card that can be used. Frame rate and the number of scenes the ${SWITCHER} can hold depend on the CPU alone.`;
}

/** The card's "Restarts" value: "3 (1 crash)", so it never reads 0 right after an admin pressed Restart. */
export function restartsValue(status: Pick<ServerObsStatus, 'restarts' | 'crashes'>): string {
  const crashes = status.crashes ?? 0;
  return `${status.restarts} (${crashes === 1 ? '1 crash' : `${crashes} crashes`})`;
}

export function formatFps(fps: number | null | undefined): string {
  return fps === null || fps === undefined || !Number.isFinite(fps) ? '—' : `${Math.round(fps * 10) / 10} fps`;
}

export function formatCpu(cpu: number | null | undefined): string {
  return cpu === null || cpu === undefined || !Number.isFinite(cpu) ? '—' : `${Math.round(cpu)}%`;
}

export function formatCount(n: number | null | undefined): string {
  return n === null || n === undefined || !Number.isFinite(n) ? '—' : n.toLocaleString('en-US');
}

/** The average time one frame takes to draw: "4.3 ms". */
export function formatRenderTime(ms: number | null | undefined): string {
  return ms === null || ms === undefined || !Number.isFinite(ms) ? '—' : `${Math.round(ms * 10) / 10} ms`;
}

export function formatMemory(mb: number | null | undefined): string {
  if (mb === null || mb === undefined || !Number.isFinite(mb)) return '—';
  return mb >= 1024 ? `${Math.round((mb / 1024) * 10) / 10} GB` : `${Math.round(mb)} MB`;
}

/** The engine's recording in a few words: "Recording 00:12:34", "Paused at 00:12:34", "Not recording". */
/**
 * An engine that runs and reports, but from before it said these (no time to draw, no late frames,
 * no memory, no recording): the card says so once, so a dash is not read as "not yet" or as broken.
 */
export const OLDER_VIDEO_NUMBERS = `This version of ${VIDEO} doesn’t report the time to draw a frame, late frames, memory or the recording. They show once ${VIDEO} is updated.`;
export function olderVideoNumbers(health: ServerObsHealth | null | undefined): boolean {
  if (!health) return false;
  return health.renderTimeMs == null && health.renderLagged == null && health.encodeLagged == null && health.memoryMb == null && health.record == null;
}

/**
 * `trouble` is what Relay itself noticed (the status' `recordTrouble`): a recording that stands
 * still or did not stop is said in those words, the engine's "Recording" is not repeated.
 */
export function recordingValue(record: ServerObsHealth['record'] | null | undefined, trouble?: RecordTrouble | null): string {
  if (trouble && record?.active !== false) return RECORD_TROUBLE_TEXT[trouble.kind].state;
  if (!record) return '—';
  const at = record.timecode ? record.timecode.replace(/[.,]\d+$/, '') : '';
  if (!record.active) return 'Not recording';
  return record.paused ? `Paused${at ? ` at ${at}` : ''}` : `Recording${at ? ` ${at}` : ''}`;
}

/**
 * The Video chip in Relay's header (docs/relay-pro/ONE-APP.md): one of five words, for everyone.
 * Null while video is switched off: there is nothing to say then.
 */
export interface VideoChipUi {
  label: 'Running' | 'Starting' | 'Restarting' | 'Stopped' | 'Problem';
  tone: Tone;
  pulse: boolean;
  /** True when nothing needs a person's eye: the chip may step back on a narrow screen. */
  quiet: boolean;
}
/** How long OBS inside the engine may say "starting" before the word is Problem (the engine's own start grace is 2 min). */
export const SERVER_OBS_LOADING_MAX_MS = 3 * 60_000;

/**
 * The engine answers, and OBS inside it is still loading (its health says `obs: "starting"`): a
 * normal start, not a problem, for the first few minutes. The chip and the badges say Starting;
 * the health line says what is going on ("Its outputs are not sending yet.").
 */
export function serverObsLoading(status: ServerObsStatus | null | undefined, now: number = Date.now()): boolean {
  if (!status || status.state !== 'running' || status.health?.obs !== 'starting') return false;
  const since = Date.parse(status.since);
  return Number.isFinite(since) && now - since < SERVER_OBS_LOADING_MAX_MS;
}

export function videoChip(status: ServerObsStatus | null, now: number = Date.now()): VideoChipUi | null {
  if (!status || !status.enabled) return null;
  if (serverObsLoading(status, now)) return { label: 'Starting', tone: 'warn', pulse: true, quiet: false };
  switch (serverObsUiState(status, now)) {
    case 'running':
      return { label: 'Running', tone: 'success', pulse: false, quiet: true };
    case 'starting':
      return { label: 'Starting', tone: 'warn', pulse: true, quiet: false };
    case 'restarting':
      return { label: 'Restarting', tone: 'warn', pulse: true, quiet: false };
    case 'held':
      return { label: 'Stopped', tone: 'neutral', pulse: false, quiet: false };
    case 'off':
      return null;
    case 'stopped':
    case 'crashed':
      return { label: 'Problem', tone: 'danger', pulse: false, quiet: false };
    default:
      return { label: 'Problem', tone: 'warn', pulse: false, quiet: false }; // not answering, or it reports a problem of its own
  }
}

/** Output words that mean it isn't sending (CTD OBS reports a word or true/false). */
const IDLE_WORDS = new Set(['inactive', 'idle', 'off', 'disabled']);

/**
 * The words the supervised CTD OBS reports for an output that have their own meaning (its
 * /healthz `outputs`: live, reconnecting, starting, stopped, unset, error):
 * - `stopped`: a person stopped sending; it stays so, also across a restart of CTD OBS, until a
 *   person starts sending again. Not "Idle": nothing will start it by itself.
 * - `unset`: Relay gave it no address for this input (the input is not marked as fed by CTD OBS,
 *   SRT is off, or CTD OBS was switched on while the profile was live).
 */
const OUTPUT_WORDS: Record<string, { label: string; tone: Tone }> = {
  stopped: { label: 'Stopped', tone: 'neutral' },
  unset: { label: 'Not set up', tone: 'warn' },
};

/** Whether an output is sending now (CTD OBS says `live`; `active` from earlier builds). */
export function outputSending(v: ServerObsOutputHealth): boolean {
  return v === true || v === 'live' || v === 'active';
}

/** The badge for one output: Sending, Idle, or the state word CTD OBS reports ("Reconnecting"). */
export function outputBadge(v: ServerObsOutputHealth): { label: string; tone: Tone } {
  if (outputSending(v)) return { label: 'Sending', tone: 'live' };
  if (typeof v === 'string' && v.toLowerCase() === 'error') return { label: 'Error', tone: 'danger' };
  if (typeof v === 'string' && Object.hasOwn(OUTPUT_WORDS, v.toLowerCase())) return OUTPUT_WORDS[v.toLowerCase()]!;
  if (typeof v === 'string' && !IDLE_WORDS.has(v.toLowerCase())) return { label: v.charAt(0).toUpperCase() + v.slice(1).replace(/[_-]/g, ' '), tone: 'warn' };
  return { label: 'Idle', tone: 'neutral' };
}

// ---------------------------------------------------------------------------
// The feed cards of the profile the Switcher feeds: where each picture comes from
// ---------------------------------------------------------------------------

export const FEED_FROM_SWITCHER = `From the ${SWITCHER}.`;
/** While Relay makes the vertical input itself (a server without a graphics card, the vertical canvas off). */
export const FEED_MADE_BY_RELAY = 'Made by Relay from the landscape picture (no graphics card).';
/** The vertical canvas is off and Relay is not making the picture either: where it is turned on. */
export const FEED_CANVAS_OFF = `From the ${SWITCHER}, whose vertical canvas is off. Turn on the vertical canvas in Settings › ${VIDEO_CAP}.`;
/**
 * An input the Switcher was told not to send to (the link an earlier version had on this card, or
 * the API). Relay Max has nothing to link: this is said so the input is not a riddle, with the way back.
 */
export const FEED_NOT_FROM_SWITCHER = `Not fed by the ${SWITCHER}: this input was unlinked from it.`;

export interface FeedSourceUi {
  text: string;
  tone: 'muted' | 'warn' | 'danger';
  /** The input is not the Switcher's right now: an admin can give it back. */
  unlinked: boolean;
  /** What the card says under it while no picture arrives: what it waits for, from this source. */
  waiting: string;
}

/**
 * The source line of an input card of the profile the Switcher feeds. What the Switcher says of
 * its own output is added only when it is neither sending nor idle (an error, reconnecting):
 * whether a picture arrives is the card's own Online or Offline, which Relay measures.
 */
export function feedSource(feed: Feed, status: ServerObsStatus | null | undefined, linked: boolean, now: number = Date.now()): FeedSourceUi {
  if (!linked) return { text: FEED_NOT_FROM_SWITCHER, tone: 'warn', unlinked: true, waiting: 'Nothing is sending to this input.' };
  const waiting = feedHint(feed, true);
  const made = feed === 'vertical' ? status?.verticalFromLandscape : undefined;
  if (made) {
    return { text: made.message ? `${FEED_MADE_BY_RELAY} ${made.message}` : FEED_MADE_BY_RELAY, tone: made.state === 'failed' ? 'danger' : 'muted', unlinked: false, waiting: 'Waiting for the vertical picture Relay makes from the landscape.' };
  }
  const ui = status ? serverObsUiState(status, now) : null;
  const health = status && (ui === 'running' || ui === 'problem') ? status.health : null;
  if (feed === 'vertical' && health?.verticalCanvas === false) return { text: FEED_CANVAS_OFF, tone: 'muted', unlinked: false, waiting: 'No vertical picture while the vertical canvas is off.' };
  const badge = health ? outputBadge(health.outputs[feed]) : null;
  if (badge?.tone === 'danger') return { text: `${FEED_FROM_SWITCHER} Its ${feed} output reports an error.`, tone: 'danger', unlinked: false, waiting };
  if (badge?.tone === 'warn') return { text: `${FEED_FROM_SWITCHER} Its ${feed} output says: ${badge.label.toLowerCase()}.`, tone: 'warn', unlinked: false, waiting };
  // Stopped by a person in the Switcher: it does not start again by itself, so it is said.
  if (badge?.label === 'Stopped') return { text: `${FEED_FROM_SWITCHER} Its ${feed} output is stopped.`, tone: 'warn', unlinked: false, waiting: `The ${SWITCHER}’s ${feed} output is stopped.` };
  return { text: FEED_FROM_SWITCHER, tone: 'muted', unlinked: false, waiting };
}

/** What an offline input card says under it. Relay Max: by whether the Switcher feeds this profile. */
export function feedHint(feed: Feed, fed: boolean): string {
  if (!fed) return `The ${SWITCHER} does not feed this profile.`;
  return feed === 'landscape' ? `Waiting for the picture from the ${SWITCHER}.` : `Waiting for the vertical picture from the ${SWITCHER}.`;
}

/**
 * CTD OBS's own warning for both canvases on without a graphics card, in the same words: shown
 * while it reports software rendering and does not say its vertical canvas is off (a build that
 * does not report the canvas has it on).
 */
export function bothFormatsWarning(health: Pick<ServerObsHealth, 'renderer' | 'verticalCanvas'> | null): string | null {
  return health?.renderer === 'software' && health.verticalCanvas !== false ? NO_GPU_BOTH_FORMATS_WARNING : null;
}

/**
 * What the card says of the camera on a server without a graphics card: a 720p camera is the
 * supported setup (the sentence CTD OBS Web shows). With both canvases on, CTD OBS's own warning
 * already says it, and more, so this line is for the other case: software rendering with the
 * vertical canvas off.
 */
export function supportedSetupNote(health: Pick<ServerObsHealth, 'renderer' | 'verticalCanvas'> | null): string | null {
  return health?.renderer === 'software' && bothFormatsWarning(health) === null ? NO_GPU_SUPPORTED_SETUP : null;
}

/** Below this share of the frames sent, the frames CTD OBS draws count as "fewer": under it is measuring noise (29.97 against 30). */
export const REPEATS_FROM = 0.03;

export interface RepeatedFrames {
  /** Frames a second CTD OBS draws (its own /healthz). */
  drawn: number;
  /** Frames a second it sends: the rate it is set to (its `fpsTarget`), else what Relay measures on the landscape input. */
  sent: number;
  /** "About 1 frame in N is a repeat"; null when more than half are. */
  oneIn: number | null;
}

/**
 * CTD OBS draws fewer frames than it sends: it cannot keep up (software rendering with a camera
 * larger than 720p, say), and its encoder fills the gaps by sending the last frame again. Relay
 * counts the frames sent, so every frame rate Relay shows still reads 30. Null when it keeps up,
 * or when either number is not known.
 */
export function repeatedFrames(drawn: number | null | undefined, sent: number | null | undefined): RepeatedFrames | null {
  if (typeof drawn !== 'number' || typeof sent !== 'number' || !Number.isFinite(drawn) || !Number.isFinite(sent) || drawn <= 0 || sent <= 0) return null;
  const missing = sent - drawn;
  if (missing < sent * REPEATS_FROM) return null;
  return { drawn, sent, oneIn: drawn * 2 < sent ? null : Math.round(sent / missing) };
}

const fpsNumber = (fps: number): string => String(Math.round(fps * 10) / 10);

/** The Frame rate row while frames are repeated: both numbers, so neither is read as the whole truth. */
/**
 * The same for a status as it is read: only while video runs and reports (a silent or stopped
 * engine draws nothing to compare). What it sends is the rate it is set to, when it says so, else
 * the rate Relay measures on the landscape input.
 */
export function drawnFrames(status: ServerObsStatus, landscapeFps: number | null | undefined, now: number = Date.now()): RepeatedFrames | null {
  const ui = serverObsUiState(status, now);
  const health = ui === 'running' || ui === 'problem' ? status.health : null;
  return health ? repeatedFrames(health.fps, health.fpsTarget ?? landscapeFps) : null;
}

export function repeatedFramesValue(r: RepeatedFrames): string {
  return `${fpsNumber(r.drawn)} fps drawn, ${fpsNumber(r.sent)} fps sent`;
}

/** The card's line while frames are repeated. */
export function repeatedFramesText(r: RepeatedFrames): string {
  const share = r.oneIn === null ? 'more than half of the frames are repeats' : `about 1 frame in ${r.oneIn} is a repeat`;
  return `${VIDEO_CAP} draws ${fpsNumber(r.drawn)} frames a second but sends ${fpsNumber(r.sent)}: ${share}. Relay counts the frames sent, so the frame rates on its feed and destination cards still read ${fpsNumber(r.sent)}.`;
}

const FEED_WORD: Record<Feed, string> = { landscape: 'landscape', vertical: 'vertical' };

/**
 * A profile's name for a sentence. A profile this page has no name for (deleted, not in this
 * person's list, or a name that is empty) is "this profile": plain words, never the raw id and
 * never nothing ("CTD OBS sends ’s landscape…").
 */
export function profileWords(profileId: string, profileName: (id: string) => string | null): string {
  return profileName(profileId)?.trim() || 'this profile';
}

/** "the landscape output feeding Main", for each output that is sending now. */
export function sendingOutputs(status: ServerObsStatus, profileName: (id: string) => string | null): string[] {
  if (status.state !== 'running' || !status.health || status.health.obs === 'crashed') return [];
  const name = profileWords(status.profileId, profileName);
  return (['landscape', 'vertical'] as const).filter((f) => outputSending(status.health!.outputs[f])).map((f) => `the ${f} output feeding ${name}`);
}

/**
 * What stopping CTD OBS now would take off air, or might: for the question before turning it off
 * or restarting it. Null when nothing is being sent as far as anyone can tell (one click then).
 * - an output that reports sending;
 * - the profile it feeds is live or going live (`fedStatus`), whatever the outputs say;
 * - its process runs but gave no report to tell from (it is not answering).
 */
export function atStake(status: ServerObsStatus, profileName: (id: string) => string | null, fedStatus: SessionStatus | null = null): string | null {
  const name = profileWords(status.profileId, profileName);
  const sending = sendingOutputs(status, profileName);
  const live = fedStatus === 'live' || fedStatus === 'starting';
  if (sending.length > 0) return `It stops ${sending.join(' and ')} now${live ? `, and ${name} is live` : ''}.`;
  if (live && (status.state === 'running' || status.state === 'starting')) return `${profileName(status.profileId)?.trim() || 'This profile'} is live, and ${VIDEO} is what feeds it.`;
  if (status.state === 'running' && !status.health) return `${VIDEO_CAP} is not answering its health check, so it may be sending now.`;
  return null;
}

/** The restart button's armed label: says what a restart drops while something is at stake. */
export function restartQuestion(status: ServerObsStatus, fedStatus: SessionStatus | null = null): string {
  if (atStake(status, () => null, fedStatus) === null) return `Restart ${VIDEO} now?`;
  return fedStatus === 'live' || fedStatus === 'starting' ? `Restart ${VIDEO}? The live show loses its picture until it is back, and ends on every platform if that takes more than 15 seconds.` : `Restart ${VIDEO}? Its outputs stop for a few seconds.`;
}

/** Where auto go-live is turned on and off: the stream status card on that profile's dashboard. */
export const AUTO_GO_LIVE_WHERE = 'Auto go-live in the stream status card on the dashboard';

/**
 * The auto go-live line for the profile CTD OBS feeds: why it is off and how to turn it on, or a
 * warning while it is on. Off is the default there (the server's rule, docs/relay-pro/OBS.md →
 * Auto go-live): CTD OBS sends all the time, so auto go-live would go live the moment it starts.
 */
export function autoGoLiveNote(autoGoLive: boolean | null, profileId: string, profileName: (id: string) => string | null): { text: string; tone: 'muted' | 'warn' } | null {
  if (autoGoLive === null) return null;
  const name = profileWords(profileId, profileName);
  return autoGoLive
    ? {
        text: `Auto go-live is on for ${name}: Relay goes live the next time ${VIDEO} starts being sent (after ${VIDEO} is restarted, for example). Turning it on did not start a show. Turn it off on the dashboard unless you want that.`,
        tone: 'warn',
      }
    : {
        text: `Auto go-live is off for ${name} (the default for the profile the ${SWITCHER} feeds). ${VIDEO_CAP} is sent all the time, so Relay doesn’t go live by itself: press Go live when you’re ready. To have it go live by itself, turn on ${AUTO_GO_LIVE_WHERE} (${name}); you are asked to confirm.`,
        tone: 'muted',
      };
}

/** Whether this profile is the one CTD OBS on this server feeds, as far as the page knows (the status may not be read yet). */
export function fedByServerObs(status: ServerObsStatus | null | undefined, profileId: string | null | undefined): boolean {
  return !!status && status.enabled && !!profileId && status.profileId === profileId;
}

/** The help under the dashboard's auto go-live switch: as it always was, except for the profile CTD OBS on this server feeds. */
export function autoGoLiveHelp(fed: boolean, autoGoLive: boolean, waits = false): string {
  if (!fed) return 'Start automatically when OBS starts streaming';
  if (autoGoLive && waits) return `On. ${VIDEO_CAP} is being sent now, so nothing starts: the show goes live the next time ${VIDEO} starts being sent`;
  return autoGoLive
    ? `On: the show goes live the next time ${VIDEO} starts being sent`
    : `Off because the ${SWITCHER} feeds this profile and ${VIDEO} is sent all the time. Turn it on to go live the next time ${VIDEO} starts being sent; turning it on never starts a show by itself`;
}
