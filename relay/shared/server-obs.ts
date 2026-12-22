// CTD OBS on this server (Relay Max, docs/relay-pro/OBS.md): CTD OBS runs headless inside the
// image as a child process Relay supervises (server/src/studio/obs.ts). These are the wire shapes
// of GET /api/system/obs, PUT /api/system/obs and POST /api/system/obs/restart, for the web UI
// (Settings → OBS, the dashboard card, the "CTD OBS" nav item). The server's own types must stay
// assignable to them (checked in system-obs.test.ts).

import { SWITCHER, VIDEO } from './words.js';

/** Product name shown where the server-OBS feature appears (working name). */
export const SERVER_OBS_PRODUCT = 'Relay Max';

/** Where CTD OBS Web is reached, through Relay's sign-in. */
export const SERVER_OBS_PATH = '/obs/';

/** How `problem` starts while an admin's stop holds CTD OBS stopped (server: OBS_HELD_PROBLEM). */
export const SERVER_OBS_HELD_PREFIX = 'stopped by an administrator';

/** Environment variable that turns server mode on regardless of the setting ("1"). */
export const SERVER_OBS_ENV = 'RELAY_PRO_OBS';

/**
 * PUT /api/session/auto answers 409 with this code when auto go-live is turned on for the profile
 * this server's CTD OBS feeds and the body has no `confirm: true`. Nothing is changed.
 */
export const AUTO_GO_LIVE_CONFIRM_CODE = 'confirm_required';

/**
 * What turning auto go-live on means for the profile this server's CTD OBS feeds: the words of the
 * 409 answer, and of the question the web UI asks before it sends `confirm: true`.
 */
export const AUTO_GO_LIVE_CONFIRM_MEANING =
  `The ${SWITCHER} feeds this profile and ${VIDEO} is sent all the time. With auto go-live on, the show goes live to every enabled destination the next time ${VIDEO} starts being sent (after ${VIDEO} is restarted, for example). Turning it on never starts a show by itself, also not while ${VIDEO} is being sent now.`;

/** The supervisor's state: `stopped` is on but unable to run (see `problem`), `disabled` is off. */
export type ServerObsState = 'starting' | 'running' | 'restarting' | 'stopped' | 'disabled';

/** OBS itself inside CTD OBS (its web server can answer while OBS has crashed); `unknown` when it didn't say. */
export type ServerObsEngineState = 'running' | 'starting' | 'crashed' | 'unknown';

/** One output as CTD OBS reports it: a state word ('active', 'reconnecting' …) or true/false. */
export type ServerObsOutputHealth = string | boolean | null;

/** CTD OBS's own /healthz, read by Relay every few seconds while it runs. */
export interface ServerObsHealth {
  ok: boolean;
  obs: ServerObsEngineState | null;
  outputs: { landscape: ServerObsOutputHealth; vertical: ServerObsOutputHealth };
  fps: number | null;
  /** CPU use in percent. */
  cpu: number | null;
  skippedFrames: number | null;
  /** How CTD OBS draws its picture, when it reports it: `software` is no GPU. */
  renderer?: 'software' | 'gpu';
  /** The graphics renderer's own name, when reported. */
  rendererName?: string;
  /** Whether its vertical canvas is on, when it reports it. Absent (an older build) means on. */
  verticalCanvas?: boolean;
  /** The frame rate CTD OBS is set to send (30, 29.97 …), when it reports it. `fps` is what it really draws. */
  fpsTarget?: number;
  /**
   * The average time one frame takes to draw, in milliseconds, only when it says so. Near the
   * frame's own time (33 ms at 30 fps) means the server can't draw the picture fast enough.
   */
  renderTimeMs?: number;
  /** Frames it could not draw in time since it started (render lag), only when it says so. */
  renderLagged?: number;
  /** Frames it could not encode in time since it started (encoding lag), only when it says so. */
  encodeLagged?: number;
  /** Memory it uses, in megabytes, only when it says so. */
  memoryMb?: number;
  /**
   * Its recording, only when it says so: running, paused, the running time and the last file's name
   * (never a path). `bytes` is how much it has written to the recording so far, only from an engine
   * that says so (Relay watches it, or else the running time, to notice a recording that stands still).
   */
  record?: { active: boolean; paused: boolean; timecode: string; lastFile?: string; bytes?: number };
  /** When Relay read it (ISO 8601). */
  at: string;
}

/**
 * GET /api/system/logs?tail=N [admin, Relay Max]: the last lines of Relay's own log and of the
 * video engine's, oldest first, with addresses, keys and tokens masked. `video` is null when the
 * engine's log can't be read now, with `videoError` saying why in words.
 */
export interface SystemLogsResponse {
  relay: string[];
  video: string[] | null;
  videoError: string | null;
}
/** How many lines of each log are asked for when nothing else is said, and the most that can be. */
export const SYSTEM_LOGS_TAIL = 500;
export const SYSTEM_LOGS_MAX_TAIL = 2000;

/**
 * Relay making the Vertical input itself (server/src/media/vertical-crop.ts): on a server without
 * a graphics card CTD OBS sends landscape only, and Relay cuts the centre 9:16 column out of the
 * Landscape input, scales it to 720x1280 and publishes that as the profile's Vertical input.
 * - waiting: nothing to make it from yet (the landscape input is offline), or the input is taken
 * - starting: Relay's encode is starting (also while CTD OBS's old vertical output is still on the input, closing)
 * - running: the Vertical input is online, and the picture on it is Relay's
 * - failed: the encode keeps stopping; Relay keeps trying
 */
export type VerticalFromLandscapeState = 'waiting' | 'starting' | 'running' | 'failed';

export interface VerticalFromLandscape {
  state: VerticalFromLandscapeState;
  /** Why it is not running, in plain words; null while it starts or runs. No addresses or keys. */
  message: string | null;
}

/** What a person can do with the engine's recording (POST /api/system/record). */
export const RECORD_ACTIONS = ['start', 'stop', 'pause', 'resume'] as const;
export type RecordAction = (typeof RECORD_ACTIONS)[number];
/**
 * 200 from POST /api/system/record: the recording as the engine says it is now (null when it did
 * not say). A stop the engine took while the recording still runs is not a 200: it is 202 with
 * `stopping: true` (still trying to stop), and after RECORD_STOP_MS 409 `obs_record_not_stopped`.
 */
export interface RecordResponse {
  record: NonNullable<ServerObsHealth['record']> | null;
  /** Only on 202: the engine took the stop and the recording has not ended yet. */
  stopping?: true;
}

/**
 * How long a recording that is running (not paused) may stand still, with nothing added to it,
 * before Relay says so. Relay reads the engine every 5 s, so this is four looks in a row without
 * one more frame or byte: a recording that works adds some every fraction of a second, also right
 * after it started, so nothing healthy gets here, and a person who pressed Record hears of it
 * within half a minute. The count starts when the recording is first seen, and again at a resume.
 */
export const RECORD_STALL_MS = 20_000;
/**
 * How long a recording may still run after a stop the engine took. The engine finishes the file
 * after Stop, and that takes a while: a healthy stop has been seen to take about 6 s. So five
 * times that is allowed, with "Stopping…" said meanwhile, before Relay says it did not stop.
 */
export const RECORD_STOP_MS = 30_000;
/** How long a recording that stood still must have moved again before Relay says it is fine (so it never flips back and forth). */
export const RECORD_RECOVER_MS = 10_000;

/**
 * What Relay itself has noticed about the recording (the engine goes on saying "recording"):
 * - not-writing: it runs, and nothing has been added to it for RECORD_STALL_MS
 * - stopping: a stop was taken and it has not ended yet (no problem so far)
 * - not-stopped: a stop was taken RECORD_STOP_MS ago and it still runs
 */
export type RecordTroubleKind = 'not-writing' | 'stopping' | 'not-stopped';
export interface RecordTrouble {
  kind: RecordTroubleKind;
  /** Since when (ISO 8601): the last time it moved, or when the stop was taken. */
  since: string;
}

/** The row's few words and the sentence under it, for each. No file, no folder. */
export const RECORD_TROUBLE_TEXT: Record<RecordTroubleKind, { state: string; message: string }> = {
  'not-writing': {
    state: 'Not being saved',
    message: `Nothing has been added to this recording for ${RECORD_STALL_MS / 1000} seconds or more, so it may be empty or cut short. Stop recording and start again; if it won't stop, restarting ${VIDEO} ends it.`,
  },
  stopping: { state: 'Stopping…', message: 'Still stopping the recording.' },
  'not-stopped': {
    state: 'Did not stop',
    message: `The recording did not stop: it is still running ${RECORD_STOP_MS / 1000} seconds after Stop. Restarting ${VIDEO} ends it.`,
  },
};
/** Under the sentence, for someone who can't restart video (an operator). */
export const RECORD_TROUBLE_ASK_ADMIN = `An admin can restart ${VIDEO} here or in Settings › Video.`;

/** What the card says while Relay makes the Vertical input (the CTO's words, 2026-12-16). */
export const VERTICAL_FROM_LANDSCAPE_TEXT = 'Vertical made by Relay from landscape (no graphics card)';

/**
 * What the card says of the camera on a server without a graphics card while the vertical canvas
 * is off (the CTO, 2026-12-17): the sentence CTD OBS Web shows under "Software rendering (no GPU)".
 */
export const NO_GPU_SUPPORTED_SETUP = 'A 720p camera is the supported setup without a graphics card.';

/**
 * CTD OBS's own warning for both canvases on without a graphics card (the CTO's words after the
 * first gate on the dev machine, 2026-12-17); Relay's card, the canvas dock and CTD OBS Web show
 * the same text. It says the supported camera too, so NO_GPU_SUPPORTED_SETUP is not shown beside it.
 */
export const NO_GPU_BOTH_FORMATS_WARNING = 'Without a graphics card, a 720p camera is the supported setup. Both formats at once also need 24 fps and use most of this server.';

/** GET /api/system/obs [user]; PUT /api/system/obs { enabled } and POST /api/system/obs/restart [admin]. */
export interface ServerObsStatus {
  /** Whether Relay runs it: RELAY_PRO_OBS=1, or the Settings toggle. */
  enabled: boolean;
  /** RELAY_PRO_OBS=1: on whatever the toggle says. */
  forced: boolean;
  /** The Settings toggle as saved. */
  setting: boolean;
  state: ServerObsState;
  /** New processes since Relay started: an admin's restarts plus `crashes`. */
  restarts: number;
  /** How often CTD OBS ended badly: it exited by itself, hung and was killed, or crashed while being stopped. */
  crashes: number;
  /** Why it isn't running when it should; null otherwise. Plain words, no addresses or keys. */
  problem: string | null;
  since: string;
  health: ServerObsHealth | null;
  /** The profile whose landscape and vertical inputs CTD OBS sends to. */
  profileId: string;
  /**
   * Present only while Relay makes that profile's Vertical input from its Landscape one: CTD OBS
   * reports software rendering with its vertical canvas off, and the vertical input is linked to it.
   */
  verticalFromLandscape?: VerticalFromLandscape;
  /** Present only while Relay has noticed something about the recording: it stands still, or a stop has not ended it. */
  recordTrouble?: RecordTrouble;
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

/**
 * The Video chip in the header (docs/relay-pro/ONE-APP.md): one of five words, for everyone, on
 * every page. Relay's web UI works it out from the status it reads; the Studio's pages get it
 * with GET /api/pro/status (shared/shell.ts), worked out here too, so both say one word.
 * Null while video is switched off: there is nothing to say then.
 */
export interface VideoChipUi {
  label: 'Running' | 'Starting' | 'Restarting' | 'Stopped' | 'Problem';
  tone: 'success' | 'warn' | 'neutral' | 'danger';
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
