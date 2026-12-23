// The scenes and sources of a pretend video engine behind FakeObs (api/obs-fake), for the tests of the
// overlays in OBS (http/routes/system-video-overlays*.test.ts, api/v1-video-overlays.test.ts).

export interface EngineItem {
  sceneItemId: number;
  sourceName: string;
  /** Not said: visible. */
  sceneItemEnabled?: boolean;
  sceneItemLocked?: boolean;
  /** As it was set. Not said: where the engine puts a new one, at the top left, one to one. */
  transform?: Record<string, unknown>;
}
export interface EngineScene {
  sceneName: string;
  sceneUuid: string;
  /** false: a scene of the vertical canvas, which the engine does not list. */
  listed: boolean;
  /** Bottom first, as obs-websocket's sceneItemIndex counts. */
  items: EngineItem[];
}

/** Where the engine puts a new source, as obs-websocket says it. */
const AT_FIRST = { positionX: 0, positionY: 0, alignment: 5, rotation: 0, scaleX: 1, scaleY: 1, cropLeft: 0, cropTop: 0, cropRight: 0, cropBottom: 0, cropToBounds: false, boundsType: 'OBS_BOUNDS_NONE', boundsAlignment: 0, boundsWidth: 0, boundsHeight: 0 };

/** The scenes and sources of a pretend engine, as much of obs-websocket 5 as Relay asks for. */
export class Engine {
  scenes: EngineScene[] = [];
  program = '';
  /** The size of its landscape picture. */
  picture = { width: 1920, height: 1080 };
  inputs = new Map<string, { kind: string; settings: Record<string, unknown> }>();
  /** The kinds of source it can make. An engine from before the Overlay source, unless a test adds it. */
  kinds = ['browser_source', 'image_source', 'v4l2_input', 'ffmpeg_source'];
  private nextItem = 1;

  scene(name: string, sources: string[] = [], listed = true): EngineScene {
    const scene: EngineScene = { sceneName: name, sceneUuid: `scene-${this.scenes.length + 1}`, listed, items: sources.map((sourceName) => ({ sceneItemId: this.nextItem++, sourceName })) };
    this.scenes.push(scene);
    return scene;
  }

  named(name: string): EngineScene {
    return this.scenes.find((s) => s.sceneName === name && s.listed)!;
  }

  private item(sourceName: string, d: Record<string, unknown>): EngineItem {
    return { sceneItemId: this.nextItem++, sourceName, ...(d.sceneItemEnabled === false && { sceneItemEnabled: false }) };
  }

  private find(d: Record<string, unknown>): EngineScene | undefined {
    if (typeof d.sceneUuid === 'string') return this.scenes.find((s) => s.sceneUuid === d.sceneUuid);
    return this.scenes.find((s) => s.sceneName === d.sceneName && s.listed);
  }

  respond = (type: string, d: Record<string, unknown>): { code?: number; data?: Record<string, unknown> } => {
    const settings = (d.inputSettings as Record<string, unknown> | undefined) ?? {};
    switch (type) {
      case 'GetSceneList':
        return { data: { currentProgramSceneName: this.program, scenes: this.scenes.filter((s) => s.listed).map((s, i) => ({ sceneName: s.sceneName, sceneUuid: s.sceneUuid, sceneIndex: i })) } };
      case 'GetSceneItemList': {
        const scene = this.find(d);
        return scene ? { data: { sceneItems: scene.items.map(({ transform, ...item }, i) => ({ ...item, sceneItemEnabled: item.sceneItemEnabled !== false, sceneItemLocked: item.sceneItemLocked === true, sceneItemIndex: i, sceneItemTransform: { ...AT_FIRST, sourceWidth: 0, sourceHeight: 0, width: 0, height: 0, ...transform } })) } } : { code: 600 };
      }
      case 'GetInputKindList':
        return { data: { inputKinds: [...this.kinds] } };
      case 'GetInputList':
        return { data: { inputs: [...this.inputs].map(([inputName, input]) => ({ inputName, inputKind: input.kind, unversionedInputKind: input.kind })) } };
      case 'GetInputSettings': {
        const input = this.inputs.get(String(d.inputName));
        return input ? { data: { inputSettings: { ...input.settings }, inputKind: input.kind } } : { code: 600 };
      }
      case 'SetInputSettings': {
        const input = this.inputs.get(String(d.inputName));
        if (!input) return { code: 600 };
        input.settings = d.overlay === false ? { ...settings } : { ...input.settings, ...settings };
        return {};
      }
      case 'CreateInput': {
        const scene = this.find(d);
        if (!scene) return { code: 600 };
        const name = String(d.inputName);
        if (!this.kinds.includes(String(d.inputKind))) return { code: 605 };
        if (this.inputs.has(name) || this.scenes.some((s) => s.sceneName === name)) return { code: 601 };
        this.inputs.set(name, { kind: String(d.inputKind), settings: { ...settings } });
        const item = this.item(name, d);
        scene.items.push(item);
        return { data: { inputUuid: `input-${item.sceneItemId}`, sceneItemId: item.sceneItemId } };
      }
      case 'CreateSceneItem': {
        const scene = this.find(d);
        if (!scene || !this.inputs.has(String(d.sourceName))) return { code: 600 };
        const item = this.item(String(d.sourceName), d);
        // Not on top by itself here, so that Relay's own "on top" is what puts it there.
        scene.items.unshift(item);
        return { data: { sceneItemId: item.sceneItemId } };
      }
      case 'SetSceneItemIndex': {
        const scene = this.find(d);
        const at = scene?.items.findIndex((i) => i.sceneItemId === d.sceneItemId) ?? -1;
        if (!scene || at < 0) return { code: 600 };
        const [item] = scene.items.splice(at, 1);
        scene.items.splice(Math.min(Number(d.sceneItemIndex), scene.items.length), 0, item!);
        return {};
      }
      case 'SetSceneItemEnabled': {
        const item = this.find(d)?.items.find((i) => i.sceneItemId === d.sceneItemId);
        if (!item || typeof d.sceneItemEnabled !== 'boolean') return { code: 600 };
        item.sceneItemEnabled = d.sceneItemEnabled;
        return {};
      }
      case 'SetSceneItemTransform': {
        const item = this.find(d)?.items.find((i) => i.sceneItemId === d.sceneItemId);
        if (!item) return { code: 600 };
        const to = d.sceneItemTransform as Record<string, unknown>;
        if (['boundsWidth', 'boundsHeight'].some((k) => k in to && Number(to[k]) < 1)) return { code: 402 }; // as obs-websocket does
        item.transform = { ...item.transform, ...to };
        return {};
      }
      case 'SetSceneItemLocked': {
        const item = this.find(d)?.items.find((i) => i.sceneItemId === d.sceneItemId);
        if (!item || typeof d.sceneItemLocked !== 'boolean') return { code: 600 };
        item.sceneItemLocked = d.sceneItemLocked;
        return {};
      }
      case 'GetVideoSettings': {
        const { width, height } = this.picture;
        return { data: { baseWidth: width, baseHeight: height, outputWidth: width, outputHeight: height } };
      }
      default:
        return { code: 204 };
    }
  };
}
