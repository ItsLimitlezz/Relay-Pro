// obs-websocket 5 (rpcVersion 1) over JSON: Hello/Identify with real authentication, requests,
// batches and events, against an in-memory "OBS" (scenes, stream, record, two outputs).
// Protocol reference: github.com/obsproject/obs-websocket/blob/master/docs/generated/protocol.md

import crypto from 'node:crypto';

export const OpCode = Object.freeze({
  Hello: 0,
  Identify: 1,
  Identified: 2,
  Reidentify: 3,
  Event: 5,
  Request: 6,
  RequestResponse: 7,
  RequestBatch: 8,
  RequestBatchResponse: 9,
});

export const CloseCode = Object.freeze({
  UnknownReason: 4000,
  MessageDecodeError: 4002,
  MissingDataField: 4003,
  InvalidDataFieldType: 4004,
  UnknownOpCode: 4006,
  NotIdentified: 4007,
  AlreadyIdentified: 4008,
  AuthenticationFailed: 4009,
  UnsupportedRpcVersion: 4010,
  SessionInvalidated: 4011,
});

export const Status = Object.freeze({
  Success: 100,
  MissingRequestType: 203,
  UnknownRequestType: 204,
  GenericError: 205,
  NotReady: 207,
  MissingRequestField: 300,
  InvalidRequestFieldType: 401,
  OutputRunning: 500,
  OutputNotRunning: 501,
  StudioModeNotActive: 506,
  ResourceNotFound: 600,
  ResourceAlreadyExists: 601,
});

export const EventSub = Object.freeze({
  None: 0,
  General: 1 << 0,
  Config: 1 << 1,
  Scenes: 1 << 2,
  Inputs: 1 << 3,
  Transitions: 1 << 4,
  Filters: 1 << 5,
  Outputs: 1 << 6,
  SceneItems: 1 << 7,
  MediaInputs: 1 << 8,
  Vendors: 1 << 9,
  Ui: 1 << 10,
  All: (1 << 11) - 1,
});

export const OBS_WEBSOCKET_VERSION = '5.5.4';
export const OBS_VERSION = '31.0.0';
export const RPC_VERSION = 1;

/** obs-websocket's authentication string for a password, salt and challenge. */
export function authString(password, salt, challenge) {
  const secret = crypto.createHash('sha256').update(password + salt).digest('base64');
  return crypto.createHash('sha256').update(secret + challenge).digest('base64');
}

// A 1x1 PNG (grey): what GetSourceScreenshot returns.
const PIXEL_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mN4/f//fwAJ+wP9CNHoHgAAAABJRU5ErkJggg==';

class RequestError extends Error {
  constructor(code, comment) {
    super(comment);
    this.code = code;
  }
}

const need = (data, field, type) => {
  const v = data?.[field];
  if (v === undefined || v === null) throw new RequestError(Status.MissingRequestField, `Your request is missing the \`${field}\` field.`);
  if (type && typeof v !== type) throw new RequestError(Status.InvalidRequestFieldType, `The field \`${field}\` is not a ${type}.`);
  return v;
};

/**
 * The OBS side: scenes, outputs, stats, and the sessions connected to it.
 * hooks: { ready(): boolean, health(), onSceneChange(name), onStreamChange(active), log(msg) }
 */
export class ObsModel {
  constructor({ scenes, currentScene, hooks = {}, vendors } = {}) {
    this.scenes = (scenes && scenes.length ? scenes : ['Main', 'BRB', 'Ending']).map((name) => ({ name, uuid: crypto.randomUUID() }));
    this.program = this.scenes.find((s) => s.name === currentScene)?.name ?? this.scenes[0].name;
    this.stream = { active: false, since: 0, bytes: 0 };
    this.record = { active: false, paused: false, since: 0, bytes: 0, path: null };
    this.hooks = hooks;
    this.sessions = new Set();
    this.startedAt = Date.now();
    this.vendors = vendors || {};
    this.vendorLog = [];
  }

  // ---------- sessions ----------

  /** A new session on `conn`, held to `password` (null: no authentication). */
  attach(conn, password = null) {
    const session = new Session(this, conn, password);
    this.sessions.add(session);
    conn.on('close', () => this.sessions.delete(session));
    session.hello();
    return session;
  }

  /** Send an event to every identified session subscribed to `sub`. */
  emit(eventType, sub, eventData) {
    for (const s of this.sessions) s.event(eventType, sub, eventData);
  }

  /** Close every session (obs-websocket does this on shutdown). */
  closeAll(code = 1001, reason = 'Server stopping') {
    for (const s of this.sessions) s.conn.close(code, reason);
  }

  // ---------- state changes (also called by the control API) ----------

  setProgram(name) {
    const scene = this.scenes.find((s) => s.name === name);
    if (!scene) throw new RequestError(Status.ResourceNotFound, `No source was found by the name of \`${name}\`.`);
    if (this.program === name) return;
    this.program = name;
    this.emit('CurrentProgramSceneChanged', EventSub.Scenes, { sceneName: scene.name, sceneUuid: scene.uuid });
    this.hooks.onSceneChange?.(name);
  }

  setStream(active) {
    if (active === this.stream.active) throw new RequestError(active ? Status.OutputRunning : Status.OutputNotRunning, active ? 'The stream output is already running.' : 'The stream output is not running.');
    const transitional = active ? 'OBS_WEBSOCKET_OUTPUT_STARTING' : 'OBS_WEBSOCKET_OUTPUT_STOPPING';
    this.emit('StreamStateChanged', EventSub.Outputs, { outputActive: false, outputState: transitional });
    this.stream = { active, since: active ? Date.now() : 0, bytes: 0 };
    this.hooks.onStreamChange?.(active);
    this.emit('StreamStateChanged', EventSub.Outputs, {
      outputActive: active,
      outputState: active ? 'OBS_WEBSOCKET_OUTPUT_STARTED' : 'OBS_WEBSOCKET_OUTPUT_STOPPED',
    });
  }

  setRecord(active) {
    if (active === this.record.active) throw new RequestError(active ? Status.OutputRunning : Status.OutputNotRunning, active ? 'The record output is already running.' : 'The record output is not running.');
    const path = this.record.path;
    this.record = { active, paused: false, since: active ? Date.now() : 0, bytes: 0, path: active ? `/recordings/stub-${Date.now()}.mkv` : null };
    this.emit('RecordStateChanged', EventSub.Outputs, {
      outputActive: active,
      outputState: active ? 'OBS_WEBSOCKET_OUTPUT_STARTED' : 'OBS_WEBSOCKET_OUTPUT_STOPPED',
      outputPath: active ? null : path,
    });
  }

  timecode(since) {
    const ms = since ? Date.now() - since : 0;
    const p = (n, w = 2) => String(Math.floor(n)).padStart(w, '0');
    return `${p(ms / 3_600_000)}:${p((ms / 60_000) % 60)}:${p((ms / 1000) % 60)}.${p(ms % 1000, 3)}`;
  }

  // ---------- requests ----------

  /** Run one request; returns { requestStatus, responseData? }. */
  async handle(requestType, data, session) {
    if (!requestType || typeof requestType !== 'string') return { requestStatus: { result: false, code: Status.MissingRequestType, comment: 'Your request is missing a `requestType`' } };
    const fn = this.requests[requestType];
    if (!fn) return { requestStatus: { result: false, code: Status.UnknownRequestType, comment: `Your request type is not valid: ${requestType}` } };
    if (this.hooks.ready && !this.hooks.ready()) return { requestStatus: { result: false, code: Status.NotReady, comment: 'OBS is not ready to perform the request.' } };
    try {
      const responseData = await fn.call(this, data || {}, session);
      return responseData === undefined ? { requestStatus: { result: true, code: Status.Success } } : { requestStatus: { result: true, code: Status.Success }, responseData };
    } catch (err) {
      if (err instanceof RequestError) return { requestStatus: { result: false, code: err.code, comment: err.message } };
      return { requestStatus: { result: false, code: Status.GenericError, comment: String(err?.message || err) } };
    }
  }

  get requests() {
    return REQUESTS;
  }

  sceneList() {
    // OBS lists scenes bottom-up: sceneIndex 0 is the last one in the UI.
    const n = this.scenes.length;
    return this.scenes.map((s, i) => ({ sceneIndex: n - 1 - i, sceneName: s.name, sceneUuid: s.uuid })).reverse();
  }

  stats() {
    const h = this.hooks.health?.() || {};
    return {
      cpuUsage: h.cpu ?? 3.2,
      memoryUsage: 512.5,
      availableDiskSpace: 100_000,
      activeFps: h.fps ?? 30,
      averageFrameRenderTime: 2.1,
      renderSkippedFrames: h.skippedFrames ?? 0,
      renderTotalFrames: Math.floor(((Date.now() - this.startedAt) / 1000) * 30),
      outputSkippedFrames: h.skippedFrames ?? 0,
      outputTotalFrames: Math.floor(((Date.now() - this.startedAt) / 1000) * 30),
      webSocketSessionIncomingMessages: 0,
      webSocketSessionOutgoingMessages: 0,
    };
  }
}

const REQUESTS = {
  GetVersion() {
    return {
      obsVersion: OBS_VERSION,
      obsWebSocketVersion: OBS_WEBSOCKET_VERSION,
      rpcVersion: RPC_VERSION,
      availableRequests: Object.keys(REQUESTS),
      supportedImageFormats: ['png', 'jpg', 'jpeg', 'webp'],
      platform: process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux',
      platformDescription: 'CTD OBS stub (relay/tools/ctd-obs-stub)',
    };
  },
  GetStats(_d, session) {
    return { ...this.stats(), webSocketSessionIncomingMessages: session?.incoming ?? 0, webSocketSessionOutgoingMessages: session?.outgoing ?? 0 };
  },
  BroadcastCustomEvent(d) {
    const eventData = need(d, 'eventData', 'object');
    this.emit('CustomEvent', EventSub.General, eventData);
  },
  CallVendorRequest(d) {
    const vendorName = need(d, 'vendorName', 'string');
    const requestType = need(d, 'requestType', 'string');
    const requestData = d.requestData ?? {};
    this.vendorLog.push({ vendorName, requestType, requestData, at: Date.now() });
    if (this.vendorLog.length > 100) this.vendorLog.shift();
    const handler = this.vendors[vendorName]?.[requestType];
    // A vendor this stub doesn't model answers with an echo, so Live apps' calls can be asserted.
    const responseData = handler ? handler.call(this, requestData) : { echo: true, vendorName, requestType, requestData };
    return { vendorName, requestType, responseData };
  },
  Sleep(d) {
    const ms = Math.min(Number(d.sleepMillis ?? 0), 50_000);
    return new Promise((r) => setTimeout(() => r(undefined), ms));
  },
  GetSceneList() {
    const cur = this.scenes.find((s) => s.name === this.program);
    return {
      currentProgramSceneName: cur.name,
      currentProgramSceneUuid: cur.uuid,
      currentPreviewSceneName: null,
      currentPreviewSceneUuid: null,
      scenes: this.sceneList(),
    };
  },
  GetCurrentProgramScene() {
    const cur = this.scenes.find((s) => s.name === this.program);
    return { sceneName: cur.name, sceneUuid: cur.uuid, currentProgramSceneName: cur.name, currentProgramSceneUuid: cur.uuid };
  },
  SetCurrentProgramScene(d) {
    if (d.sceneUuid !== undefined && d.sceneName === undefined) {
      const s = this.scenes.find((x) => x.uuid === d.sceneUuid);
      if (!s) throw new RequestError(Status.ResourceNotFound, `No source was found by the UUID of \`${d.sceneUuid}\`.`);
      this.setProgram(s.name);
      return;
    }
    this.setProgram(need(d, 'sceneName', 'string'));
  },
  GetCurrentPreviewScene() {
    throw new RequestError(Status.StudioModeNotActive, 'Studio mode is not active.');
  },
  GetStudioModeEnabled() {
    return { studioModeEnabled: false };
  },
  CreateScene(d) {
    const name = need(d, 'sceneName', 'string');
    if (this.scenes.some((s) => s.name === name)) throw new RequestError(Status.ResourceAlreadyExists, 'A source already exists by that scene name.');
    const scene = { name, uuid: crypto.randomUUID() };
    this.scenes.push(scene);
    this.emit('SceneCreated', EventSub.Scenes, { sceneName: name, sceneUuid: scene.uuid, isGroup: false });
    this.emit('SceneListChanged', EventSub.Scenes, { scenes: this.sceneList() });
    return { sceneUuid: scene.uuid };
  },
  RemoveScene(d) {
    const name = need(d, 'sceneName', 'string');
    const i = this.scenes.findIndex((s) => s.name === name);
    if (i < 0) throw new RequestError(Status.ResourceNotFound, `No source was found by the name of \`${name}\`.`);
    const [scene] = this.scenes.splice(i, 1);
    if (!this.scenes.length) this.scenes.push({ name: 'Scene', uuid: crypto.randomUUID() });
    this.emit('SceneRemoved', EventSub.Scenes, { sceneName: scene.name, sceneUuid: scene.uuid, isGroup: false });
    if (this.program === name) this.setProgram(this.scenes[0].name);
    this.emit('SceneListChanged', EventSub.Scenes, { scenes: this.sceneList() });
  },
  GetSceneItemList(d) {
    const name = need(d, 'sceneName', 'string');
    if (!this.scenes.some((s) => s.name === name)) throw new RequestError(Status.ResourceNotFound, `No source was found by the name of \`${name}\`.`);
    return { sceneItems: [] };
  },
  GetInputList() {
    return { inputs: [] };
  },
  GetSourceScreenshot(d) {
    const name = need(d, 'sourceName', 'string');
    need(d, 'imageFormat', 'string');
    if (!this.scenes.some((s) => s.name === name)) throw new RequestError(Status.ResourceNotFound, `No source was found by the name of \`${name}\`.`);
    return { imageData: `data:image/png;base64,${PIXEL_PNG}` };
  },
  GetOutputList() {
    const h = this.hooks.health?.() || {};
    const out = h.outputs || {};
    return {
      outputs: ['landscape', 'vertical'].map((name) => ({
        outputName: name,
        outputKind: 'ffmpeg_muxer',
        outputWidth: name === 'landscape' ? 1280 : 720,
        outputHeight: name === 'landscape' ? 720 : 1280,
        outputActive: out[name] === 'live',
        outputFlags: { OBS_OUTPUT_AUDIO: true, OBS_OUTPUT_VIDEO: true, OBS_OUTPUT_ENCODED: true, OBS_OUTPUT_MULTI_TRACK: false, OBS_OUTPUT_SERVICE: false },
      })),
    };
  },
  GetStreamStatus() {
    const s = this.stream;
    const dur = s.active ? Date.now() - s.since : 0;
    return {
      outputActive: s.active,
      outputReconnecting: false,
      outputTimecode: this.timecode(s.since),
      outputDuration: dur,
      outputCongestion: 0,
      outputBytes: s.active ? Math.floor(dur * 750) : 0, // ~6 Mb/s
      outputSkippedFrames: this.hooks.health?.().skippedFrames ?? 0,
      outputTotalFrames: Math.floor((dur / 1000) * 30),
    };
  },
  StartStream() {
    this.setStream(true);
  },
  StopStream() {
    this.setStream(false);
  },
  ToggleStream() {
    this.setStream(!this.stream.active);
    return { outputActive: this.stream.active };
  },
  GetRecordStatus() {
    const r = this.record;
    const dur = r.active ? Date.now() - r.since : 0;
    return { outputActive: r.active, outputPaused: r.paused, outputTimecode: this.timecode(r.since), outputDuration: dur, outputBytes: r.active ? Math.floor(dur * 1000) : 0 };
  },
  StartRecord() {
    this.setRecord(true);
  },
  StopRecord() {
    const path = this.record.path;
    this.setRecord(false);
    return { outputPath: path };
  },
  ToggleRecord() {
    this.setRecord(!this.record.active);
    return { outputActive: this.record.active };
  },
};

class Session {
  constructor(obs, conn, password) {
    this.obs = obs;
    this.conn = conn;
    this.identified = false;
    this.subs = EventSub.All;
    this.incoming = 0;
    this.outgoing = 0;
    this.password = password || null;
    this.salt = crypto.randomBytes(32).toString('base64');
    this.challenge = crypto.randomBytes(32).toString('base64');
    conn.on('message', (text, binary) => this.onMessage(text, binary));
  }

  send(op, d) {
    this.outgoing++;
    this.conn.send(JSON.stringify({ op, d }));
  }

  hello() {
    const d = { obsWebSocketVersion: OBS_WEBSOCKET_VERSION, rpcVersion: RPC_VERSION };
    if (this.password) d.authentication = { challenge: this.challenge, salt: this.salt };
    this.send(OpCode.Hello, d);
  }

  event(eventType, sub, eventData) {
    if (!this.identified || !(this.subs & sub)) return;
    const d = { eventType, eventIntent: sub };
    if (eventData !== undefined) d.eventData = eventData;
    this.send(OpCode.Event, d);
  }

  async onMessage(text, binary) {
    this.incoming++;
    if (binary) return this.conn.close(CloseCode.MessageDecodeError, 'Binary messages are not supported in JSON mode.');
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return this.conn.close(CloseCode.MessageDecodeError, 'Unable to decode JSON.');
    }
    if (!msg || typeof msg !== 'object' || typeof msg.op !== 'number') return this.conn.close(CloseCode.MissingDataField, 'Your request is missing an `op`.');
    if (!msg.d || typeof msg.d !== 'object') return this.conn.close(CloseCode.MissingDataField, 'Your request is missing a `d`.');
    const { op, d } = msg;

    if (!this.identified && op !== OpCode.Identify) return this.conn.close(CloseCode.NotIdentified, 'You attempted to send a non-Identify message while not identified.');

    switch (op) {
      case OpCode.Identify: {
        if (this.identified) return this.conn.close(CloseCode.AlreadyIdentified, 'You are already Identified with the obs-websocket server.');
        if (typeof d.rpcVersion !== 'number') return this.conn.close(CloseCode.MissingDataField, 'Your payload is missing an `rpcVersion`.');
        if (d.rpcVersion !== RPC_VERSION) return this.conn.close(CloseCode.UnsupportedRpcVersion, `Your requested RPC version (${d.rpcVersion}) is not supported by this server.`);
        if (this.password) {
          if (typeof d.authentication !== 'string') return this.conn.close(CloseCode.AuthenticationFailed, 'Your payload is missing an `authentication` string, however authentication is required.');
          const want = Buffer.from(authString(this.password, this.salt, this.challenge));
          const got = Buffer.from(d.authentication);
          if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return this.conn.close(CloseCode.AuthenticationFailed, 'Authentication failed.');
        }
        if (d.eventSubscriptions !== undefined) {
          if (typeof d.eventSubscriptions !== 'number') return this.conn.close(CloseCode.InvalidDataFieldType, 'Your `eventSubscriptions` is not a number.');
          this.subs = d.eventSubscriptions;
        }
        this.identified = true;
        this.obs.hooks.log?.(`websocket session identified (subs ${this.subs})`);
        return this.send(OpCode.Identified, { negotiatedRpcVersion: RPC_VERSION });
      }
      case OpCode.Reidentify:
        if (d.eventSubscriptions !== undefined) {
          if (typeof d.eventSubscriptions !== 'number') return this.conn.close(CloseCode.InvalidDataFieldType, 'Your `eventSubscriptions` is not a number.');
          this.subs = d.eventSubscriptions;
        }
        return this.send(OpCode.Identified, { negotiatedRpcVersion: RPC_VERSION });
      case OpCode.Request: {
        if (typeof d.requestId !== 'string' && typeof d.requestId !== 'number') return this.conn.close(CloseCode.MissingDataField, 'Your request is missing a `requestId`.');
        const res = await this.obs.handle(d.requestType, d.requestData, this);
        return this.send(OpCode.RequestResponse, { requestType: d.requestType, requestId: d.requestId, ...res });
      }
      case OpCode.RequestBatch: {
        if (typeof d.requestId !== 'string' && typeof d.requestId !== 'number') return this.conn.close(CloseCode.MissingDataField, 'Your request batch is missing a `requestId`.');
        if (!Array.isArray(d.requests)) return this.conn.close(CloseCode.MissingDataField, 'Your request batch is missing a `requests` array.');
        const results = [];
        for (const r of d.requests) {
          const res = await this.obs.handle(r?.requestType, r?.requestData, this);
          const out = { requestType: r?.requestType, ...res };
          if (r?.requestId !== undefined) out.requestId = r.requestId;
          results.push(out);
          if (d.haltOnFailure && !res.requestStatus.result) break;
        }
        return this.send(OpCode.RequestBatchResponse, { requestId: d.requestId, results });
      }
      default:
        return this.conn.close(CloseCode.UnknownOpCode, `Unknown OpCode: ${op}`);
    }
  }
}
