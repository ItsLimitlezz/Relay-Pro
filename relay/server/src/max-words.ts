// What Relay Max says where Relay Pro names OBS (docs/relay-pro/ONE-APP.md, rule 2). In Relay Max
// "OBS" is the one inside it, and a person never reads the engine's own name, CTD OBS. Two places need more than a sentence written both
// ways where it stands:
//
// - why a phone's control connection was closed (api/obs-reasons.ts). Those reasons are constants, passed on through several layers and
//   compared by code and tests, so they stay as they are and are put into Relay Max's words once,
//   where they leave the server (maxReason);
// - Relay's log, which Relay Max shows under Settings › Health and logs (log-view.ts). The log on
//   the container's output keeps the names that whoever runs the server searches for (maxLogText).
//
// Words only: no code decides anything on these.

import { PRODUCT_NAMES } from '../../shared/shell.js';
import { SWITCHER, VIDEO, wordsAreMax } from '../../shared/words.js';
import * as reasons from './api/obs-reasons.js';

/** Each reason in Relay Max's words. At most 123 bytes each: they are WebSocket close reasons. */
export const MAX_REASONS: ReadonlyMap<string, string> = new Map([
  [reasons.NOT_CONFIGURED_TEXT, `There is no video to control here: ${VIDEO} is switched off on this server.`],
  [reasons.SHARING_OFF_TEXT, "That computer's video program isn't shared with Relay. Turn sharing on there."],
  [reasons.AUTH_FAILED_TEXT, "That computer's video program refused Relay's password. Set it again there."],
  [reasons.NEEDS_PASSWORD_TEXT, "That computer's video program asks for a password. Share it with Relay again from there."],
  [reasons.OBS_CLOSED_TEXT, 'Video closed the connection (it stopped or restarted).'],
  [reasons.IDENTIFY_TIMEOUT_TEXT, "Video didn't answer Relay in time."],
  [reasons.UPLINK_AUTH_FAILED_TEXT, "That computer's video program refused the sign-in. Restart it there."],
  [reasons.LOCAL_UNREACHABLE_TEXT, "Video isn't answering (starting or restarting): try again in a moment."],
  [reasons.LOCAL_AUTH_FAILED_TEXT, 'Video refused its own password. Choose Restart video in Settings.'],
  [reasons.LOCAL_NO_PASSWORD_TEXT, 'Video has no usable password file. Choose Restart video in Settings.'],
  [reasons.LOCAL_OFF_TEXT, 'Video is switched off on this server.'],
  [reasons.PICKED_GONE_TEXT, "That computer isn't connected to Relay right now. Open its video program, or pick another."],
  [reasons.PHONE_BEHIND_TEXT, 'Too far behind on pictures from video.'],
  [reasons.UPLINK_DROPPED_TEXT, "That computer's connection to Relay dropped (its video program closed, or it is offline)."],
  [reasons.UPLINK_NO_HELLO_TEXT, "That computer's video program didn't answer in time."],
  [reasons.UPLINK_UNREACHABLE_TEXT, "That computer's video program doesn't accept connections. Turn its WebSocket server on there."],
  [reasons.UPLINK_FULL_TEXT, 'Too many control connections to that computer at once; close one first.'],
  [reasons.LOCAL_FRAME_UNREADABLE_TEXT, `Relay could not read that message for ${SWITCHER}.`],
]);

/** A reason as this product says it: Relay Pro's own text, or Relay Max's for it. */
export function maxReason(text: string): string {
  return wordsAreMax() ? (MAX_REASONS.get(text) ?? text) : text;
}

// Longest first: "CTD OBS (server)" before "CTD OBS" before "OBS".
const LOG_WORDS: readonly (readonly [RegExp, string])[] = [
  [/\b(?:the )?built-in (?:CTD )?OBS\b/gi, VIDEO],
  [/\b(?:the )?CTD OBS plug-?in\b/gi, "another computer's app"],
  [/\b(?:the )?CTD OBS(?: Web)?(?: \(server\))?(?: on this server)?/gi, VIDEO],
  [/\bOBS[ -]WebSocket\b/gi, 'video control'],
  [/\bobs-websocket\b/gi, 'video control'],
  [/\bStudio \(CTD Overlay\)/g, 'overlays'],
  [/\b(?:the )?CTD Overlay\b/gi, 'overlays'],
  [/\bRelay Pro\b/g, 'Relay'],
  [/\bCTD Relay\b/g, 'Relay'],
  [/\bthe Studio\b/gi, 'overlays'],
  [/(?<!\b(?:Live|YouTube) )\bStudio\b(?=[: ])/g, 'overlays'],
  [/\b[Tt]he OBS\b/g, SWITCHER],
  // What an earlier version called it, in audit entries it wrote.
  [/\b[Tt]he Switcher\b/g, SWITCHER],
  [/\bplug-?in\b/gi, 'app'],
  // The part of Relay a line is from ("[obs-relay]") and the names of its fields; not a path.
  [/(?<![\w/.-])obs(?![\w/.])/g, VIDEO],
  [/\[studio(?=[\]-])/g, '[overlays'],
];

/** A line of the log as Relay Max shows it to an admin. */
export function maxLogText(text: string): string {
  let out = text;
  for (const [re, said] of LOG_WORDS) out = out.replace(re, said);
  return out;
}

/** What an audit entry did ("obs_relay.update") and to what, as Relay Max shows it (Settings › Audit log). */
export function maxAuditEntry<T extends { action: string; detail: string | null }>(entry: T): T {
  return { ...entry, action: entry.action.replace(/(^|[._])obs(?=[._])/g, `$1${VIDEO}`).replace(/(^|[._])plugin(?=[._])/g, '$1app'), detail: entry.detail === null ? null : maxLogText(entry.detail) };
}

// References to this project's specification, "(04 §4.12, H6)", are for its makers.
const SPEC_RE = /\s*\((?:\d\d §[\d.]+|[A-Z]\d{1,2})(?:,\s*(?:\d\d §[\d.]+|[A-Z]\d{1,2}))*\)/g;

/** What an overlay template says about itself, as the first-start guide shows it (the overlay pages: overlay/src/ui/names.js inMaxWords). */
export function maxTemplateText(text: string): string {
  return text
    .replace(SPEC_RE, '')
    .replace(/\b(?:[Tt]he )?(?:CTD )?OBS(?: plug-?in)?\b/g, SWITCHER)
    .replace(/\bCTD (?:Relay|Overlay)\b|\bRelay Pro\b/g, PRODUCT_NAMES.max);
}
