// The first-start guide's own state: which step is on screen and what was chosen so far
// (docs/relay-pro/ONE-SCREEN.md). Pure: FirstStartPage draws it.

import { GUEST_NAME_MAX, type GuestFeed, type GuestFeedList } from '@shared/guest-feeds';

export const STEPS = ['template', 'camera', 'destination', 'done'] as const;
export type Step = (typeof STEPS)[number];
export const STEP_LABEL: Record<Step, string> = { template: 'Look', camera: 'Camera', destination: 'Where it goes', done: 'Ready' };

export interface Chosen {
  /** What an overlay is made from; null: none. */
  template: { id: string; name: string } | null;
  /** The feed that is the camera; null: later. */
  camera: { slot: string; name: string } | null;
  /** Destinations added in the guide, by name. */
  destinations: string[];
}
export interface Guide {
  step: Step;
  chosen: Chosen;
}
export const GUIDE_START: Guide = { step: 'template', chosen: { template: null, camera: null, destinations: [] } };

export type GuideAction =
  | { type: 'template'; template: Chosen['template'] }
  | { type: 'camera'; camera: Chosen['camera'] }
  | { type: 'destination'; name: string }
  | { type: 'next' }
  | { type: 'back' };

export function guideReducer(g: Guide, a: GuideAction): Guide {
  const at = STEPS.indexOf(g.step);
  switch (a.type) {
    case 'template':
      return { ...g, chosen: { ...g.chosen, template: a.template } };
    case 'camera':
      return { ...g, chosen: { ...g.chosen, camera: a.camera } };
    case 'destination':
      return { ...g, chosen: { ...g.chosen, destinations: [...g.chosen.destinations, a.name] } };
    case 'next':
      return { ...g, step: STEPS[Math.min(at + 1, STEPS.length - 1)]! };
    case 'back':
      return { ...g, step: STEPS[Math.max(at - 1, 0)]! };
  }
}

/** The name for a camera left without one: the first "Camera N" that is free. */
export function nextCameraName(feeds: readonly Pick<GuestFeed, 'name'>[]): string {
  const taken = new Set(feeds.map((f) => f.name.toLowerCase()));
  let n = 1;
  while (taken.has(`camera ${n}`)) n++;
  return `Camera ${n}`;
}

export function cameraName(typed: string, feeds: readonly Pick<GuestFeed, 'name'>[]): string {
  return typed.replace(/\s+/g, ' ').trim().slice(0, GUEST_NAME_MAX) || nextCameraName(feeds);
}

export type CameraWait = 'waiting' | 'connected' | 'no-key' | 'gone';

/** Where the chosen camera is: `gone` when it was removed meanwhile. */
export function cameraWait(list: Pick<GuestFeedList, 'guestFeeds'>, slot: string): CameraWait {
  const feed = list.guestFeeds.find((f) => f.slot === slot);
  if (!feed) return 'gone';
  if (feed.key === 'revoked') return 'no-key';
  return feed.online ? 'connected' : 'waiting';
}

/** Whether another camera can be added; `off`: this server takes none at all. */
export function cameraRoom(list: Pick<GuestFeedList, 'guestFeeds' | 'maxSlots'>): 'off' | 'full' | 'room' {
  if (list.maxSlots === 0) return 'off';
  return list.guestFeeds.length >= list.maxSlots ? 'full' : 'room';
}

/** What the last step says will be there, in the order of the steps. */
export function summary({ template, camera, destinations }: Chosen): { label: string; text: string }[] {
  return [
    { label: 'Overlay', text: template ? `One overlay from "${template.name}", on top of the picture` : 'None for now. Add one from the Overlays list in the Studio.' },
    { label: 'Camera', text: camera ? `"${camera.name}", in your first scene` : 'None for now. Add one in the Studio.' },
    { label: 'Going to', text: destinations.length > 0 ? destinations.join(', ') : 'Nowhere new. Add a destination before you go live.' },
  ];
}
