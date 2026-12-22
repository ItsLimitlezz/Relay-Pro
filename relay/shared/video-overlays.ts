// Relay Max: the Studio's overlays as the video engine can take them (docs/relay-pro/OBS.md →
// Overlays in the Switcher). The wire shapes of
//
//   GET  /api/system/video/overlays            the overlays there are, with their size
//   POST /api/system/video/overlays/:id/add    one of them into a scene, as a browser source
//
// for the overlay's page in the Studio and for the Switcher's own page. No answer here ever holds
// an overlay's address or its key: Relay's server reads those from the Studio itself and gives them
// to the engine over loopback.

/** Where the list is; GET /api/pro/shell names it (`videoOverlays.path`) for those who may use it. */
export const VIDEO_OVERLAYS_PATH = '/api/system/video/overlays';

/**
 * The setting Relay writes on every browser source it makes for an overlay: the overlay's id. By it
 * the Switcher can show the overlay's name in place of an address, and Relay finds the source again
 * (to not add it twice, and to give it the overlay's address again after its key changed).
 */
export const VIDEO_OVERLAY_MARK = 'relay_overlay_id';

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
}

export interface VideoOverlaysResponse {
  overlays: VideoOverlay[];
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
