// Why a phone's connection to OBS was refused or closed, in words. In a file of its own so that
// max-words.ts can hold Relay Max's wording of each without importing the relay itself.

// Close reasons are shown to people as they are (≤ 123 bytes, see closeReason).
export const NOT_CONFIGURED_TEXT = "Relay doesn't know OBS's address yet: stream to Relay once, or set it in Settings → API.";
export const SHARING_OFF_TEXT = "OBS isn't shared with Relay: turn sharing on in OBS's CTD Relay dock, and OBS's WebSocket server.";
export const AUTH_FAILED_TEXT = "OBS rejected Relay's OBS password. Fix it in Relay: Settings → API → OBS.";
export const NEEDS_PASSWORD_TEXT = 'OBS asks for a password: enter it in Relay, Settings → API → OBS.';
export const OBS_CLOSED_TEXT = 'OBS closed the connection (OBS quit or restarted).';
export const IDENTIFY_TIMEOUT_TEXT = "OBS didn't answer Relay in time.";
export const REVOKED_TEXT = 'This phone was disconnected in Relay. Scan a new code.';
export const UPLINK_AUTH_FAILED_TEXT = "OBS rejected the CTD OBS plugin's sign-in: check OBS's WebSocket password, then restart OBS.";
export const RESTARTING_TEXT = 'Relay is restarting.';
// The local CTD OBS's own reasons. "Unreachable" is the dial-in's text adapted: no address in it
// (it is always this server), and what to do is wait, not look for OBS.
export const LOCAL_UNREACHABLE_TEXT = "CTD OBS on the server isn't answering (starting or restarting): try again in a moment.";
export const LOCAL_AUTH_FAILED_TEXT = 'CTD OBS on the server rejected its WebSocket password: restart CTD OBS in Settings.';
export const LOCAL_NO_PASSWORD_TEXT = "CTD OBS on the server has no usable WebSocket password file: restart CTD OBS in Settings.";
export const LOCAL_OFF_TEXT = "CTD OBS isn't running on the server (server mode is off): pick another OBS.";
export const PICKED_GONE_TEXT = "That OBS isn't connected to Relay right now: open OBS with the CTD OBS plugin, or pick another OBS.";
export const PHONE_BEHIND_TEXT = 'Too far behind on frames from OBS.';

// The plugin's uplink (obs-uplink.ts).
export const UPLINK_DROPPED_TEXT = "The CTD OBS plugin's connection to Relay dropped (OBS closed or offline).";
export const UPLINK_NO_HELLO_TEXT = "OBS didn't answer through the CTD OBS plugin in time.";
export const UPLINK_UNREACHABLE_TEXT = "The CTD OBS plugin can't reach OBS's WebSocket server: turn it on in OBS, Tools → WebSocket Server Settings.";
export const UPLINK_FULL_TEXT = 'Too many OBS sessions through the CTD OBS plugin at once; close one first.';

// The local CTD OBS's request filter (obs-local-requests.ts).
export const LOCAL_FRAME_UNREADABLE_TEXT = 'Relay could not read that message. The CTD OBS on the server takes obs-websocket JSON only.';
