// Relay Max: the Studio's scenes, sources, transitions and sound (docs/relay-pro/ONE-SCREEN.md),
// done in the video engine by Relay itself over loopback (studio/desk-link.ts). The browser names
// a scene, a thing in it or a feed by its id: every request, path and address the engine is given
// is written here.
//
// PREVIEW IS RELAY'S. The engine has a two-screen mode of its own, off unless someone switches it
// on in OBS. While it is on, the engine puts a copy of a scene on Program: hiding a
// source or showing an overlay on Program then does nothing until the scene is taken again. So
// Relay leaves that mode as it is and keeps the scene on Preview itself, the same for everyone who
// has the Studio open, and what is changed on Program shows at once. Where the mode is on, its
// Preview is used and the state says so (`changesWait`).
//
// What is read of the engine is kept until the engine says something changed. Names of cameras and
// whether they are online are Relay's own and are looked up at every read.

import fs from 'node:fs';
import {
  DESK_NAME_MAX,
  DESK_STILL_MS,
  type DeskAdd,
  type DeskItem,
  type DeskLevels,
  type DeskScene,
  type DeskSources,
  type DeskState,
  type DeskTransition,
} from '../../../shared/desk.js';
import { VIDEO, VIDEO_CAP } from '../../../shared/words.js';
import { guestFeedsOf } from '../api/guest-feeds.js';
import type { AppServices } from '../services.js';
import { DeskLink, type DeskLinkOptions } from './desk-link.js';
import { BROWSER_SOURCE, COLOUR_SOURCE, DESK_ASSET_MARK, describeSource, FEED_SOURCE, IMAGE_SOURCE, isOverlayPage, MEDIA_SOURCE, NAMED_BY_SETTINGS, slotOfFeed, TEXT_SOURCE, type Described } from './desk-names.js';
import type { Obs } from './obs.js';
import { OBS_STATUS, ObsWsRefused, type ObsAsk } from './obs-ws.js';

/** A "no" of Relay's own, in words for the person who asked. */
export class DeskRefused extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 502,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'DeskRefused';
  }
}

const NO_SCENE = 'That scene is not there any more. It may have been removed.';
const NO_ITEM = 'That is not in the scene any more.';
const NAME_TAKEN = 'That name is taken already. Choose another one.';

/** With nothing said by the engine, what was read is read again after this long all the same. */
const KEPT_MS = 5000;
/** The most sources of the engine that are looked at. */
const MAX_INPUTS = 300;
const STILL_WIDTH = 640;
/** The engine plugin's own requests: obs-websocket has none for the order of scenes. */
const VENDOR = 'ctd';

interface RawInput {
  id: string;
  name: string;
  kind: string;
  settings: Record<string, unknown>;
  sound: { levelDb: number; muted: boolean; onAir: boolean } | null;
}
interface RawItem {
  id: number;
  index: number;
  sourceId: string;
  sourceName: string;
  input: boolean;
  shown: boolean;
}
interface Raw {
  scenes: DeskScene[];
  program: string | null;
  /** The engine's own Preview, only while its two-screen mode is on. */
  enginePreview: string | null;
  twoScreens: boolean;
  transitions: DeskTransition[];
  inputs: RawInput[];
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const objects = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObject) : []);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const refusedToNull = (err: unknown): null => {
  if (err instanceof ObsWsRefused) return null; // removed meanwhile, or this source has no such thing
  throw err;
};

/** What a change did, for the audit trail: names only. */
export interface DeskDone {
  state: DeskState;
  said: string;
}

export interface Desk {
  state(): Promise<DeskState>;
  levels(): Promise<DeskLevels>;
  sources(): DeskSources;
  still(scene: string): Promise<Buffer>;
  addScene(name: string): Promise<DeskDone & { id: string }>;
  changeScene(scene: string, change: { name?: string | undefined; to?: number | undefined }): Promise<DeskDone>;
  removeScene(scene: string): Promise<DeskDone>;
  setPreview(scene: string): Promise<DeskDone>;
  take(scene: string, transition: string): Promise<DeskDone>;
  add(scene: string, what: DeskAdd): Promise<DeskDone & { result: 'added' | 'already'; name: string }>;
  changeItem(scene: string, item: number, change: { shown?: boolean | undefined; to?: number | undefined }): Promise<DeskDone>;
  removeItem(scene: string, item: number): Promise<DeskDone>;
  setSound(id: string, change: { levelDb?: number | undefined; muted?: boolean | undefined }): Promise<DeskDone>;
  stop(): void;
}

export function createDesk(services: AppServices, obs: Obs, opts: DeskLinkOptions = {}): Desk {
  const link = new DeskLink(obs, opts);
  let kept: { raw: Raw; version: number; at: number } | null = null;
  let reading: Promise<Raw> | null = null;
  /** The scene on Preview while the engine has none of its own. */
  let preview: string | null = null;
  const stills = new Map<string, { at: number; picture: Promise<Buffer> }>();
  /** One change at a time: two people adding the same camera at once would each see it isn't there yet. */
  let queue: Promise<unknown> = Promise.resolve();

  // -------------------------------------------------------------------------
  // Reading
  // -------------------------------------------------------------------------

  async function readRaw(ask: ObsAsk): Promise<Raw> {
    const [scenes, mode, transitions, inputs] = await Promise.all([ask('GetSceneList'), ask('GetStudioModeEnabled'), ask('GetSceneTransitionList'), ask('GetInputList')]);
    const twoScreens = mode.studioModeEnabled === true;
    return {
      // The engine counts from the bottom of its list.
      scenes: objects(scenes.scenes)
        .filter((s) => text(s.sceneUuid) && text(s.sceneName))
        .sort((a, b) => Number(b.sceneIndex) - Number(a.sceneIndex))
        .map((s) => ({ id: text(s.sceneUuid), name: text(s.sceneName) })),
      program: text(scenes.currentProgramSceneUuid) || null,
      enginePreview: twoScreens ? text(scenes.currentPreviewSceneUuid) || null : null,
      twoScreens,
      transitions: objects(transitions.transitions)
        .filter((t) => text(t.transitionName))
        .map((t) => ({ name: text(t.transitionName), kind: t.transitionKind === 'cut_transition' ? 'cut' : t.transitionKind === 'fade_transition' ? 'fade' : 'other' })),
      inputs: await Promise.all(objects(inputs.inputs).filter((i) => text(i.inputUuid)).slice(0, MAX_INPUTS).map((i) => readInput(ask, i))),
    };
  }

  async function readInput(ask: ObsAsk, listed: Record<string, unknown>): Promise<RawInput> {
    const id = text(listed.inputUuid);
    const kind = text(listed.unversionedInputKind) || text(listed.inputKind);
    const full = NAMED_BY_SETTINGS.has(kind) ? await ask('GetInputSettings', { inputUuid: id }).catch(refusedToNull) : null;
    const settings = isObject(full?.inputSettings) ? full.inputSettings : {};
    // Bit 2 of a kind's capabilities: it can have sound. A web page's goes to the engine only when it is told so.
    const canSound = (typeof listed.inputKindCaps !== 'number' || (listed.inputKindCaps & 2) !== 0) && (kind !== BROWSER_SOURCE || settings.reroute_audio === true);
    let sound: RawInput['sound'] = null;
    if (canSound) {
      const [volume, mute, active] = await Promise.all([
        ask('GetInputVolume', { inputUuid: id }).catch(refusedToNull),
        ask('GetInputMute', { inputUuid: id }).catch(refusedToNull),
        ask('GetSourceActive', { sourceUuid: id }).catch(refusedToNull),
      ]);
      if (volume && mute) sound = { levelDb: Math.max(-100, Number(volume.inputVolumeDb ?? -100)), muted: mute.inputMuted === true, onAir: active?.videoActive === true };
    }
    return { id, name: text(listed.inputName), kind, settings, sound };
  }

  /** What the engine has, from memory while nothing changed there. */
  async function raw(): Promise<Raw> {
    if (kept && link.up && kept.version === link.version && Date.now() - kept.at < KEPT_MS) return kept.raw;
    reading ??= link
      .run(async (ask) => {
        const version = link.version; // a change said while this is read makes it out of date at once
        const read = await readRaw(ask);
        kept = { raw: read, version, at: Date.now() };
        return read;
      })
      .finally(() => {
        reading = null;
      });
    return reading;
  }

  /** The things in a scene, bottom first. */
  async function readItems(ask: ObsAsk, scene: string): Promise<RawItem[]> {
    return objects((await ask('GetSceneItemList', { sceneUuid: scene })).sceneItems)
      .filter((i) => typeof i.sceneItemId === 'number')
      .map((i) => ({
        id: Number(i.sceneItemId),
        index: Number(i.sceneItemIndex ?? 0),
        sourceId: text(i.sourceUuid),
        sourceName: text(i.sourceName),
        input: !(i.sourceType === 'OBS_SOURCE_TYPE_SCENE' || i.isGroup === true),
        shown: i.sceneItemEnabled !== false,
      }))
      .sort((a, b) => a.index - b.index);
  }

  const profile = (): string => obs.status().profileId;
  const cameras = () => guestFeedsOf(services)?.list(profile()).guestFeeds ?? [];
  const cameraName = (slot: string): string | null => cameras().find((f) => f.slot === slot)?.name ?? null;

  function describeItem(from: Raw, item: RawItem): Described {
    const input = item.input ? from.inputs.find((i) => i.id === item.sourceId || (!item.sourceId && i.name === item.sourceName)) : undefined;
    return describeSource({ name: item.sourceName, kind: item.input ? (input?.kind ?? '') : null, settings: input?.settings ?? {} }, cameraName);
  }

  function onPreview(from: Raw): string | null {
    if (from.twoScreens) return from.enginePreview ?? from.program;
    if (preview !== null && !from.scenes.some((s) => s.id === preview)) preview = null; // removed
    return preview ?? from.program;
  }

  async function state(): Promise<DeskState> {
    const from = await raw();
    const scene = onPreview(from);
    const items = scene ? await link.run((ask) => readItems(ask, scene)).catch(refusedToNull) : [];
    const feeds = cameras();
    return {
      scenes: from.scenes,
      program: from.program,
      preview: scene,
      items: (items ?? []).reverse().map((item): DeskItem => {
        const { name, kind, type, slot } = describeItem(from, item);
        return { id: item.id, name, kind, type, shown: item.shown, ...(kind === 'camera' ? { online: slot ? (feeds.find((f) => f.slot === slot)?.online ?? false) : null } : {}) };
      }),
      transitions: from.transitions,
      sound: from.inputs
        .filter((i) => i.sound !== null)
        .map((i) => ({ id: i.id, name: describeSource(i, cameraName).name, ...i.sound! }))
        .sort((a, b) => Number(b.onAir) - Number(a.onAir)),
      changesWait: from.twoScreens,
    };
  }

  // -------------------------------------------------------------------------
  // Changing
  // -------------------------------------------------------------------------

  /** Runs one change after the ones before it; what was read is out of date after it, whether it worked or not. */
  function change<T extends { said: string }>(work: (ask: ObsAsk, from: Raw) => Promise<T>): Promise<T & { state: DeskState }> {
    const mine = queue.then(async () => {
      let done: T;
      try {
        const from = await raw();
        done = await link.run((ask) => work(ask, from));
      } finally {
        link.version++;
      }
      return { ...done, state: await state() };
    });
    queue = mine.catch(() => undefined);
    return mine;
  }

  function sceneIn(from: Raw, id: string): DeskScene {
    const scene = from.scenes.find((s) => s.id === id);
    if (!scene) throw new DeskRefused(404, 'scene_not_found', NO_SCENE);
    return scene;
  }

  const taken = (err: unknown): never => {
    if (err instanceof ObsWsRefused && err.code === OBS_STATUS.alreadyExists) throw new DeskRefused(409, 'name_taken', NAME_TAKEN);
    throw err;
  };

  async function moveScene(ask: ObsAsk, name: string, to: number): Promise<void> {
    const answer = await ask('CallVendorRequest', { vendorName: VENDOR, requestType: 'SetSceneIndex', requestData: { sceneName: name, index: to } }).catch(refusedToNull);
    if (!answer || (isObject(answer.responseData) && answer.responseData.ok === false)) throw new DeskRefused(502, 'obs_refused', `This version of ${VIDEO} can't put scenes in another order.`);
  }

  async function itemIn(ask: ObsAsk, from: Raw, scene: DeskScene, id: number): Promise<{ items: RawItem[]; item: RawItem; name: string }> {
    const items = await readItems(ask, scene.id);
    const item = items.find((i) => i.id === id);
    if (!item) throw new DeskRefused(404, 'item_not_found', NO_ITEM);
    return { items, item, name: describeItem(from, item).name };
  }

  /** What the engine is to make, or to use again when it has it already. */
  interface Wanted {
    name: string;
    kind: string;
    settings: Record<string, unknown>;
    /** The engine's own source for exactly this, when it has one: used again, not made twice. */
    same?: (input: RawInput) => boolean;
    /** How it is placed: over the whole picture, no larger than the picture, or as text low on the left. */
    place: 'fill' | 'fit' | 'low' | null;
    /** Where in the scene: in front of everything, behind the overlays, or behind everything. */
    layer: 'front' | 'under-overlays' | 'back';
  }

  function wanted(what: DeskAdd, size: { width: number; height: number }): Wanted {
    switch (what.kind) {
      case 'camera': {
        const feed = guestFeedsOf(services)?.feed(profile(), what.slot);
        if (!feed) throw new DeskRefused(404, 'camera_not_found', 'There is no such camera any more. It may have been removed.');
        const path = `guest/${feed.slot}`;
        return {
          name: feed.name,
          kind: FEED_SOURCE,
          settings: { feed: path, feed_label: feed.name, profile: profile() },
          same: (i) => i.kind === FEED_SOURCE && slotOfFeed(i.settings) === feed.slot,
          place: 'fill',
          layer: 'under-overlays',
        };
      }
      case 'media': {
        const asset = services.repos.assetLibrary.get(what.asset);
        const gone = (): DeskRefused => new DeskRefused(404, 'media_not_found', 'That file is not in the Library any more.');
        if (!asset || !isMedia(asset.kind) || (asset.profileId !== null && asset.profileId !== profile())) throw gone();
        if (!services.blobStore.has(asset.sha256)) throw gone();
        const file = services.blobStore.pathFor(asset.sha256);
        const mark = { [DESK_ASSET_MARK]: asset.id };
        const mine = (i: RawInput): boolean => i.settings[DESK_ASSET_MARK] === asset.id;
        // A moving picture (GIF) is played as a clip: the engine tells one by the file's name, and Relay's files have none.
        if (asset.kind === 'image' && !isGif(file)) return { name: asset.name, kind: IMAGE_SOURCE, settings: { file, ...mark }, same: mine, place: 'fit', layer: 'front' };
        const looping = what.repeat ?? asset.kind !== 'video';
        // A source is shared by every scene it is in: one that starts again is not reused for one that plays once
        // (nor the other way round), or a scene already on air would change. Such a file gets a source of its own.
        const same = (i: RawInput): boolean => mine(i) && Boolean(i.settings.looping) === looping;
        return {
          name: asset.name,
          kind: MEDIA_SOURCE,
          settings: { local_file: file, is_local_file: true, looping, restart_on_activate: true, clear_on_media_end: true, ...mark },
          same,
          place: asset.kind === 'audio' ? null : asset.kind === 'image' ? 'fit' : 'fill',
          layer: 'front',
        };
      }
      case 'web': {
        const url = new URL(what.url);
        // Its public address shows nothing inside this server, and its key belongs in no second place.
        if (isOverlayPage(what.url)) throw new DeskRefused(400, 'is_overlay', 'That is one of your overlays. Add it under Overlay: it needs no address there.');
        return { name: `Web page: ${url.hostname}`.slice(0, DESK_NAME_MAX), kind: BROWSER_SOURCE, settings: { url: url.href, ...size, reroute_audio: true }, place: null, layer: 'front' };
      }
      case 'text':
        return {
          name: what.text.replace(/\s+/g, ' ').trim().slice(0, 40),
          kind: TEXT_SOURCE,
          settings: { text: what.text, font: { face: 'Sans Serif', style: '', size: Math.round(size.height / 12), flags: 0 } },
          place: 'low',
          layer: 'front',
        };
      case 'colour': {
        // The engine reads a colour as alpha, blue, green, red.
        const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(what.colour.slice(at, at + 2), 16)) as [number, number, number];
        return { name: `Colour ${what.colour.toLowerCase()}`, kind: COLOUR_SOURCE, settings: { color: ((0xff << 24) | (b << 16) | (g << 8) | r) >>> 0, ...size }, place: null, layer: 'back' };
      }
    }
  }

  async function addNow(ask: ObsAsk, from: Raw, scene: DeskScene, what: DeskAdd): Promise<{ said: string; result: 'added' | 'already'; name: string }> {
    const video = (await ask('GetVideoSettings').catch(refusedToNull)) ?? {};
    const size = { width: Number(video.baseWidth) || 1920, height: Number(video.baseHeight) || 1080 };
    const want = wanted(what, size);
    const items = await readItems(ask, scene.id);
    const have = want.same ? from.inputs.find(want.same) : undefined;
    const here = have && items.find((i) => i.sourceId === have.id);
    if (have && here) {
      if (!here.shown) await ask('SetSceneItemEnabled', { sceneUuid: scene.id, sceneItemId: here.id, sceneItemEnabled: true });
      return { said: `"${want.name}" was in scene "${scene.name}" already`, result: 'already', name: want.name };
    }
    // Hidden until it is in its place: the scene may be on air.
    let made: Record<string, unknown>;
    if (have) made = await ask('CreateSceneItem', { sceneUuid: scene.id, sourceUuid: have.id, sceneItemEnabled: false });
    else {
      for (let n = 1; ; n++) {
        try {
          made = await ask('CreateInput', { sceneUuid: scene.id, inputName: n === 1 ? want.name : `${want.name} ${n}`, inputKind: want.kind, inputSettings: want.settings, sceneItemEnabled: false });
          break;
        } catch (err) {
          // A name is one thing's in the whole engine: the next free one is taken.
          if (!(err instanceof ObsWsRefused) || err.code !== OBS_STATUS.alreadyExists || n >= 50) throw err;
        }
      }
    }
    const item = { sceneUuid: scene.id, sceneItemId: made.sceneItemId };
    const whole = { positionX: 0, positionY: 0, alignment: 5, boundsAlignment: 0, boundsWidth: size.width, boundsHeight: size.height };
    const transform =
      want.place === 'fill' ? { ...whole, boundsType: 'OBS_BOUNDS_SCALE_INNER' } : want.place === 'fit' ? { ...whole, boundsType: 'OBS_BOUNDS_MAX_ONLY' } : want.place === 'low' ? { positionX: Math.round(size.width * 0.05), positionY: Math.round(size.height * 0.8) } : null;
    // A "no" to its place leaves it where the engine put it; it is shown all the same.
    if (transform) await ask('SetSceneItemTransform', { ...item, sceneItemTransform: transform }).catch(refusedToNull);
    let overlays = 0;
    while (overlays < items.length && describeItem(from, items[items.length - 1 - overlays]!).kind === 'overlay') overlays++;
    const index = want.layer === 'back' ? 0 : want.layer === 'front' ? items.length : items.length - overlays;
    if (items.length > 0) await ask('SetSceneItemIndex', { ...item, sceneItemIndex: index }).catch(refusedToNull);
    await ask('SetSceneItemEnabled', { ...item, sceneItemEnabled: true });
    return { said: `"${want.name}" added to scene "${scene.name}"`, result: 'added', name: want.name };
  }

  return {
    state,
    async levels() {
      await link.run(async () => undefined); // kept open while the meters are looked at
      return { levels: link.levels() };
    },
    sources() {
      const media = services.repos.assetLibrary
        .list()
        .filter((a) => a.profileId === null || a.profileId === profile())
        .flatMap((a) => (isMedia(a.kind) ? [{ id: a.id, name: a.name, type: a.kind }] : []));
      return { cameras: cameras().map((f) => ({ slot: f.slot, name: f.name, online: f.online })), media };
    },
    async still(scene) {
      const now = Date.now();
      for (const [id, s] of stills) if (now - s.at > 10 * DESK_STILL_MS) stills.delete(id);
      const last = stills.get(scene);
      // Everyone who looks gets the same picture: it is taken once.
      if (last && now - last.at < DESK_STILL_MS * 0.8) return last.picture;
      const picture = (async () => {
        sceneIn(await raw(), scene);
        const shot = await link.run((ask) => ask('GetSourceScreenshot', { sourceUuid: scene, imageFormat: 'jpg', imageWidth: STILL_WIDTH, imageCompressionQuality: 70 }));
        const m = /^data:image\/jpe?g;base64,([A-Za-z0-9+/=]+)$/.exec(text(shot.imageData));
        if (!m) throw new DeskRefused(502, 'obs_refused', `${VIDEO_CAP} gave no picture of that scene.`);
        return Buffer.from(m[1]!, 'base64');
      })();
      stills.set(scene, { at: now, picture });
      picture.catch(() => stills.delete(scene));
      return picture;
    },
    addScene: (name) =>
      change(async (ask, from) => {
        const id = text((await ask('CreateScene', { sceneName: name }).catch(taken)).sceneUuid);
        // On Preview at once: what comes next is putting something in it.
        if (from.twoScreens) await ask('SetCurrentPreviewScene', { sceneUuid: id }).catch(refusedToNull);
        else preview = id;
        return { id, said: `scene "${name}" added` };
      }),
    changeScene: (id, { name, to }) =>
      change(async (ask, from) => {
        const scene = sceneIn(from, id);
        const said: string[] = [];
        if (name !== undefined && name !== scene.name) {
          await ask('SetSceneName', { sceneUuid: id, newSceneName: name }).catch(taken);
          said.push(`renamed to "${name}"`);
        }
        if (to !== undefined) {
          await moveScene(ask, name ?? scene.name, Math.min(to, from.scenes.length - 1));
          said.push(`moved to place ${to + 1}`);
        }
        return { said: `scene "${scene.name}" ${said.join(', ') || 'unchanged'}` };
      }),
    removeScene: (id) =>
      change(async (ask, from) => {
        const scene = sceneIn(from, id);
        if (id === from.program) throw new DeskRefused(409, 'scene_on_program', `"${scene.name}" is on Program. Put another scene on Program first.`);
        if (from.scenes.length < 2) throw new DeskRefused(409, 'last_scene', 'This is the only scene. Add another one first.');
        await ask('RemoveScene', { sceneUuid: id });
        return { said: `scene "${scene.name}" removed` };
      }),
    setPreview: (id) =>
      change(async (ask, from) => {
        const scene = sceneIn(from, id);
        if (from.twoScreens) await ask('SetCurrentPreviewScene', { sceneUuid: id });
        else preview = id;
        return { said: `scene "${scene.name}" on Preview` };
      }),
    take: (id, transition) =>
      change(async (ask, from) => {
        const scene = sceneIn(from, id);
        if (!from.transitions.some((t) => t.name === transition)) throw new DeskRefused(404, 'transition_not_found', 'There is no such transition any more.');
        await ask('SetCurrentSceneTransition', { transitionName: transition });
        await ask('SetCurrentProgramScene', { sceneUuid: id });
        // The two screens change places, as the engine's own two-screen mode does it.
        if (!from.twoScreens && onPreview(from) === id && from.program !== id) preview = from.program;
        return { said: `scene "${scene.name}" to Program (${transition})` };
      }),
    add: (id, what) => change((ask, from) => addNow(ask, from, sceneIn(from, id), what)),
    changeItem: (id, itemId, { shown, to }) =>
      change(async (ask, from) => {
        const scene = sceneIn(from, id);
        const { items, name } = await itemIn(ask, from, scene, itemId);
        const said: string[] = [];
        if (shown !== undefined) {
          await ask('SetSceneItemEnabled', { sceneUuid: id, sceneItemId: itemId, sceneItemEnabled: shown });
          said.push(shown ? 'shown' : 'hidden');
        }
        if (to !== undefined) {
          await ask('SetSceneItemIndex', { sceneUuid: id, sceneItemId: itemId, sceneItemIndex: Math.max(0, items.length - 1 - to) });
          said.push(`moved to place ${Math.min(to, items.length - 1) + 1}`);
        }
        return { said: `"${name}" in scene "${scene.name}" ${said.join(', ')}` };
      }),
    removeItem: (id, itemId) =>
      change(async (ask, from) => {
        const scene = sceneIn(from, id);
        const { name } = await itemIn(ask, from, scene, itemId);
        await ask('RemoveSceneItem', { sceneUuid: id, sceneItemId: itemId });
        return { said: `"${name}" removed from scene "${scene.name}"` };
      }),
    setSound: (id, { levelDb, muted }) =>
      change(async (ask, from) => {
        const input = from.inputs.find((i) => i.id === id && i.sound !== null);
        if (!input) throw new DeskRefused(404, 'sound_not_found', 'That sound is not there any more.');
        const said: string[] = [];
        if (levelDb !== undefined) {
          await ask('SetInputVolume', { inputUuid: id, inputVolumeDb: levelDb });
          said.push(`${levelDb} dB`);
        }
        if (muted !== undefined) {
          await ask('SetInputMute', { inputUuid: id, inputMuted: muted });
          said.push(muted ? 'muted' : 'unmuted');
        }
        return { said: `sound of "${describeSource(input, cameraName).name}": ${said.join(', ')}` };
      }),
    stop: () => link.stop(),
  };
}

function isMedia(kind: string): kind is 'image' | 'video' | 'audio' {
  return kind === 'image' || kind === 'video' || kind === 'audio';
}

function isGif(file: string): boolean {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(4);
    fs.readSync(fd, head, 0, 4, 0);
    return head.toString('latin1') === 'GIF8';
  } catch {
    return false;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}
