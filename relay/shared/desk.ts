// Relay Max: the Studio's left and middle columns (docs/relay-pro/ONE-SCREEN.md): the scenes, what
// is in the chosen one, Preview and Program, the transitions and the sound. The wire shapes of
//
//   GET    /api/system/desk                          DeskState
//   GET    /api/system/desk/levels                   DeskLevels (the meters)
//   GET    /api/system/desk/sources                  DeskSources (what "+ Add…" offers: cameras, media)
//   GET    /api/system/desk/scenes/:id/still.jpg     a scene's picture as it is now
//   POST   /api/system/desk/scenes                   { name }            a new scene
//   PATCH  /api/system/desk/scenes/:id               { name?, to? }      rename it, or move it in the list
//   DELETE /api/system/desk/scenes/:id
//   POST   /api/system/desk/preview                  { scene }           the scene on Preview
//   POST   /api/system/desk/take                     { scene, transition }  that scene to Program
//   POST   /api/system/desk/scenes/:id/items         DeskAdd             something into a scene
//   PATCH  /api/system/desk/scenes/:id/items/:item   { shown?, to? }     show, hide, move in the scene
//   DELETE /api/system/desk/scenes/:id/items/:item
//   PATCH  /api/system/desk/sound/:id                { levelDb?, muted? }
//
// for admins and operators; 404 on a Relay without the engine. Every change answers with the state
// after it. No answer ever holds an address, a path or a key: a source is named, never described
// by its settings. (An overlay is added with POST /api/system/video/overlays/:id/add.)

export const DESK_PATH = '/api/system/desk';

/** How often the page reads the state, and the meters. */
export const DESK_POLL_MS = 1000;
export const DESK_LEVELS_MS = 250;
/** How often a screen's still picture is taken anew. */
export const DESK_STILL_MS = 1000;

export const DESK_NAME_MAX = 80;
export const DESK_TEXT_MAX = 500;
export const DESK_URL_MAX = 2000;
/** The lowest level the meters and the slider show; a slider down there is silence. */
export const DESK_FLOOR_DB = -60;
/** What the engine takes as a level: silence, and its loudest boost. */
export const DESK_LEVEL_MIN_DB = -100;
export const DESK_LEVEL_MAX_DB = 26;

/** What a thing in a scene is, in the words of the "+ Add…" list. */
export type DeskItemKind = 'camera' | 'overlay' | 'media' | 'other';

export interface DeskScene {
  /** Stays the same when the scene is renamed or moved. */
  id: string;
  name: string;
}

export interface DeskItem {
  /** Its number in its scene; stays the same when it is moved. */
  id: number;
  name: string;
  kind: DeskItemKind;
  /** More exactly what it is, for a person: "Camera", "Picture", "Web page". */
  type: string;
  shown: boolean;
  /** A camera's own state; null where Relay can't tell (not one of its feeds). Absent: no camera. */
  online?: boolean | null;
}

export interface DeskSound {
  id: string;
  name: string;
  levelDb: number;
  muted: boolean;
  /** Whether it is in what is on Program now, so whether it can be heard. */
  onAir: boolean;
}

export interface DeskTransition {
  name: string;
  kind: 'cut' | 'fade' | 'other';
}

export interface DeskState {
  /** In the order of the list, top first. */
  scenes: DeskScene[];
  /** The ids of the scenes on the two screens. */
  program: string | null;
  preview: string | null;
  /** What is in the scene on Preview, top (in front) first. */
  items: DeskItem[];
  transitions: DeskTransition[];
  sound: DeskSound[];
  /**
   * True while the engine's own two-screen mode is on (switched on in the Switcher): a change to
   * the scene on Program then shows there the next time it is taken, not at once.
   */
  changesWait: boolean;
}

/** Peak levels in dB since the last moments, by DeskSound.id; one that is silent may be missing. */
export interface DeskLevels {
  levels: Record<string, number>;
}

export interface DeskCamera {
  /** The Extra feed's slot. */
  slot: string;
  name: string;
  online: boolean;
}
export interface DeskMedia {
  /** The asset's id. */
  id: string;
  name: string;
  type: 'image' | 'video' | 'audio';
}
export interface DeskSources {
  cameras: DeskCamera[];
  media: DeskMedia[];
}

export type DeskAdd =
  | { kind: 'camera'; slot: string }
  | { kind: 'media'; asset: string; repeat?: boolean }
  | { kind: 'web'; url: string }
  | { kind: 'text'; text: string }
  | { kind: 'colour'; colour: string };

/** The answer to an add: `already` when the scene had that camera, and nothing was added. */
export interface DeskAdded {
  result: 'added' | 'already';
  name: string;
  state: DeskState;
}
/** The answer to a new scene. */
export interface DeskSceneAdded {
  id: string;
  state: DeskState;
}

/** A name as it is kept: no line breaks, single spaces; null when nothing is left or it is too long. */
export function cleanDeskName(value: string): string | null {
  const name = value.replace(/\s+/g, ' ').trim();
  return name.length > 0 && name.length <= DESK_NAME_MAX && !/[\u0000-\u001f\u007f]/.test(name) ? name : null;
}
