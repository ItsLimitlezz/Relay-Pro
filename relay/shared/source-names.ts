// Relay Max: the plain names of what is in a scene (docs/relay-pro/ONE-SCREEN.md). The video
// engine names its sources by kinds a person never chose ("ctd_relay_feed_source") and gives a new
// one a name made from its kind. A person reads "Camera", "Web page", "Overlay", and a camera by
// the name they gave it. Every place that shows a source asks here, on the server and in the web
// UI. Pure: no engine, no requests.

/** What a source is to a person; the four headings of "+ Add…". */
export type SourceGroup = 'camera' | 'overlay' | 'media' | 'other';

interface KindName {
  label: string;
  group: SourceGroup;
}

/**
 * Every input kind the engine has, by its unversioned name (`color_source_v3` is `color_source`).
 * Those of a desktop engine are here too: a scene set-up brought from one can hold them.
 */
const KINDS: Readonly<Record<string, KindName>> = {
  // Cameras: a feed of Relay's, and a phone or camera app that sends straight to the engine.
  ctd_relay_feed_source: { label: 'Camera', group: 'camera' },
  ctd_live_source: { label: 'Camera', group: 'camera' },
  v4l2_input: { label: 'Camera', group: 'camera' },
  dshow_input: { label: 'Camera', group: 'camera' },
  av_capture_input: { label: 'Camera', group: 'camera' },
  // Sound.
  ctd_live_audio_source: { label: 'Camera sound', group: 'other' },
  alsa_input_capture: { label: 'Microphone', group: 'other' },
  pulse_input_capture: { label: 'Microphone', group: 'other' },
  wasapi_input_capture: { label: 'Microphone', group: 'other' },
  coreaudio_input_capture: { label: 'Microphone', group: 'other' },
  pulse_output_capture: { label: 'Computer sound', group: 'other' },
  wasapi_output_capture: { label: 'Computer sound', group: 'other' },
  coreaudio_output_capture: { label: 'Computer sound', group: 'other' },
  // Pictures, clips and music.
  image_source: { label: 'Picture', group: 'media' },
  slideshow: { label: 'Slideshow', group: 'media' },
  ffmpeg_source: { label: 'Video or music', group: 'media' },
  vlc_source: { label: 'Playlist', group: 'media' },
  // The rest.
  browser_source: { label: 'Web page', group: 'other' },
  text_ft2_source: { label: 'Text', group: 'other' },
  text_gdiplus: { label: 'Text', group: 'other' },
  color_source: { label: 'Colour', group: 'other' },
  xshm_input: { label: 'Screen', group: 'other' },
  monitor_capture: { label: 'Screen', group: 'other' },
  screen_capture: { label: 'Screen', group: 'other' },
  window_capture: { label: 'Window', group: 'other' },
  xcomposite_input: { label: 'Window', group: 'other' },
  game_capture: { label: 'Game', group: 'other' },
  scene: { label: 'Scene', group: 'other' },
  group: { label: 'Group', group: 'other' },
};
const UNKNOWN: KindName = { label: 'Source', group: 'other' };
const OVERLAY: KindName = { label: 'Overlay', group: 'overlay' };

/** The kinds that show a feed of Relay's (their settings say which: `profile`, `feed`). */
export const RELAY_CAMERA_KIND = 'ctd_relay_feed_source';

/** `color_source_v3` → `color_source`. */
export function unversionedKind(kind: string): string {
  return kind.replace(/_v\d+$/, '');
}

const own = (kind: string): KindName | undefined => (Object.hasOwn(KINDS, kind) ? KINDS[kind] : undefined);

function lookUp(kind: string | null | undefined, isOverlay: boolean): KindName {
  if (isOverlay) return OVERLAY;
  if (!kind) return UNKNOWN;
  return own(kind) ?? own(unversionedKind(kind)) ?? UNKNOWN;
}

/** Whether this file has a word for the kind (tests: every kind of the engine has one). */
export function knowsKind(kind: string): boolean {
  return lookUp(kind, false) !== UNKNOWN;
}

/** "Camera", "Web page", "Overlay"…; "Source" for a kind nobody named. Never the kind itself. */
export function sourceKindLabel(kind: string | null | undefined, isOverlay = false): string {
  return lookUp(kind, isOverlay).label;
}

/** Which of the four headings the source goes under. */
export function sourceGroup(kind: string | null | undefined, isOverlay = false): SourceGroup {
  return lookUp(kind, isOverlay).group;
}

/** What the engine and desktop programs call a new source of a kind: nobody chose these. */
const GIVEN_NAMES: ReadonlySet<string> = new Set([
  'browser', 'browser source', 'media source', 'media', 'image', 'image slide show', 'color source', 'colour source', 'color', 'text (freetype 2)', 'text (gdi+)',
  'video capture device', 'video capture device (v4l2)', 'audio input capture', 'audio input capture (pulseaudio)', 'audio output capture', 'audio output capture (pulseaudio)',
  'audio capture device (alsa)', 'display capture', 'display capture (xshm)', 'screen capture (xshm)', 'window capture (xcomposite)', 'ctd live source', 'ctd live audio', 'ctd live', 'ctd relay feed', 'ctd overlay',
]);

const flat = (name: string): string => name.trim().toLowerCase().replace(/[\s_-]+/g, ' ');

/** A name nobody gave: the kind written out ("Ctd Relay Feed Source"), or the engine's own word for it, with or without a number. */
export function isInternalName(name: string, kind?: string | null): boolean {
  const whole = flat(name);
  const said = whole.replace(/ \(?\d+\)?$/, '');
  if (!said || GIVEN_NAMES.has(whole) || GIVEN_NAMES.has(said)) return true;
  const kinds = kind ? [kind, unversionedKind(kind)] : [];
  if (kinds.some((k) => said === flat(k) || said === flat(k.replace(/_(source|input)$/, '')))) return true;
  return Object.keys(KINDS).some((k) => k.includes('_') && said === flat(k));
}

export interface NamedSource {
  /** The source's name in the engine. */
  name: string;
  kind?: string | null;
  /** The name of the overlay it shows, when it is one of the person's overlays. */
  overlayName?: string | null;
  /** The name of the feed it shows as it is now (Relay's Extra feeds), when it is a camera of Relay's. */
  feedName?: string | null;
}

/**
 * The name a person reads. A camera is what its feed is called, an overlay what the overlay is
 * called; anything else keeps the name it was given, and one nobody named is called what it is.
 */
export function plainSourceName(source: NamedSource): string {
  const overlay = source.overlayName?.trim();
  if (overlay) return overlay;
  const feed = source.feedName?.trim();
  if (feed) return feed;
  // What Relay once added to an overlay's name ("Overlay: takeover") and the engine adds to a camera's ("Stage camera (Relay)").
  const added = /^Overlay:\s*(.+)$/.exec(source.name);
  if (added && unversionedKind(source.kind ?? 'browser_source') === 'browser_source') return added[1]!.trim();
  const group = sourceGroup(source.kind);
  const name = group === 'camera' ? source.name.replace(/\s*\((?:Relay|camera)(?: \d+)?\)$/i, '').trim() : source.name.trim();
  return isInternalName(name, source.kind) ? sourceKindLabel(source.kind) : name;
}

/**
 * What an overlay's source is called in the engine: what the overlay is called, so that OBS's own
 * lists, which are narrow, read "text-clock" and not "Overlay…". A name is one source's in the whole
 * engine (the scenes' included): `attempt` 2 and up are the names to try when it is taken. Nothing
 * finds a source by this name (studio/video-overlays.ts: by its mark), so a person may change it.
 */
export function overlaySourceName(overlayName: string, attempt = 1): string {
  if (attempt <= 1) return overlayName;
  return attempt === 2 ? `${overlayName} (overlay)` : `${overlayName} (overlay ${attempt - 1})`;
}
