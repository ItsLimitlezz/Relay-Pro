// Relay Max, Settings › Video: what the video engine says of its picture, encoder, sound, recording
// and vertical canvas, and what a person can change. The engine holds all of it (its own call
// `GET`/`PUT /api/video`, loopback only, docs/relay-pro/MAX-INTEGRATION.md); Relay passes it through
// `GET`/`PUT /api/system/video` for an admin and keeps nothing.
//
// The engine never stops a show or a recording to apply a change, and neither does Relay: a change
// that needs one stopped is refused (409) with the reason in words, and nothing changes.

import { VIDEO } from './words.js';

/**
 * An engine from before it had these settings (its own call answers 404): the server's 503 says
 * this, and the page says it as a fact with what comes next, not as a read that failed.
 */
export const VIDEO_SETTINGS_TOO_OLD = `This version of ${VIDEO} has no settings to read here.`;
export const VIDEO_SETTINGS_LATER = `They can be changed here once ${VIDEO} is updated.`;

/** The parts of the settings that change together, as the engine names them. */
export const VIDEO_GROUPS = ['video', 'encoder', 'audio', 'recording', 'verticalSize', 'verticalEnabled'] as const;
export type VideoGroup = (typeof VIDEO_GROUPS)[number];

/**
 * What a group needs before it can change: `stop` (nothing being sent and no recording running; the
 * sound, which is `restart`, does not wait for a recording), `stop-vertical` (the
 * vertical not being sent), `stop-recording` (no recording running), `restart` (saved now, applies
 * after Restart video) or `none`.
 */
export type VideoResetNeed = 'stop' | 'stop-vertical' | 'stop-recording' | 'restart' | 'none';

/** One choice of a list the engine gives: the value to send, and its name for a person. */
export interface VideoChoice {
  value: string;
  label: string;
}

export interface VideoSettings {
  video: { baseWidth: number; baseHeight: number; outputWidth: number; outputHeight: number; fpsNum: number; fpsDen: number };
  encoder: {
    /** `advanced`: the encoder is set up elsewhere and is read-only here. */
    mode: 'simple' | 'advanced';
    id: string | null;
    bitrateKbps: number | null;
    preset: string | null;
    keyframeSec: number | null;
  };
  audio: { sampleRate: number; channels: number };
  /** null: this engine has no vertical canvas. `warning`: the engine's own words for a server that draws without a graphics card ('' when none). */
  vertical: { enabled: boolean; warning: string; width: number | null; height: number | null } | null;
  /**
   * What the next recording is written as. `quality` is null where the profile uses Advanced output
   * (it is set up elsewhere; `qualities` is then empty). The choices and their names are the engine's.
   * null: an engine from before it had recording settings.
   */
  recording: { format: string; quality: string | null; formats: VideoChoice[]; qualities: VideoChoice[] } | null;
  /** What is being sent or recorded right now: what decides whether a change can be saved. */
  sending: { landscape: boolean; vertical: boolean; recording: boolean };
  resetNeeded: Record<VideoGroup, VideoResetNeed>;
}

/** Any part of the settings (`PUT /api/system/video`). A size is its two numbers together, a frame rate too. */
export interface VideoSettingsChange {
  video?: { baseWidth?: number; baseHeight?: number; outputWidth?: number; outputHeight?: number; fpsNum?: number; fpsDen?: number };
  encoder?: { bitrateKbps?: number; preset?: string };
  audio?: { sampleRate?: number; channels?: number };
  /** One of the engine's own values (VideoSettings.recording.formats / qualities). */
  recording?: { format?: string; quality?: string };
  vertical?: { enabled?: boolean; width?: number; height?: number };
  /** The person was asked and said yes (VERTICAL_OFF_CONFIRM_CODE). Never sent to the engine. */
  confirm?: boolean;
}

/**
 * Turning the vertical canvas off while the vertical is being sent ends the vertical picture of the
 * show. The engine needs no stop for it, so Relay asks: without `confirm: true` the route answers
 * 409 with this code and this question, whatever the page knew when the switch was pressed.
 */
export const VERTICAL_OFF_CONFIRM_CODE = 'confirm_required';
export const VERTICAL_OFF_QUESTION = 'The vertical is being sent. Turning the vertical canvas off ends the vertical picture of the show. Turn it off?';
/** The same question where Relay could not find out what is being sent: it asks, it does not assume. */
export const VERTICAL_OFF_UNKNOWN_QUESTION = 'Relay couldn’t check whether the vertical is being sent right now. If it is, turning the vertical canvas off ends the vertical picture of the show. Turn it off?';

/** 200 from `PUT /api/system/video`. */
export interface VideoSettingsSaved {
  /** The groups that changed. */
  groups: VideoGroup[];
  /** Saved, but it applies after Restart video (the sound). */
  restartNeeded: boolean;
  /** The settings as they are now (null when they could not be read back). */
  settings: VideoSettings | null;
}

/**
 * Why a group can't be saved while something is being sent, in the engine's own sentences (its 409
 * says the same): Relay shows them before Save, so the reason is on the page before anything is tried.
 */
export const VIDEO_STOP_WORDS: Record<Exclude<VideoGroup, 'verticalEnabled'>, string> = {
  video: 'Stop the show to change the picture size or frame rate.',
  encoder: 'Stop the show to change the encoder or bitrate.',
  audio: 'Stop the show to change the audio. It applies after Restart video.',
  verticalSize: 'Stop the vertical to change its size.',
  recording: 'Stop the recording to change its format or quality.',
};
/**
 * The picture and the encoder while only a recording runs: the engine can't reset its video under any
 * output, and a recording can share the stream's encoder ("Same as stream").
 */
export const VIDEO_STOP_RECORDING_WORDS = {
  video: 'Stop the recording to change the picture size or frame rate.',
  encoder: 'Stop the recording to change the encoder or bitrate.',
} as const;

/**
 * Why a change to `group` would be refused now, in the engine's sentence; null when it would not be.
 * `restart` counts with `stop`: the engine saves the sound only while nothing is sent, and it
 * applies after Restart video. The picture and the encoder also wait for a recording to end.
 */
export function videoGroupStopWords(group: VideoGroup, settings: Pick<VideoSettings, 'resetNeeded'>, sending: VideoSettings['sending']): string | null {
  const need = settings.resetNeeded[group];
  if (need === 'none' || group === 'verticalEnabled') return null;
  if (need === 'stop-vertical') return sending.vertical ? VIDEO_STOP_WORDS[group] : null;
  if (need === 'stop-recording') return sending.recording ? VIDEO_STOP_WORDS[group] : null;
  if (sending.landscape || sending.vertical) return VIDEO_STOP_WORDS[group];
  return sending.recording && (group === 'video' || group === 'encoder') ? VIDEO_STOP_RECORDING_WORDS[group] : null;
}

/** Whether a change to `group` would be refused now. */
export function videoGroupBlocked(group: VideoGroup, settings: Pick<VideoSettings, 'resetNeeded'>, sending: VideoSettings['sending']): boolean {
  return videoGroupStopWords(group, settings, sending) !== null;
}

/** What the x264 preset can be, fastest first (the engine's own list). */
export const VIDEO_X264_PRESETS = ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow'] as const;
export const VIDEO_SAMPLE_RATES = [44100, 48000] as const;
/** Channel counts the engine takes, with the names a person knows them by. */
export const VIDEO_CHANNELS: readonly { channels: number; label: string }[] = [
  { channels: 1, label: 'Mono' },
  { channels: 2, label: 'Stereo' },
  { channels: 3, label: '2.1' },
  { channels: 4, label: '4.0' },
  { channels: 5, label: '4.1' },
  { channels: 6, label: '5.1' },
  { channels: 8, label: '7.1' },
];
export const VIDEO_SIZE_MIN = 64;
export const VIDEO_SIZE_MAX = 8192;
export const VIDEO_BITRATE_MIN = 300;
export const VIDEO_BITRATE_MAX = 50000;
export const VIDEO_FPS_MAX = 240;

const obj = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const whole = (v: unknown, lo: number, hi: number): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : null);
const words = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, max) : null);
const NEEDS: readonly VideoResetNeed[] = ['stop', 'stop-vertical', 'stop-recording', 'restart', 'none'];
/** A list of choices as the engine gives it: `{value, label}` pairs, both short words; anything else is left out. */
function choices(raw: unknown): VideoChoice[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 32).flatMap((c) => {
    const value = words(obj(c)?.value, 32);
    return value ? [{ value, label: words(obj(c)?.label, 80) ?? value }] : [];
  });
}
/** What each group needs when the engine doesn't say: the careful answer, so a change is warned about rather than waved through. */
const NEED_DEFAULT: Record<VideoGroup, VideoResetNeed> = { video: 'stop', encoder: 'stop', audio: 'restart', recording: 'stop-recording', verticalSize: 'stop-vertical', verticalEnabled: 'none' };

/**
 * The engine's answer, read field by field: only what is listed above gets through, and an answer
 * without a usable picture size and frame rate is not one (null).
 */
export function readVideoSettings(raw: unknown): VideoSettings | null {
  const o = obj(raw);
  const v = obj(o?.video);
  if (!o || !v) return null;
  const video = {
    baseWidth: whole(v.baseWidth, 1, 65535),
    baseHeight: whole(v.baseHeight, 1, 65535),
    outputWidth: whole(v.outputWidth, 1, 65535),
    outputHeight: whole(v.outputHeight, 1, 65535),
    fpsNum: whole(v.fpsNum, 1, 1_000_000),
    fpsDen: whole(v.fpsDen, 1, 1_000_000),
  };
  if (Object.values(video).some((n) => n === null)) return null;
  const e = obj(o.encoder) ?? {};
  const a = obj(o.audio) ?? {};
  const vert = obj(o.vertical);
  const s = obj(o.sending) ?? {};
  const rec = obj(o.recording);
  const format = words(rec?.format, 32);
  const quality = words(rec?.quality, 32);
  const r = obj(o.resetNeeded) ?? {};
  const need = (g: VideoGroup): VideoResetNeed => (NEEDS.includes(r[g] as VideoResetNeed) ? (r[g] as VideoResetNeed) : NEED_DEFAULT[g]);
  return {
    video: video as VideoSettings['video'],
    encoder: {
      mode: e.mode === 'advanced' ? 'advanced' : 'simple',
      id: words(e.id, 64),
      bitrateKbps: whole(e.bitrateKbps, 1, 10_000_000),
      preset: words(e.preset, 64),
      keyframeSec: typeof e.keyframeSec === 'number' && Number.isFinite(e.keyframeSec) && e.keyframeSec > 0 ? e.keyframeSec : null,
    },
    audio: { sampleRate: whole(a.sampleRate, 1, 1_000_000) ?? 48000, channels: whole(a.channels, 1, 64) ?? 2 },
    vertical: vert ? { enabled: vert.enabled !== false, warning: words(vert.warning, 600) ?? '', width: whole(vert.width, 1, 65535), height: whole(vert.height, 1, 65535) } : null,
    recording: rec && format ? { format, quality, formats: choices(rec.formats), qualities: quality ? choices(rec.qualities) : [] } : null,
    sending: { landscape: s.landscape === true, vertical: s.vertical === true, recording: s.recording === true },
    resetNeeded: { video: need('video'), encoder: need('encoder'), audio: need('audio'), recording: need('recording'), verticalSize: need('verticalSize'), verticalEnabled: need('verticalEnabled') },
  };
}

/**
 * Whether the vertical is being sent, from the engine's answer as it came: null when the answer does
 * not say (no `sending.vertical` that is true or false). For the one check that must not guess.
 */
export function readSendingVertical(raw: unknown): boolean | null {
  const v = obj(obj(raw)?.sending)?.vertical;
  return typeof v === 'boolean' ? v : null;
}

/** The groups named in an engine answer (`groups` of a 200 or a 409), known names only. */
export function readVideoGroups(raw: unknown): VideoGroup[] {
  return Array.isArray(raw) ? VIDEO_GROUPS.filter((g) => raw.includes(g)) : [];
}
