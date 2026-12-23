// "Add to scene" beside a camera: into the scene on Preview, or the one on Program while there is
// none there. The Studio reads its scenes every second, so the camera is in the list by itself.

import type { DeskAdded, DeskState } from '@shared/desk';
import type { GuestFeed } from '@shared/guest-feeds';
import { api } from '../../../api';

export interface DeskCalls {
  state(): Promise<DeskState>;
  add(scene: string, what: { kind: 'camera'; slot: string }): Promise<DeskAdded>;
}

/** Resolves with what was done, for a person; what went wrong is thrown. */
export async function addCameraToScene(camera: Pick<GuestFeed, 'slot' | 'name'>, desk: DeskCalls = api.desk): Promise<{ result: DeskAdded['result']; text: string }> {
  const { scenes, preview, program, changesWait } = await desk.state();
  const scene = scenes.find((s) => s.id === (preview ?? program));
  if (!scene) throw new Error('There is no scene yet. Make one first.');
  const { result, name } = await desk.add(scene.id, { kind: 'camera', slot: camera.slot });
  if (result === 'already') return { result, text: `"${name}" was in "${scene.name}" already.` };
  return { result, text: `"${name}" is in "${scene.name}"${scene.id === program && !changesWait ? ', which is on Program' : ''}.` };
}
