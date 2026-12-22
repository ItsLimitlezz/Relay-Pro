// RELAY MAX: what a phone may ask of the CTD OBS on this server (docs/relay-pro/MAX-INTEGRATION.md
// → OBS control, docs/API.md §12.4).
//
// A desktop OBS reached through Relay gets obs-websocket 5 unchanged: it is the operator's own
// machine, and what OBS can do there is theirs to allow. The CTD OBS inside Relay Pro runs ON THE
// SERVER, as the same user as Relay. Unfiltered, obs-websocket would let any `obs:control` token
// write a file at a path of its choosing (SaveSourceScreenshot, SetRecordDirectory), read one (a
// browser or image source on a local path, then a screenshot), fill the disk (StartRecord), send
// the programme elsewhere (SetStreamServiceSettings), reach loopback listeners from a browser
// source, and call any plugin's vendor requests and hotkeys.
//
// So frames to the local CTD OBS are screened here:
// - an ALLOW-list of request types (running a show: scenes, items, audio, transitions, media,
//   studio mode, status). Everything else is answered by Relay with obs-websocket's own "cannot
//   act" status (703) and never reaches the child. Requests that take settings, a file path, a
//   URL, an output's configuration, a hotkey or a vendor name are deliberately not on it.
// - a frame is forwarded as Relay parsed it (re-serialised), never as the bytes the phone sent, so
//   the child cannot read a frame differently from the check (duplicate keys, odd encodings).
// - a frame that isn't JSON (the msgpack subprotocol is not offered) or isn't a client op closes
//   the session.
//
// Setting the scenes up is the admin's job, in CTD OBS Web under /obs/ (a signed-in admin, not a token).

import { SWITCHER } from '../../../shared/words.js';

/** obs-websocket 5 opcodes a client sends once identified. */
const OP = { reidentify: 3, request: 6, requestResponse: 7, requestBatch: 8, requestBatchResponse: 9 } as const;

/** obs-websocket RequestStatus::CannotAct. */
export const LOCAL_REQUEST_REFUSED_CODE = 703;
/** Close code for a frame Relay cannot screen (obs-websocket's own MessageDecodeError). */
export const LOCAL_FRAME_UNREADABLE_CODE = 4002;
export const LOCAL_FRAME_UNREADABLE_TEXT = 'Relay could not read that message. The CTD OBS on the server takes obs-websocket JSON only.';
/** A batch is one message; OBS has no cap of its own that Relay could rely on. */
export const LOCAL_BATCH_MAX = 100;

/**
 * Request types a phone may send to the CTD OBS on this server. Adding one is a security decision:
 * it must not take a file path, a URL, settings of an input, filter, transition, output or service,
 * a hotkey, a vendor name, or start anything that writes to the server's disk.
 */
export const LOCAL_ALLOWED_REQUESTS: ReadonlySet<string> = new Set([
  // General (read)
  'GetVersion',
  'GetStats',
  // Config (read)
  'GetSceneCollectionList',
  'GetProfileList',
  'GetVideoSettings',
  // Sources
  'GetSourceActive',
  'GetSourceScreenshot', // returned in the response; SaveSourceScreenshot (to a file) is not here
  // Scenes
  'GetSceneList',
  'GetGroupList',
  'GetCurrentProgramScene',
  'SetCurrentProgramScene',
  'GetCurrentPreviewScene',
  'SetCurrentPreviewScene',
  'GetSceneSceneTransitionOverride',
  // Inputs: what there is, and audio
  'GetInputList',
  'GetInputKindList',
  'GetSpecialInputs',
  'GetInputMute',
  'SetInputMute',
  'ToggleInputMute',
  'GetInputVolume',
  'SetInputVolume',
  'GetInputAudioBalance',
  'SetInputAudioBalance',
  'GetInputAudioSyncOffset',
  'SetInputAudioSyncOffset',
  'GetInputAudioMonitorType',
  'GetInputAudioTracks',
  // Transitions
  'GetTransitionKindList',
  'GetSceneTransitionList',
  'GetCurrentSceneTransition',
  'SetCurrentSceneTransition',
  'SetCurrentSceneTransitionDuration',
  'GetCurrentSceneTransitionCursor',
  'TriggerStudioModeTransition',
  'SetTBarPosition',
  // Filters: which there are, and on/off
  'GetSourceFilterList',
  'SetSourceFilterEnabled',
  // Scene items: what is shown, where
  'GetSceneItemList',
  'GetGroupSceneItemList',
  'GetSceneItemId',
  'GetSceneItemSource',
  'GetSceneItemEnabled',
  'SetSceneItemEnabled',
  'GetSceneItemLocked',
  'SetSceneItemLocked',
  'GetSceneItemIndex',
  'SetSceneItemIndex',
  'GetSceneItemBlendMode',
  'GetSceneItemTransform',
  'SetSceneItemTransform',
  // Outputs, stream, record: status only (Relay starts and ends the show; recording writes to the server's disk)
  'GetStreamStatus',
  'GetRecordStatus',
  'GetVirtualCamStatus',
  'GetReplayBufferStatus',
  // Media inputs
  'GetMediaInputStatus',
  'SetMediaInputCursor',
  'OffsetMediaInputCursor',
  'TriggerMediaInputAction',
  // Studio mode
  'GetStudioModeEnabled',
  'SetStudioModeEnabled',
]);

/**
 * Vendor requests (`CallVendorRequest`) a phone may send: exact `vendorName` → `requestType` pairs,
 * READ-ONLY ones only (CTD Live shows the vertical canvas through such requests). Every other
 * vendor request is refused like any request that is not on the list. Adding one is the same
 * security decision as above.
 *
 * The pairs are the documented contract of the CTD OBS side (ctd-obs
 * plugins/ctd-live-source/docs/api.md "vertical
 * preview", and the vertical canvas), 2026-12-16. None takes a file path, none writes to disk or
 * to a configuration:
 * - `ctd`: GetProgramScenes and GetKeepScenesLive read. KeepScenesLive and ReleaseScenesLive hold
 *   and end a lease that keeps multiview scenes rendering (at most 30 s, 16 scenes per client, 12
 *   in all): it costs CPU on the server for as long as it is held and saves nothing. The apps'
 *   multiview needs it.
 * - `aitum-vertical-canvas`: the four that read. NOT switch_scene, starting or stopping its
 *   stream, recording, backtrack or virtual camera, update_stream_key, update_stream_server,
 *   add_chapter, pause, unpause, save_backtrack.
 * The pictures themselves are obs-websocket's own GetSourceScreenshot (above), not a vendor request.
 */
export const LOCAL_ALLOWED_VENDOR_REQUESTS: ReadonlyMap<string, ReadonlySet<string>> = new Map<string, ReadonlySet<string>>([
  ['ctd', new Set(['GetProgramScenes', 'GetKeepScenesLive', 'KeepScenesLive', 'ReleaseScenesLive'])],
  ['aitum-vertical-canvas', new Set(['get_scenes', 'current_scene', 'status', 'version'])],
]);

/** Whether `requestData` of a CallVendorRequest names an allowed pair (exact strings, own data only). */
export function vendorRequestAllowed(requestData: unknown, allowed: ReadonlyMap<string, ReadonlySet<string>> = LOCAL_ALLOWED_VENDOR_REQUESTS): boolean {
  if (!isObject(requestData)) return false;
  const { vendorName, requestType } = requestData;
  return typeof vendorName === 'string' && typeof requestType === 'string' && allowed.get(vendorName)?.has(requestType) === true;
}

/** One request of a frame: on the list, or an allowed vendor request. */
function requestAllowed(r: Record<string, unknown>, inBatch: boolean): boolean {
  const t = r.requestType;
  if (typeof t !== 'string') return false;
  if (t === 'CallVendorRequest') return vendorRequestAllowed(r.requestData);
  return LOCAL_ALLOWED_REQUESTS.has(t) || (inBatch && BATCH_ONLY.has(t));
}

/** Only inside a batch (obs-websocket rejects it elsewhere itself). */
const BATCH_ONLY = new Set(['Sleep']);

export type LocalFrameVerdict =
  /** Send this text to the child (the frame as Relay parsed it). */
  | { act: 'forward'; text: string }
  /** Answer the phone with this text; nothing goes to the child. `refused`: the request types, for the log. */
  | { act: 'answer'; text: string; refused: string[] }
  /** End the session. */
  | { act: 'close'; code: number; reason: string };

function refusedText(type: string): string {
  return `Relay does not pass "${type}" to the server's ${SWITCHER}. Set scenes and sources up in the ${SWITCHER}, in Relay Max.`;
}

function refusal(type: string): { result: false; code: number; comment: string } {
  return { result: false, code: LOCAL_REQUEST_REFUSED_CODE, comment: refusedText(type) };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** A string for the log and for the answer: a request type is a short name, whatever was sent. */
function typeOf(v: unknown): string {
  return typeof v === 'string' ? v.slice(0, 80) : '';
}

/**
 * Screen one frame a phone sent, after Identified, for the CTD OBS on this server.
 * Pure: the caller sends, answers or closes.
 */
export function screenLocalFrame(raw: string | null): LocalFrameVerdict {
  const unreadable: LocalFrameVerdict = { act: 'close', code: LOCAL_FRAME_UNREADABLE_CODE, reason: LOCAL_FRAME_UNREADABLE_TEXT };
  if (raw === null) return unreadable;
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    return unreadable;
  }
  if (!isObject(msg) || typeof msg.op !== 'number' || !isObject(msg.d)) return unreadable;
  const d = msg.d;

  if (msg.op === OP.reidentify) return { act: 'forward', text: JSON.stringify({ op: OP.reidentify, d }) };

  if (msg.op === OP.request) {
    const type = typeOf(d.requestType);
    if (requestAllowed(d, false)) {
      return { act: 'forward', text: JSON.stringify({ op: OP.request, d }) };
    }
    const answer = { op: OP.requestResponse, d: { requestType: type, requestId: typeof d.requestId === 'string' ? d.requestId : '', requestStatus: refusal(type) } };
    return { act: 'answer', text: JSON.stringify(answer), refused: [type] };
  }

  if (msg.op === OP.requestBatch) {
    const requests = Array.isArray(d.requests) ? d.requests : null;
    if (!requests || requests.length > LOCAL_BATCH_MAX) return unreadable;
    const refused: string[] = [];
    for (const r of requests) {
      if (!isObject(r) || !requestAllowed(r, true)) refused.push(typeOf(isObject(r) ? r.requestType : null));
    }
    if (refused.length === 0) return { act: 'forward', text: JSON.stringify({ op: OP.requestBatch, d }) };
    // One request Relay won't pass: none of the batch runs (half a batch is not what was asked for).
    const first = refused[0]!;
    const results = requests.map((r) => {
      const type = typeOf(isObject(r) ? r.requestType : null);
      const id = isObject(r) && typeof r.requestId === 'string' ? { requestId: r.requestId } : {};
      return { requestType: type, ...id, requestStatus: refusal(refused.includes(type) ? type : first) };
    });
    const answer = { op: OP.requestBatchResponse, d: { requestId: typeof d.requestId === 'string' ? d.requestId : '', results } };
    return { act: 'answer', text: JSON.stringify(answer), refused };
  }

  // Not something a client sends once identified (Identify again, a server op, an unknown op).
  return unreadable;
}
