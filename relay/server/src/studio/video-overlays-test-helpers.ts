// The scenes and sources of a pretend video engine behind FakeObs (api/obs-fake), for the tests of the
// overlays in the Switcher (http/routes/system-video-overlays*.test.ts, api/v1-video-overlays.test.ts).

export interface EngineItem {
  sceneItemId: number;
  sourceName: string;
  /** Not said: visible. */
  sceneItemEnabled?: boolean;
}
export interface EngineScene {
  sceneName: string;
  sceneUuid: string;
  /** false: a scene of the vertical canvas, which the engine does not list. */
  listed: boolean;
  /** Bottom first, as obs-websocket's sceneItemIndex counts. */
  items: EngineItem[];
}

/** The scenes and sources of a pretend engine, as much of obs-websocket 5 as Relay asks for. */
export class Engine {
  scenes: EngineScene[] = [];
  program = '';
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
        return scene ? { data: { sceneItems: scene.items.map((item, i) => ({ ...item, sceneItemEnabled: item.sceneItemEnabled !== false, sceneItemIndex: i })) } } : { code: 600 };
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
        const item = { sceneItemId: this.nextItem++, sourceName: name };
        scene.items.push(item);
        return { data: { inputUuid: `input-${item.sceneItemId}`, sceneItemId: item.sceneItemId } };
      }
      case 'CreateSceneItem': {
        const scene = this.find(d);
        if (!scene || !this.inputs.has(String(d.sourceName))) return { code: 600 };
        const item = { sceneItemId: this.nextItem++, sourceName: String(d.sourceName) };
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
      case 'GetVideoSettings':
        return { data: { baseWidth: 1920, baseHeight: 1080, outputWidth: 1920, outputHeight: 1080 } };
      default:
        return { code: 204 };
    }
  };
}
