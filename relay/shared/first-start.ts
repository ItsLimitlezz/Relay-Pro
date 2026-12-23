// Relay Max: the first-start guide (docs/relay-pro/ONE-SCREEN.md → The first start). The wire
// shapes of
//
//   GET  /api/system/first-start             [admin]  whether to show it
//   PUT  /api/system/first-start             [admin]  { state: 'done' | 'skipped' }
//   GET  /api/system/first-start/templates   [admin]  what the overlay half offers to start from
//   POST /api/system/first-start/finish      [admin]  the camera and the overlay into the first scene
//
// 404 in Relay Pro. No answer holds an overlay's address or key, or a camera's stream key.

export const FIRST_START_PATH = '/api/system/first-start';

/** `new`: set up with the guide, and nobody has finished or skipped it yet. A server set up before is `done`. */
export type FirstStartState = 'new' | 'done' | 'skipped';

export interface FirstStartResponse {
  state: FirstStartState;
  /** Show it by itself, to an admin who opens Relay Max. */
  show: boolean;
}

export interface FirstStartTemplate {
  id: string;
  name: string;
  description: string;
  /** A picture of it: a same-origin path a signed-in browser can load; null where it has none. */
  preview: string | null;
}
export interface FirstStartTemplatesResponse {
  templates: FirstStartTemplate[];
}

export interface FirstStartFinishRequest {
  profileId: string;
  /** The slot of the Extra feed that is the camera; null: none was added. */
  camera: string | null;
  /** The template to make the overlay from; null: none was chosen. */
  template: string | null;
  /** The browser's time zone ("America/New_York"): what a clock starts with. */
  timeZone?: string;
}
export interface FirstStartFinishResponse {
  state: FirstStartState;
  /** The scene they are in; null when nothing was put into one. */
  scene: string | null;
  /** The camera's name; null when there was none to put in. */
  camera: string | null;
  /** The overlay's name; null when there was none. */
  overlay: string | null;
}
