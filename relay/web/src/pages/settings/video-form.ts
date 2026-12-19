// Settings › Video (Relay Max): the form's own logic, apart from the page so it can be tested. What
// the fields hold, which values are refused before anything is sent, what changed against the
// engine's settings (only that is sent), and why a change can't be saved while a show is on.

import {
  VIDEO_BITRATE_MAX,
  VIDEO_BITRATE_MIN,
  VIDEO_CHANNELS,
  VIDEO_SIZE_MAX,
  VIDEO_SIZE_MIN,
  VIDEO_X264_PRESETS,
  videoGroupStopWords,
  type VideoGroup,
  type VideoSettings,
  type VideoSettingsChange,
} from '@shared/video-settings';
import type { SelectOption } from '../../components/Select';

export interface VideoForm {
  baseWidth: string;
  baseHeight: string;
  outputWidth: string;
  outputHeight: string;
  /** "num/den", e.g. "30/1" or "30000/1001". */
  fps: string;
  bitrateKbps: string;
  preset: string;
  sampleRate: string;
  channels: string;
  /** The recording's format and quality, as the engine's own values ('' where it has none). */
  recFormat: string;
  recQuality: string;
  verticalWidth: string;
  verticalHeight: string;
}

/** The frame rates offered, with the names people know them by. */
export const FPS_CHOICES: readonly { num: number; den: number; label: string }[] = [
  { num: 24000, den: 1001, label: '23.976 fps' },
  { num: 24, den: 1, label: '24 fps' },
  { num: 25, den: 1, label: '25 fps' },
  { num: 30000, den: 1001, label: '29.97 fps' },
  { num: 30, den: 1, label: '30 fps' },
  { num: 50, den: 1, label: '50 fps' },
  { num: 60000, den: 1001, label: '59.94 fps' },
  { num: 60, den: 1, label: '60 fps' },
];

export const fpsKey = (num: number, den: number): string => `${num}/${den}`;

/** "30 fps", "29.97 fps"; a rate that is not in the list is said as it is. */
export function fpsLabel(num: number, den: number): string {
  const known = FPS_CHOICES.find((c) => c.num === num && c.den === den);
  if (known) return known.label;
  const fps = num / den;
  return `${Number.isInteger(fps) ? fps : Number(fps.toFixed(3))} fps`;
}

/** The list, with the engine's own rate added when it is one the list doesn't have. */
export function fpsOptions(current: Pick<VideoSettings['video'], 'fpsNum' | 'fpsDen'>): SelectOption[] {
  const options = FPS_CHOICES.map((c) => ({ value: fpsKey(c.num, c.den), label: c.label }));
  const key = fpsKey(current.fpsNum, current.fpsDen);
  return options.some((o) => o.value === key) ? options : [{ value: key, label: fpsLabel(current.fpsNum, current.fpsDen) }, ...options];
}

export const PRESET_OPTIONS: SelectOption[] = VIDEO_X264_PRESETS.map((p) => ({ value: p, label: p }));
export const SAMPLE_RATE_OPTIONS: SelectOption[] = [
  { value: '44100', label: '44.1 kHz' },
  { value: '48000', label: '48 kHz' },
];
export const CHANNEL_OPTIONS: SelectOption[] = VIDEO_CHANNELS.map((c) => ({ value: String(c.channels), label: c.label }));

/** With the engine's own value added when the list doesn't have it (it is never dropped from the page). */
export function withCurrent(options: readonly SelectOption[], value: string, label: (v: string) => string = (v) => v): SelectOption[] {
  return value === '' || options.some((o) => o.value === value) ? [...options] : [{ value, label: label(value) }, ...options];
}

/** The encoder's name for a person. */
export function encoderName(id: string | null): string {
  if (!id) return 'Unknown';
  if (id === 'x264' || id === 'obs_x264') return 'x264 (software, H.264)';
  return id;
}

const text = (n: number | null): string => (n === null ? '' : String(n));

export function videoForm(s: VideoSettings): VideoForm {
  return {
    baseWidth: text(s.video.baseWidth),
    baseHeight: text(s.video.baseHeight),
    outputWidth: text(s.video.outputWidth),
    outputHeight: text(s.video.outputHeight),
    fps: fpsKey(s.video.fpsNum, s.video.fpsDen),
    bitrateKbps: text(s.encoder.bitrateKbps),
    preset: s.encoder.preset ?? '',
    sampleRate: text(s.audio.sampleRate),
    channels: text(s.audio.channels),
    recFormat: s.recording?.format ?? '',
    recQuality: s.recording?.quality ?? '',
    verticalWidth: text(s.vertical?.width ?? null),
    verticalHeight: text(s.vertical?.height ?? null),
  };
}

/** Digits only, as the size and bitrate fields take them. */
export const digits = (v: string, max = 5): string => v.replace(/[^\d]/g, '').slice(0, max);

const whole = (v: string): number | null => (/^\d+$/.test(v) ? Number(v) : null);
const inRange = (v: string, lo: number, hi: number): boolean => {
  const n = whole(v);
  return n !== null && n >= lo && n <= hi;
};

export type VideoFormErrors = Partial<Record<keyof VideoForm, string>>;

const SIZE_ERROR = `A whole number from ${VIDEO_SIZE_MIN} to ${VIDEO_SIZE_MAX}.`;

/** What is wrong with the fields that differ from the engine's settings (an untouched field is never an error). */
export function videoFormErrors(form: VideoForm, s: VideoSettings): VideoFormErrors {
  const was = videoForm(s);
  const errors: VideoFormErrors = {};
  const sizes: (keyof VideoForm)[] = ['baseWidth', 'baseHeight', 'outputWidth', 'outputHeight', 'verticalWidth', 'verticalHeight'];
  for (const k of sizes) if (form[k] !== was[k] && !inRange(form[k], VIDEO_SIZE_MIN, VIDEO_SIZE_MAX)) errors[k] = SIZE_ERROR;
  if (form.bitrateKbps !== was.bitrateKbps && !inRange(form.bitrateKbps, VIDEO_BITRATE_MIN, VIDEO_BITRATE_MAX)) errors.bitrateKbps = `A whole number from ${VIDEO_BITRATE_MIN} to ${VIDEO_BITRATE_MAX} kbps.`;
  return errors;
}

/**
 * What differs from the engine's settings, as the change to send, and the groups it touches. A size
 * is sent as its two numbers, a frame rate as its two. Assumes the fields passed videoFormErrors.
 */
export function videoChange(form: VideoForm, s: VideoSettings): { change: VideoSettingsChange; groups: VideoGroup[] } {
  const was = videoForm(s);
  const change: VideoSettingsChange = {};
  const groups: VideoGroup[] = [];
  const video: NonNullable<VideoSettingsChange['video']> = {};
  if (form.baseWidth !== was.baseWidth || form.baseHeight !== was.baseHeight) Object.assign(video, { baseWidth: Number(form.baseWidth), baseHeight: Number(form.baseHeight) });
  if (form.outputWidth !== was.outputWidth || form.outputHeight !== was.outputHeight) Object.assign(video, { outputWidth: Number(form.outputWidth), outputHeight: Number(form.outputHeight) });
  if (form.fps !== was.fps) {
    const [num, den] = form.fps.split('/').map(Number);
    if (num && den) Object.assign(video, { fpsNum: num, fpsDen: den });
  }
  if (Object.keys(video).length > 0) {
    change.video = video;
    groups.push('video');
  }
  const encoder: NonNullable<VideoSettingsChange['encoder']> = {};
  if (form.bitrateKbps !== was.bitrateKbps) encoder.bitrateKbps = Number(form.bitrateKbps);
  if (form.preset !== was.preset && form.preset !== '') encoder.preset = form.preset;
  if (Object.keys(encoder).length > 0) {
    change.encoder = encoder;
    groups.push('encoder');
  }
  const audio: NonNullable<VideoSettingsChange['audio']> = {};
  if (form.sampleRate !== was.sampleRate) audio.sampleRate = Number(form.sampleRate);
  if (form.channels !== was.channels) audio.channels = Number(form.channels);
  if (Object.keys(audio).length > 0) {
    change.audio = audio;
    groups.push('audio');
  }
  const recording: NonNullable<VideoSettingsChange['recording']> = {};
  if (s.recording && form.recFormat !== was.recFormat && form.recFormat !== '') recording.format = form.recFormat;
  if (s.recording && form.recQuality !== was.recQuality && form.recQuality !== '') recording.quality = form.recQuality;
  if (Object.keys(recording).length > 0) {
    change.recording = recording;
    groups.push('recording');
  }
  if (s.vertical && (form.verticalWidth !== was.verticalWidth || form.verticalHeight !== was.verticalHeight)) {
    change.vertical = { width: Number(form.verticalWidth), height: Number(form.verticalHeight) };
    groups.push('verticalSize');
  }
  return { change, groups };
}

/**
 * Why these changes can't be saved right now, one sentence for each group that needs the show, the
 * vertical or the recording stopped first. Empty: they can be saved. Relay never stops anything for it.
 */
export function stopNeeded(groups: readonly VideoGroup[], s: VideoSettings, sending: VideoSettings['sending']): string[] {
  return groups.flatMap((g) => videoGroupStopWords(g, s, sending) ?? []);
}

/** What can't be changed at all right now, because a show is on or a recording runs (said once, above the form). */
export function lockedNote(s: VideoSettings, sending: VideoSettings['sending']): string | null {
  const live = sending.landscape || sending.vertical;
  const recording = sending.recording && s.recording !== null;
  if (!live && !sending.recording) return null;
  if (!live) return `A recording is running. The picture${recording ? ', the encoder and the recording’s format and quality' : ' and the encoder'} can be changed once it is stopped; nothing here stops it.`;
  const what = sending.landscape && sending.vertical ? 'The landscape and the vertical are' : sending.landscape ? 'The landscape is' : 'The vertical is';
  const show = `${what} being sent. The picture, the encoder and the sound can be changed once the show is stopped; nothing here stops it.`;
  return recording ? `${show} A recording is running too: its format and quality can be changed once it is stopped.` : show;
}
