// The scenes, sources, transitions and sound of a pretend video engine, as much of obs-websocket 5
// (and of the engine's own plugin: the order of scenes) as the Studio's page needs. It answers a
// FakeObs (api/obs-fake) and says what changed, as the engine does. For system-desk.test.ts and
// the Studio's browser test. Its shapes are those the engine in the Relay Max image answers with.

import type { FakeObs } from '../api/obs-fake/test-helpers.js';

export interface FakeItem {
  sceneItemId: number;
  source: string;
  enabled: boolean;
  transform: Record<string, unknown>;
}
export interface FakeScene {
  id: string;
  name: string;
  /** Bottom first, as sceneItemIndex counts. */
  items: FakeItem[];
}
export interface FakeInput {
  id: string;
  name: string;
  kind: string;
  settings: Record<string, unknown>;
  db: number;
  muted: boolean;
}

/** A picture (1×1 JPEG's first bytes are enough for a reader that only passes it on). */
export const FAKE_JPEG = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2Q==', 'base64');
const SOUND = new Set(['ctd_relay_feed_source', 'browser_source', 'ffmpeg_source']);

/** Counts on over every engine of a test: no two of them give the same id, as real ones don't. */
let next = 1;

export class FakeEngine {
  /** Bottom first, as sceneIndex counts. */
  scenes: FakeScene[] = [];
  inputs: FakeInput[] = [];
  program = '';
  /** The engine's own Preview; null while its two-screen mode is off. */
  preview: string | null = null;
  transitions = [
    { name: 'Fade', kind: 'fade_transition' },
    { name: 'Cut', kind: 'cut_transition' },
  ];
  transition = 'Fade';
  /** Whether the plugin can put scenes in order. */
  plugin = true;
  picture = `data:image/jpg;base64,${FAKE_JPEG.toString('base64')}`;
  /** Still starting inside: it refuses everything with its code for that (207). */
  notReady = false;

  constructor(private readonly fake: FakeObs) {
    fake.respond = (type, data) => (this.notReady ? { code: 207 } : this.answer(type, data));
  }

  addScene(name: string): FakeScene {
    const scene = { id: `scene-${next++}`, name, items: [] };
    this.scenes.unshift(scene);
    this.program ||= scene.id;
    return scene;
  }
  addInput(name: string, kind: string, settings: Record<string, unknown> = {}): FakeInput {
    const input = { id: `input-${next++}`, name, kind, settings, db: 0, muted: false };
    this.inputs.push(input);
    return input;
  }
  put(scene: FakeScene, input: FakeInput): FakeItem {
    const item = { sceneItemId: next++, source: input.id, enabled: true, transform: {} };
    scene.items.push(item);
    return item;
  }
  scene(name: string): FakeScene {
    return this.scenes.find((s) => s.name === name)!;
  }
  input(name: string): FakeInput | undefined {
    return this.inputs.find((i) => i.name === name);
  }
  /** The names of what is in a scene, bottom first. */
  inScene(name: string): string[] {
    return this.scene(name).items.map((i) => this.inputs.find((x) => x.id === i.source)!.name);
  }

  /** The engine says something by itself, to every connection that is open. */
  say(eventType: string, eventData: Record<string, unknown> = {}): void {
    for (const ws of this.fake.open()) ws.send(JSON.stringify({ op: 5, d: { eventType, eventIntent: 1, eventData } }));
  }
  /** How loud each input is now: 1 is full. */
  meters(levels: Record<string, number>): void {
    this.say('InputVolumeMeters', { inputs: Object.entries(levels).map(([name, mul]) => ({ inputName: name, inputUuid: this.input(name)!.id, inputLevelsMul: [[mul / 2, mul, mul], [0, mul / 4, mul]] })) });
  }

  private taken(name: string): boolean {
    return this.scenes.some((s) => s.name === name) || this.inputs.some((i) => i.name === name);
  }

  private answer(type: string, d: Record<string, unknown>): { code?: number; data?: Record<string, unknown> } {
    const scene = this.scenes.find((s) => s.id === d.sceneUuid);
    const input = this.inputs.find((i) => i.id === (d.inputUuid ?? d.sourceUuid));
    const item = scene?.items.find((i) => i.sceneItemId === d.sceneItemId);
    const need = (found: unknown, act: () => Record<string, unknown> | void): { code?: number; data?: Record<string, unknown> } => {
      if (!found) return { code: 600 };
      const data = act();
      return data ? { data } : {};
    };
    switch (type) {
      case 'GetSceneList':
        return {
          data: {
            currentProgramSceneUuid: this.program,
            currentProgramSceneName: this.scenes.find((s) => s.id === this.program)?.name ?? null,
            currentPreviewSceneUuid: this.preview,
            scenes: this.scenes.map((s, i) => ({ sceneName: s.name, sceneUuid: s.id, sceneIndex: i })),
          },
        };
      case 'GetStudioModeEnabled':
        return { data: { studioModeEnabled: this.preview !== null } };
      case 'GetSceneTransitionList':
        return { data: { currentSceneTransitionName: this.transition, transitions: this.transitions.map((t) => ({ transitionName: t.name, transitionKind: t.kind })) } };
      case 'GetVideoSettings':
        return { data: { baseWidth: 1280, baseHeight: 720 } };
      case 'GetInputList':
        return { data: { inputs: this.inputs.map((i) => ({ inputName: i.name, inputUuid: i.id, inputKind: i.kind, unversionedInputKind: i.kind.replace(/_v\d+$/, ''), inputKindCaps: SOUND.has(i.kind) ? 135 : 1 })) } };
      case 'GetInputSettings':
        return need(input, () => ({ inputSettings: { ...input!.settings }, inputKind: input!.kind }));
      case 'GetInputVolume':
        return need(input, () => ({ inputVolumeDb: input!.db, inputVolumeMul: 1 }));
      case 'GetInputMute':
        return need(input, () => ({ inputMuted: input!.muted }));
      case 'GetSourceActive':
        return need(input, () => ({ videoActive: this.scenes.find((s) => s.id === this.program)?.items.some((i) => i.source === input!.id && i.enabled) ?? false }));
      case 'SetInputVolume':
        return need(input, () => void (input!.db = Number(d.inputVolumeDb)));
      case 'SetInputMute':
        return need(input, () => void (input!.muted = d.inputMuted === true));
      case 'GetSceneItemList':
        return need(scene, () => ({
          sceneItems: scene!.items.map((i, index) => ({ sceneItemId: i.sceneItemId, sceneItemIndex: index, sceneItemEnabled: i.enabled, sourceUuid: i.source, sourceName: this.inputs.find((x) => x.id === i.source)?.name, sourceType: 'OBS_SOURCE_TYPE_INPUT', isGroup: null })),
        }));
      case 'CreateScene': {
        if (this.taken(String(d.sceneName))) return { code: 601 };
        const made = this.addScene(String(d.sceneName));
        this.say('SceneListChanged');
        return { data: { sceneUuid: made.id } };
      }
      case 'SetSceneName':
        if (this.taken(String(d.newSceneName))) return { code: 601 };
        return need(scene, () => void (scene!.name = String(d.newSceneName)));
      case 'RemoveScene':
        return need(scene, () => void (this.scenes = this.scenes.filter((s) => s !== scene)));
      case 'CallVendorRequest': {
        const { sceneName, index } = d.requestData as { sceneName: string; index: number };
        if (d.vendorName !== 'ctd' || d.requestType !== 'SetSceneIndex' || !this.plugin) return { code: 600 };
        const top = [...this.scenes].reverse(); // the plugin counts from the top
        const [moved] = top.splice(top.findIndex((s) => s.name === sceneName), 1);
        top.splice(index, 0, moved!);
        this.scenes = top.reverse();
        return { data: { vendorName: 'ctd', requestType: 'SetSceneIndex', responseData: { ok: true } } };
      }
      case 'SetCurrentPreviewScene':
        if (this.preview === null) return { code: 506 };
        return need(scene, () => void (this.preview = scene!.id));
      case 'SetCurrentSceneTransition':
        return need(this.transitions.some((t) => t.name === d.transitionName), () => void (this.transition = String(d.transitionName)));
      case 'SetCurrentProgramScene':
        return need(scene, () => {
          this.program = scene!.id;
          this.say('CurrentProgramSceneChanged');
        });
      case 'CreateInput': {
        if (this.taken(String(d.inputName))) return { code: 601 };
        return need(scene, () => {
          const made = this.put(scene!, this.addInput(String(d.inputName), String(d.inputKind), { ...(d.inputSettings as Record<string, unknown>) }));
          made.enabled = d.sceneItemEnabled !== false;
          return { inputUuid: made.source, sceneItemId: made.sceneItemId };
        });
      }
      case 'CreateSceneItem':
        return need(scene && input, () => {
          const made = this.put(scene!, input!);
          made.enabled = d.sceneItemEnabled !== false;
          return { sceneItemId: made.sceneItemId };
        });
      case 'SetSceneItemEnabled':
        return need(item, () => void (item!.enabled = d.sceneItemEnabled === true));
      case 'SetSceneItemTransform':
        return need(item, () => void (item!.transform = d.sceneItemTransform as Record<string, unknown>));
      case 'SetSceneItemIndex':
        return need(item, () => {
          scene!.items.splice(scene!.items.indexOf(item!), 1);
          scene!.items.splice(Number(d.sceneItemIndex), 0, item!);
        });
      case 'RemoveSceneItem':
        return need(item, () => {
          scene!.items.splice(scene!.items.indexOf(item!), 1);
          // The last place it was in: the source goes with it.
          if (!this.scenes.some((s) => s.items.some((i) => i.source === item!.source))) this.inputs = this.inputs.filter((i) => i.id !== item!.source);
        });
      case 'GetSourceScreenshot':
        return need(this.scenes.some((s) => s.id === d.sourceUuid), () => ({ imageData: this.picture }));
      default:
        return { code: 204 };
    }
  }
}
