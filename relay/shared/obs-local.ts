// CTD OBS on the server (Relay Pro MAX, docs/SRT.md → CTD OBS on the server, API 1.23): CTD OBS runs
// headless inside the same image as Relay, as a child Relay Pro supervises. It reads the feeds
// (cameras, phones, guests coming into MediaMTX) over loopback RTSP, and publishes its landscape and
// vertical outputs back into a profile's own inputs over loopback SRT, so Relay's restreams, alerts,
// reports, transcoding and test mode work unchanged. OBS never streams to a platform itself.
//
// Nothing here needs a forwarded port: the RTSP listener is bound to 127.0.0.1 and the SRT outputs
// use the SRT listener Relay already has, addressed at 127.0.0.1.

import type { Feed } from './types.js';

/** Default TCP port of the loopback-only RTSP listener the local OBS reads feeds from (env OBS_LOCAL_RTSP_PORT; 0 = off). */
export const DEFAULT_OBS_LOCAL_RTSP_PORT = 8554;

/** The MediaMTX user the local OBS reads as (RTSP Basic auth); each feed has its own password. */
export const OBS_LOCAL_READER_USER = 'ctdobs';

/**
 * SRT latency (ms) in the loopback output addresses. Loopback has no loss, so nothing needs resending;
 * MediaMTX keeps its own floor of about 120 ms (docs/SRT.md → Measured delay) whatever is asked.
 */
export const OBS_LOCAL_SRT_LATENCY_MS = 20;

/** Who feeds a profile input. `ctd-obs-server`: the CTD OBS running inside this Relay Pro. */
export type InputSource = 'ctd-obs-server';

/** One profile input as the dashboard and reports see it (no secrets): GET /api/v1/profiles/{id}/obs/local. */
export interface ObsLocalInputState {
  feed: Feed;
  /** Marked as fed by CTD OBS (server): an admin set it, and only then may the local OBS publish here. */
  fedBy: InputSource | null;
  /** The local OBS is publishing into this input right now (its own key was let in, the feed is online). */
  publishing: boolean;
  /** When it started publishing this time (ISO), else null. */
  since: string | null;
}

/** GET /api/v1/profiles/{id}/obs/local (`status:read`): which inputs CTD OBS (server) feeds. */
export interface ObsLocalInputs {
  profileId: string;
  inputs: Record<Feed, ObsLocalInputState>;
}

/** PUT /api/v1/profiles/{id}/obs/local (`system:admin`) and PUT /api/obs-local/:profileId (admin): mark inputs. */
export interface ObsLocalInputsUpdate {
  landscape?: boolean;
  vertical?: boolean;
}

/** One feed the local OBS can read (a "CTD Relay Feed" source). */
export interface ObsLocalFeed {
  /** `feed`: a profile input fed by something else (a camera, a remote OBS); `guest`: a guest feed slot. */
  kind: 'feed' | 'guest';
  /** Landscape / vertical for `feed`, null for `guest`. */
  feed: Feed | null;
  /** The guest slot id for `guest`, null for `feed`. */
  slot: string | null;
  /** What to call it in OBS: the guest's name, or "Landscape" / "Vertical". */
  name: string;
  /** The MediaMTX path, e.g. `live/landscape`, `live/<slug>/vertical`, `guest/<slot>`. */
  path: string;
  online: boolean;
  /**
   * `rtsp://ctdobs:<password>@127.0.0.1:<port>/<path>`: TCP, read-only, this path only, loopback only
   * (a secret). Null when the RTSP listener is off.
   */
  url: string | null;
  /**
   * The same feed over loopback SRT (docs/relay-pro/MAX-INTEGRATION.md → Media: the optional
   * `srtReadUrl`): `srt://127.0.0.1:<port>?streamid=read:<path>:key=<password>&latency=20000[&passphrase=<p>]`,
   * this path's password as the key (a secret). Null when SRT is off.
   */
  srtReadUrl: string | null;
}

/** One output the local OBS publishes (its landscape or vertical canvas) into the profile's own input. */
export interface ObsLocalOutput {
  feed: Feed;
  path: string;
  /** Marked as fed by CTD OBS (server); while false, `url` is null and a publish is refused. */
  marked: boolean;
  publishing: boolean;
  /**
   * `srt://127.0.0.1:<srt port>?streamid=publish:<path>:key=<key>&latency=20000[&passphrase=<p>]`: the
   * local OBS's own publish key for this input (never the profile's OBS key), loopback SRT (a secret).
   * Null while the input isn't marked or SRT is off.
   */
  url: string | null;
}

/**
 * GET /api/v1/obs/local/media?profile=<id> (`ingest:read`, loopback peers only): everything the local
 * OBS needs. Holds secrets: never cache it, never log it. Fetch it again when `revision` changes
 * (an input marked or unmarked, SRT encryption turned on/off or its passphrase regenerated, a guest
 * feed added or removed).
 */
export interface ObsLocalMedia {
  profileId: string;
  /** Changes whenever any URL in here would; opaque. */
  revision: string;
  rtsp: { enabled: boolean; port: number | null; reason: string | null };
  srt: { enabled: boolean; port: number | null; encrypted: boolean; latencyMs: number; reason: string | null };
  /** What it reads: guest feeds of the profile, and the profile inputs NOT fed by CTD OBS (no loops). */
  feeds: ObsLocalFeed[];
  outputs: Record<Feed, ObsLocalOutput>;
}
