// Relay Max: what a source of the video engine is called on the Studio's page. A person gave a
// camera, an overlay and a file their names; the engine has names and kinds of its own ("… (Relay)",
// "ctd_relay_feed_source") that nobody should read.

import type { DeskItemKind } from '../../../shared/desk.js';
import { OVERLAY_SOURCE_KIND, VIDEO_OVERLAY_MARK } from '../../../shared/video-overlays.js';

/** The engine's source for a feed of Relay's. Its `feed` setting says which. */
export const FEED_SOURCE = 'ctd_relay_feed_source';
export const BROWSER_SOURCE = 'browser_source';
export const IMAGE_SOURCE = 'image_source';
export const MEDIA_SOURCE = 'ffmpeg_source';
export const TEXT_SOURCE = 'text_ft2_source_v2';
export const COLOUR_SOURCE = 'color_source_v3';

/** The setting Relay writes on a picture, clip or music it added: the asset's id (as VIDEO_OVERLAY_MARK does for an overlay). */
export const DESK_ASSET_MARK = 'relay_asset_id';

/** The kinds whose settings say something about their name; nothing else of a source is ever read. */
export const NAMED_BY_SETTINGS: ReadonlySet<string> = new Set([FEED_SOURCE, BROWSER_SOURCE, IMAGE_SOURCE, MEDIA_SOURCE]);

export interface EngineSource {
  /** The engine's own name for it. */
  name: string;
  /** Its input kind without a version; null for a scene or a group. */
  kind: string | null;
  settings: Record<string, unknown>;
}

export interface Described {
  name: string;
  kind: DeskItemKind;
  type: string;
  /** The Extra feed it shows, when it is a camera that shows one. */
  slot: string | null;
}

/** The Extra feed a camera source shows, or null (another feed, or none chosen yet). */
export function slotOfFeed(settings: Record<string, unknown>): string | null {
  const m = /^guest\/([a-z0-9]{10})$/.exec(typeof settings.feed === 'string' ? settings.feed : '');
  return m ? m[1]! : null;
}

/** Whether an address is an overlay's page. Only its path is looked at, and nothing of it is kept. */
export function isOverlayPage(url: unknown): boolean {
  if (typeof url !== 'string') return false;
  try {
    return new URL(url).pathname.startsWith('/o/');
  } catch {
    return false;
  }
}

/** A source's own name, unless it is one the engine made up: then `fallback`. */
function ownName(name: string, fallback: string): string {
  const said = name.replace(/\s*\(Relay\)$/i, '').trim();
  return !said || /^ctd\b|\bctd_|relay feed|_source\b/i.test(said) ? fallback : said;
}

const TYPES: Record<string, { kind: DeskItemKind; type: string }> = {
  [FEED_SOURCE]: { kind: 'camera', type: 'Camera' },
  ctd_live_source: { kind: 'camera', type: 'Camera' },
  v4l2_input: { kind: 'camera', type: 'Camera on the server' },
  [IMAGE_SOURCE]: { kind: 'media', type: 'Picture' },
  slideshow: { kind: 'media', type: 'Pictures' },
  [MEDIA_SOURCE]: { kind: 'media', type: 'Clip or music' },
  [BROWSER_SOURCE]: { kind: 'other', type: 'Web page' },
  [OVERLAY_SOURCE_KIND]: { kind: 'overlay', type: 'Overlay' },
  text_ft2_source: { kind: 'other', type: 'Text' },
  color_source: { kind: 'other', type: 'Colour' },
  ctd_live_audio_source: { kind: 'other', type: 'Sound' },
  alsa_input_capture: { kind: 'other', type: 'Sound' },
  pulse_input_capture: { kind: 'other', type: 'Sound' },
  pulse_output_capture: { kind: 'other', type: 'Sound' },
  xshm_input: { kind: 'other', type: 'Screen' },
};

/** `cameraName`: the name a person gave the Extra feed with this slot, or null when it is gone. */
export function describeSource(source: EngineSource, cameraName: (slot: string) => string | null): Described {
  if (source.kind === null) return { name: source.name, kind: 'other', type: 'Scene or group', slot: null };
  const { kind, type } = TYPES[source.kind] ?? TYPES[source.kind.replace(/_v\d+$/, '')] ?? { kind: 'other' as const, type: 'Other' };
  if (source.kind === FEED_SOURCE) {
    const slot = slotOfFeed(source.settings);
    const label = typeof source.settings.feed_label === 'string' ? source.settings.feed_label.trim() : '';
    return { name: (slot && cameraName(slot)) || label || ownName(source.name, 'Camera'), kind, type, slot };
  }
  if (source.kind === OVERLAY_SOURCE_KIND || (source.kind === BROWSER_SOURCE && (typeof source.settings[VIDEO_OVERLAY_MARK] === 'string' || isOverlayPage(source.settings.url)))) {
    return { name: ownName(source.name.replace(/^Overlay:\s*/, ''), 'Overlay'), kind: 'overlay', type: 'Overlay', slot: null };
  }
  // A file Relay added is called what the person called it in the Library, whatever that is.
  if (typeof source.settings[DESK_ASSET_MARK] === 'string') return { name: source.name, kind, type, slot: null };
  return { name: ownName(source.name, type), kind, type, slot: null };
}
