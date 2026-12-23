// Relay Max: the Studio's overlays as the video engine can take them (docs/relay-pro/OBS.md →
// Overlays in OBS). The wire shapes of
//
//   GET  /api/system/video/overlays            the overlays there are, with their size and their state on air
//   POST /api/system/video/overlays            one made from a template, and put on air
//   GET  /api/system/video/overlays/templates  the templates one can be made from
//   POST /api/system/video/overlays/:id/add    one of them into a scene, as a browser source
//   POST /api/system/video/overlays/:id/show   one of them on air: into the scene that is on Program, and visible there
//   POST /api/system/video/overlays/:id/hide   off air: hidden in that scene, where it stays
//
// for the Studio's right column (web/src/components/desk/DeskSide.tsx), the overlay's own page and
// OBS's own page. No answer here ever holds an overlay's address or its key: Relay's
// server reads those from the overlay half itself and gives them to the engine over loopback.

/** Where the list is; GET /api/pro/shell names it (`videoOverlays.path`) for those who may use it. */
export const VIDEO_OVERLAYS_PATH = '/api/system/video/overlays';

/**
 * The setting Relay writes on every browser source it makes for an overlay: the overlay's id. By it
 * OBS can show the overlay's name in place of an address, and Relay finds the source again
 * (to not add it twice, and to give it the overlay's address again after its key changed).
 */
export const VIDEO_OVERLAY_MARK = 'relay_overlay_id';

/**
 * An overlay in the scene that is on Program:
 * - `on-air`: it is in it and visible;
 * - `hidden`: it is in it, and hidden;
 * - `absent`: it is not in it;
 * - `not-drawing`: it is in it and visible, but only as a source somebody made by hand at another
 *   address than the overlay half's own on this machine. The engine's browser can't be relied on to
 *   draw that one (it may: nobody can tell). Showing the overlay puts one in its place that draws.
 */
export type VideoOverlayOnProgram = 'on-air' | 'hidden' | 'absent' | 'not-drawing';

export interface VideoOverlay {
  /** The overlay's id in the Studio (`ovl_…`). */
  id: string;
  /** Its name (the Studio's slug: "takeover"). */
  name: string;
  /** The size of its landscape canvas, the one the engine is given; null where its template names none. */
  width: number | null;
  height: number | null;
  /** When it last changed. The Studio keeps no such time today, so this is null. */
  updatedAt: string | null;
  /** Its state in the scene that is on Program; null while the engine can't be asked. */
  onProgram: VideoOverlayOnProgram | null;
  /** Why it can't draw at all (its template is gone, or can't run), in words for a person; else null. */
  problem: string | null;
}

export interface VideoOverlaysResponse {
  overlays: VideoOverlay[];
  /** The scene that is on Program; null while the engine can't be asked. */
  scene: string | null;
  /** Why the engine can't be asked ("Video is not running."), in words for a person; else null. */
  videoProblem: string | null;
}

/** `added`: it was not in the scene. `shown`: it was there, hidden. `already`: it was on air. */
export interface VideoOverlayShowResponse {
  result: 'added' | 'shown' | 'already';
  scene: string;
  source: string;
}

/** `already`: it was not visible in the scene, and nothing was changed (`source` is null when it isn't in it). */
export interface VideoOverlayHideResponse {
  result: 'hidden' | 'already';
  scene: string;
  source: string | null;
}

/** A template an overlay can be made from: those the overlay half offers for a new overlay. */
export interface VideoOverlayTemplate {
  id: string;
  name: string;
  description: string;
  /** A picture of it (a path of this origin), or null when it has none. */
  preview: string | null;
}

export interface VideoOverlayTemplatesResponse {
  templates: VideoOverlayTemplate[];
}

/** The body of the POST that makes one: the template, and the name the person gave it. */
export interface VideoOverlayCreateRequest {
  template: string;
  name: string;
  /** The browser's time zone ("America/New_York"): what a clock starts with. */
  timeZone?: string;
}

export interface VideoOverlayCreateResponse {
  overlay: { id: string; name: string };
  /** Where it is on air; null when it was made but could not be put there (`problem` says why). */
  shown: VideoOverlayShowResponse | null;
  problem: string | null;
}

/** The longest name an overlay can have. */
export const VIDEO_OVERLAY_NAME_MAX = 63;

/**
 * The name an overlay gets from what a person typed: the overlay half names its overlays in
 * lower-case letters, digits and dashes ("Lower third" → "lower-third"). '' when nothing is left.
 */
export function videoOverlayName(typed: string): string {
  return typed
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, VIDEO_OVERLAY_NAME_MAX + 1)
    .replace(/^-+/, '')
    .slice(0, VIDEO_OVERLAY_NAME_MAX)
    .replace(/-+$/, '');
}

/** A free name to begin with, from the template's own ("Text clock" → "text-clock", "text-clock-2"). */
export function suggestVideoOverlayName(template: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base = videoOverlayName(template).slice(0, 56).replace(/-+$/, '') || 'overlay';
  if (!used.has(base)) return base;
  let n = 2;
  while (used.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

/** The body of the add: the scene to put it in. Left out: the scene that is on air. */
export interface VideoOverlayAddRequest {
  scene?: string;
}

export interface VideoOverlayAddResponse {
  /** `already`: that scene had this overlay, and nothing was changed. */
  result: 'added' | 'already';
  /** The scene it is in. */
  scene: string;
  /** The source's name in the engine. */
  source: string;
}

// ---- the engine's own Overlay source (docs/relay-pro/OBS.md) ----

/**
 * The engine's own kind of source for an overlay ("Overlay" to a person). Its settings: `overlay_id`;
 * `canvas`, a canvas of it ('' or absent: the first landscape one); `overlay_name`, the engine's own
 * label, which Relay never writes. It has no address: it asks Relay (GET /api/v1/video/overlays).
 */
export const OVERLAY_SOURCE_KIND = 'ctd_overlay_source';

/** One overlay in that answer. The addresses hold its key: for the engine on this server and nobody else. */
export interface VideoOverlayRender {
  id: string;
  name: string;
  /** Why it can't draw, in words for a person; else null. */
  problem: string | null;
  /** In its template's order. */
  canvases: { id: string; width: number | null; height: number | null; url: string }[];
}

export interface VideoOverlaysRenderResponse {
  overlays: VideoOverlayRender[];
}
