// For the first-start guide's tests: the engine's obs-websocket, played by FakeObs over this model.

export const CAMERA = 'ctd_relay_feed_source';
export const UNNAMED = 'Ctd Relay Feed Source';

export interface Item {
  sceneItemId: number;
  sourceName: string;
  sceneItemEnabled: boolean;
  transform?: Record<string, unknown>;
}

/** As much of obs-websocket 5 as the guide asks for. Scenes are kept as the engine's list shows them: the first on top. */
export class Engine {
  scenes: { name: string; items: Item[] }[] = [];
  program = '';
  inputs = new Map<string, { kind: string; settings: Record<string, unknown> }>();
  refuse = new Set<string>();
  private next = 1;

  /** As a new engine has it: one scene, one camera, no feed chosen for it. */
  static fresh(): Engine {
    const engine = new Engine();
    engine.inputs.set(UNNAMED, { kind: CAMERA, settings: {} });
    engine.scene('Camera 1', [UNNAMED]);
    return engine;
  }

  scene(name: string, sources: string[] = []): void {
    this.scenes.push({ name, items: sources.map((sourceName) => ({ sceneItemId: this.next++, sourceName, sceneItemEnabled: true })) });
    this.program ||= name;
  }
  items = (name: string): string[] => this.scenes.find((s) => s.name === name)!.items.map((i) => i.sourceName);

  respond = (type: string, d: Record<string, unknown>): { code?: number; data?: Record<string, unknown> } => {
    if (this.refuse.has(type)) return { code: 700 };
    const scene = this.scenes.find((s) => `uuid ${s.name}` === d.sceneUuid);
    const item = scene?.items.find((i) => i.sceneItemId === d.sceneItemId);
    const input = this.inputs.get(String(d.inputName));
    const taken = (name: unknown): boolean => this.inputs.has(String(name)) || this.scenes.some((s) => s.name === name);
    switch (type) {
      case 'GetSceneList':
        // obs-websocket counts from the bottom, and lists index 0 first.
        return { data: { currentProgramSceneName: this.program, scenes: [...this.scenes].reverse().map((s, i) => ({ sceneName: s.name, sceneUuid: `uuid ${s.name}`, sceneIndex: i })) } };
      case 'GetInputList':
        return { data: { inputs: [...this.inputs].map(([inputName, i]) => ({ inputName, inputKind: i.kind, unversionedInputKind: i.kind })) } };
      case 'GetInputSettings':
        return input ? { data: { inputSettings: { ...input.settings } } } : { code: 600 };
      case 'SetInputSettings':
        if (!input) return { code: 600 };
        input.settings = { ...input.settings, ...(d.inputSettings as object) };
        return {};
      case 'SetInputName': {
        if (!input) return { code: 600 };
        if (taken(d.newInputName)) return { code: 601 };
        this.inputs.delete(String(d.inputName));
        this.inputs.set(String(d.newInputName), input);
        for (const s of this.scenes) for (const i of s.items) if (i.sourceName === d.inputName) i.sourceName = String(d.newInputName);
        return {};
      }
      case 'GetSceneItemList':
        return scene ? { data: { sceneItems: scene.items.map((i, sceneItemIndex) => ({ ...i, sceneItemIndex })) } } : { code: 600 };
      case 'CreateInput':
      case 'CreateSceneItem': {
        if (!scene) return { code: 600 };
        const sourceName = String(type === 'CreateInput' ? d.inputName : d.sourceName);
        if (type === 'CreateInput') {
          if (taken(sourceName)) return { code: 601 };
          this.inputs.set(sourceName, { kind: String(d.inputKind), settings: { ...(d.inputSettings as object) } });
        }
        scene.items.push({ sceneItemId: this.next, sourceName, sceneItemEnabled: true });
        return { data: { sceneItemId: this.next++ } };
      }
      case 'SetSceneItemEnabled':
        if (!item) return { code: 600 };
        item.sceneItemEnabled = d.sceneItemEnabled === true;
        return {};
      case 'SetSceneItemTransform':
        if (!item) return { code: 600 };
        item.transform = d.sceneItemTransform as Record<string, unknown>;
        return {};
      case 'SetSceneItemIndex':
        if (!scene || !item) return { code: 600 };
        scene.items.splice(scene.items.indexOf(item), 1);
        scene.items.splice(Number(d.sceneItemIndex), 0, item);
        return {};
      case 'GetVideoSettings':
        return { data: { baseWidth: 1280, baseHeight: 720 } };
      default:
        return { code: 204 };
    }
  };
}
