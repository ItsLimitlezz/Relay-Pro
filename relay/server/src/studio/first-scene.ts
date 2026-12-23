// Relay Max: the camera of the first-start guide, put into the first scene of the video engine
// (docs/relay-pro/ONE-SCREEN.md → The first start), over the loopback client Relay already has
// (studio/obs-ws.ts).
//
// The engine starts with a scene that has one camera in it and no feed chosen for it. That camera
// gets the person's feed and the name they gave it. Where there is no such camera (it was removed,
// or another feed was chosen for it), the camera is added to the scene that is on air, behind what
// is there, as large as the picture. Asked again it changes nothing: a feed that is in a scene
// already stays where it is.
//
// The vertical canvas's scenes are not the engine's to list, and are left alone.

import { isInternalName, RELAY_CAMERA_KIND } from '../../../shared/source-names.js';
import type { Obs } from './obs.js';
import { OBS_STATUS, ObsWsRefused, withObsWs, type ObsAsk } from './obs-ws.js';
import { SceneNotFound } from './video-overlays.js';

export interface FirstCamera {
  profileId: string;
  /** The Extra feed's slot. */
  slot: string;
  /** What the person called it. */
  name: string;
}
export interface FirstScene {
  scene: string;
  /** The camera's name in the engine. */
  source: string;
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObject) : []);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The feed's name in the settings of the engine's camera source. */
export const feedOfSlot = (slot: string): string => `guest/${slot}`;

/** No feed was chosen for this camera: the engine leaves both out of its settings, or keeps its own default for no profile. */
function unfed(settings: Record<string, unknown>): boolean {
  const feed = text(settings.feed);
  return feed === '' || ((feed === 'landscape' || feed === 'vertical') && text(settings.profile) === '');
}

/** Names to try for the camera: its own, and when something else has that name (a scene "Camera 1"), one that says it is the camera. */
function* names(name: string): Generator<string> {
  yield name;
  yield `${name} (camera)`;
  for (let n = 2; n <= 9; n++) yield `${name} (camera ${n})`;
}

/** Runs `use` with the first of the names nothing else in the engine has. */
async function withFreeName<T>(name: string, use: (free: string) => Promise<T>): Promise<{ name: string; result: T }> {
  let refused: unknown;
  for (const candidate of names(name)) {
    try {
      return { name: candidate, result: await use(candidate) };
    } catch (err) {
      if (!(err instanceof ObsWsRefused) || err.code !== OBS_STATUS.alreadyExists) throw err;
      refused = err;
    }
  }
  throw refused;
}

interface Scene {
  name: string;
  /** How requests name it: by its id where the engine gave one (a vertical scene can have the same name). */
  ref: Record<string, unknown>;
  onAir: boolean;
}

async function scenesOf(ask: ObsAsk): Promise<Scene[]> {
  const answer = await ask('GetSceneList');
  const onAir = text(answer.currentProgramSceneName);
  const scenes = list(answer.scenes)
    .filter((s) => text(s.sceneName))
    // The engine counts from the bottom of its list; the first scene is the one with the highest index.
    .sort((a, b) => (Number(b.sceneIndex) || 0) - (Number(a.sceneIndex) || 0))
    .map((s) => ({ name: text(s.sceneName), ref: text(s.sceneUuid) ? { sceneUuid: text(s.sceneUuid) } : { sceneName: text(s.sceneName) }, onAir: text(s.sceneName) === onAir }));
  // The scene on air first: of two that would do, it is the one the person will see.
  return [...scenes.filter((s) => s.onAir), ...scenes.filter((s) => !s.onAir)];
}

/** Puts the camera into the first scene; resolves with that scene and the camera's name there. */
export function putCameraInFirstScene(obs: Obs, camera: FirstCamera): Promise<FirstScene> {
  const feed = feedOfSlot(camera.slot);
  const chosen = { profile: camera.profileId, feed, feed_label: camera.name };
  return withObsWs(obs, async (ask) => {
    const scenes = await scenesOf(ask);
    if (scenes.length === 0) throw new SceneNotFound();
    const cameras: { name: string; settings: Record<string, unknown> }[] = [];
    for (const input of list((await ask('GetInputList')).inputs)) {
      const name = text(input.inputName);
      if (!name || (input.inputKind !== RELAY_CAMERA_KIND && input.unversionedInputKind !== RELAY_CAMERA_KIND)) continue;
      const { inputSettings } = await ask('GetInputSettings', { inputName: name });
      cameras.push({ name, settings: isObject(inputSettings) ? inputSettings : {} });
    }
    const items = new Map<Scene, Record<string, unknown>[]>();
    if (cameras.length > 0) for (const scene of scenes) items.set(scene, list((await ask('GetSceneItemList', scene.ref)).sceneItems));
    /** The first scene with one of these cameras in it. */
    const find = (these: typeof cameras) => {
      for (const scene of scenes) {
        for (const item of items.get(scene) ?? []) {
          const found = these.find((c) => c.name === item.sourceName);
          if (found) return { scene, item, camera: found };
        }
      }
      return null;
    };
    const mine = cameras.filter((c) => c.settings.feed === feed && c.settings.profile === camera.profileId);
    const there = find(mine) ?? find(cameras.filter((c) => unfed(c.settings)));
    if (there) {
      const had = mine.includes(there.camera);
      // `overlay: true`: laid over the settings it has.
      if (!had) await ask('SetInputSettings', { inputName: there.camera.name, inputSettings: chosen, overlay: true });
      if (there.item.sceneItemEnabled === false) await ask('SetSceneItemEnabled', { ...there.scene.ref, sceneItemId: there.item.sceneItemId, sceneItemEnabled: true });
      // A name somebody gave a camera that was there stays; the engine's own ("Ctd Relay Feed Source") goes.
      let source = there.camera.name;
      if (source !== camera.name && (!had || isInternalName(source, RELAY_CAMERA_KIND))) {
        source = (await withFreeName(camera.name, (newInputName) => ask('SetInputName', { inputName: there.camera.name, newInputName }))).name;
      }
      return { scene: there.scene.name, source };
    }

    const scene = scenes[0]!;
    let source: string;
    let sceneItemId: unknown;
    if (mine[0]) {
      source = mine[0].name; // it exists, in no scene
      sceneItemId = (await ask('CreateSceneItem', { ...scene.ref, sourceName: source, sceneItemEnabled: true })).sceneItemId;
    } else {
      const made = await withFreeName(camera.name, (inputName) => ask('CreateInput', { ...scene.ref, inputName, inputKind: RELAY_CAMERA_KIND, inputSettings: chosen, sceneItemEnabled: true }));
      source = made.name;
      sceneItemId = made.result.sceneItemId;
    }
    if (typeof sceneItemId === 'number') {
      // As large as the picture whatever size the camera sends, and behind what the scene had. A
      // "no" to either leaves the camera in the scene as the engine put it there.
      const video = await ask('GetVideoSettings').catch(tolerate);
      const width = Number(video?.baseWidth) || 1920;
      const height = Number(video?.baseHeight) || 1080;
      await ask('SetSceneItemTransform', {
        ...scene.ref,
        sceneItemId,
        sceneItemTransform: { positionX: 0, positionY: 0, alignment: 5, boundsType: 'OBS_BOUNDS_SCALE_INNER', boundsAlignment: 0, boundsWidth: width, boundsHeight: height },
      }).catch(tolerate);
      await ask('SetSceneItemIndex', { ...scene.ref, sceneItemId, sceneItemIndex: 0 }).catch(tolerate);
    }
    return { scene: scene.name, source };
  });
}

/** For a request whose refusal changes nothing that matters; a broken link still ends the work. */
function tolerate(err: unknown): undefined {
  if (!(err instanceof ObsWsRefused)) throw err;
  return undefined;
}
