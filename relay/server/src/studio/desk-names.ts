// Relay Max: what a source of the video engine is called on the Studio's page. A person gave a
// camera, an overlay and a file their names; the engine has names and kinds of its own ("… (Relay)",
// "ctd_relay_feed_source") that nobody should read. The words are shared/source-names.ts's; here is
// what a source's settings add to them.

import type { DeskItemKind } from '../../../shared/desk.js';
import { plainSourceName, RELAY_CAMERA_KIND, sourceGroup, sourceKindLabel } from '../../../shared/source-names.js';
import { OVERLAY_SOURCE_KIND, VIDEO_OVERLAY_MARK } from '../../../shared/video-overlays.js';

/** The engine's source for a feed of Relay's. Its `feed` setting says which. */
export const FEED_SOURCE = RELAY_CAMERA_KIND;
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

/** `cameraName`: the name a person gave the Extra feed with this slot, or null when it is gone. */
export function describeSource(source: EngineSource, cameraName: (slot: string) => string | null): Described {
  const { kind, name, settings } = source;
  if (kind === null) return { name, kind: 'other', type: 'Scene or group', slot: null };
  // The engine's own Overlay source (docs/relay-pro/OBS.md): an overlay by its kind alone.
  if (kind === OVERLAY_SOURCE_KIND) {
    const said = name.replace(/^Overlay:\s*/, '').trim();
    // A name the engine made up (its kind, with or without a number) is not one a person chose.
    const made = !said || /^ctd\b|\bctd_|_source\b/i.test(said);
    return { name: made ? 'Overlay' : said, kind: 'overlay', type: 'Overlay', slot: null };
  }
  if (kind === BROWSER_SOURCE && (typeof settings[VIDEO_OVERLAY_MARK] === 'string' || isOverlayPage(settings.url))) {
    const said = plainSourceName({ name, kind });
    const type = sourceKindLabel(kind, true);
    return { name: said === sourceKindLabel(kind) ? type : said, kind: 'overlay', type, slot: null };
  }
  const is = { kind: sourceGroup(kind), type: sourceKindLabel(kind) };
  if (kind === FEED_SOURCE) {
    const slot = slotOfFeed(settings);
    const label = typeof settings.feed_label === 'string' ? settings.feed_label : '';
    return { name: plainSourceName({ name, kind, feedName: (slot && cameraName(slot)) || label }), ...is, slot };
  }
  // A file Relay added is called what the person called it in the Library, whatever that is.
  if (typeof settings[DESK_ASSET_MARK] === 'string') return { name, ...is, slot: null };
  return { name: plainSourceName({ name, kind }), ...is, slot: null };
}
