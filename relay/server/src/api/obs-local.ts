// The local CTD OBS (RELAY MAX, docs/API.md §12.4): in server mode CTD OBS runs headless inside
// the same image, as a child process Relay Pro's supervisor runs (studio/obs.ts, R1; on with
// RELAY_PRO_OBS=1 or the Settings toggle). Its obs-websocket listens on loopback only
// (127.0.0.1:CTD_OBS_WS_PORT, default 4455) with a password the supervisor writes to
// CTD_OBS_WS_PASSWORD_FILE ($DATA_DIR/obs-config/ws-password, mode 0600).
//
// Relay treats it as a built-in OBS target, the way the internal link treats "Relay Pro Studio
// (built in)" (studio/internal-link.ts):
// - It has a reserved app id, LOCAL_OBS_APP_ID ("ctd-obs-server", docs/relay-pro/MAX-INTEGRATION.md).
//   Only the built-in token Relay issues for the child (studio/obs-link.ts) can register that id
//   (PUT /apps/ctd-obs-server answers 409 app_owned to every other token), and no token, that one
//   included, can open an OBS uplink under it: so no app can pose as it or take it over.
// - Phones reach it on GET /api/v1/obs/socket (the default while server mode is on and CTD OBS is
//   running) or by picking it on GET /api/v1/apps/ctd-obs-server/obs/socket, exactly as they reach a
//   desktop OBS: obs-websocket 5 passes through unchanged, the Hello carries no challenge, and Relay
//   answers CTD OBS's challenge with the password (read for every connection, so a new password
//   applies to the next session; never logged, never stored anywhere else, never sent to anyone).
// - It serves every profile, like a dialled OBS (one OBS per server); the profile rules for desktop
//   uplinks (obs-uplink.ts uplinkServes) are unchanged.
//
// Everything Relay knows of the child is R1's (obsOf(services)): whether server mode is on and
// whether the child runs (status()), the port (config.wsPort) and the password (wsPassword()).
// Nothing of it is kept or looked up a second way here. This file adds the two rules of the local
// link: which OBS a session reaches when more than one can be reached (chooseObs, the one function
// that decides), and that the local dial connects to loopback and nowhere else (assertLoopback).

import type { ObsLocalInfo } from '../../../shared/api.js';
import type { ApiTokenInfo } from '../../../shared/types.js';
import type { SettingsRepo } from '../services.js';
import type { Obs } from '../studio/obs.js';
import { classifyIp } from '../tls/public-ip.js';
import { SWITCHER, VIDEO } from '../../../shared/words.js';

/** The built-in local CTD OBS's app id (reserved: no token can register it). */
export const LOCAL_OBS_APP_ID = 'ctd-obs-server';
/** Its name in the target list and Settings → API. */
export const LOCAL_OBS_NAME = SWITCHER;
/** The only address the local dial connects to. */
export const LOCAL_OBS_HOST = '127.0.0.1';
/**
 * The name of the built-in token the CTD OBS child calls Relay with (CTD_OBS_RELAY_TOKEN_FILE,
 * docs/relay-pro/MAX-INTEGRATION.md → Names). Issued by studio/obs-link.ts while server mode is on.
 */
export const LOCAL_OBS_TOKEN_NAME = `Relay Max ${VIDEO} (built in)`;
/** Settings key: `{ tokenId }` of that built-in token. No row while server mode is off. */
export const LOCAL_OBS_TOKEN_SETTING = 'obs.internalToken';

/** The id of the built-in token of the CTD OBS on this server, or null (none issued: server mode is off). */
export function localObsTokenId(settings: Pick<SettingsRepo, 'get'> | undefined): string | null {
  if (!settings) return null;
  try {
    const v = settings.get<{ tokenId?: unknown } | null>(LOCAL_OBS_TOKEN_SETTING, null);
    return v && typeof v.tokenId === 'string' && v.tokenId ? v.tokenId : null;
  } catch {
    return null;
  }
}

/** Whether `tokenId` is the built-in token of the CTD OBS on this server (as isBuiltinToken says it of the Studio's). */
export function isLocalObsToken(settings: Pick<SettingsRepo, 'get'> | undefined, tokenId: string): boolean {
  return localObsTokenId(settings) === tokenId;
}

/**
 * Whether `token` may register the reserved app id LOCAL_OBS_APP_ID: only the built-in token of
 * the CTD OBS on this server, by its id (the setting LOCAL_OBS_TOKEN_SETTING, written by
 * studio/obs-link.ts when it issues the token). Every other token, and every token while none is
 * issued (server mode off, or no settings given), gets false: api/hub.ts then answers 409
 * `app_owned`, so no app can pose as the server's OBS or take the id over.
 */
export function mayRegisterLocalObs(token: Pick<ApiTokenInfo, 'id'>, settings?: Pick<SettingsRepo, 'get'>): boolean {
  return isLocalObsToken(settings, token.id);
}

/** A host that can only be this machine: 127.0.0.0/8, ::1 (also as an IPv4-mapped address, in any spelling) or `localhost`. */
export function isLoopbackHost(host: string): boolean {
  const h = host.trim().toLowerCase();
  return h === 'localhost' || classifyIp(h) === 'loopback';
}

/** The local dial was about to connect somewhere that is not this machine. A bug, never a setting. */
export class LocalObsNotLoopbackError extends Error {
  constructor() {
    // No host in the text: it is logged, and it would be the one thing worth knowing to misuse it.
    super('The local CTD OBS link only connects to loopback; this target is not loopback and was refused.');
    this.name = 'LocalObsNotLoopbackError';
  }
}

/**
 * The rule of the local link: it connects to loopback and nowhere else. Called with the target right
 * before the socket is made (obs-relay.ts), whatever gave the target. Throws LocalObsNotLoopbackError.
 */
export function assertLoopback(target: { host: string; port: number }): void {
  if (!isLoopbackHost(target.host) || !Number.isInteger(target.port) || target.port < 1 || target.port > 65535) throw new LocalObsNotLoopbackError();
}

// ---------------------------------------------------------------------------
// Which OBS: the one function that decides
// ---------------------------------------------------------------------------

/** What can be reached when a session starts, as chooseObs sees it. */
export interface ObsReach {
  /** The CTD OBS on this server, from R1's supervisor. */
  local: {
    /** Server mode is on (obs.status().enabled). */
    enabled: boolean;
    /** The child's state is `running` (never true while server mode is off). */
    running: boolean;
    /** Its obs-websocket port on loopback (obs.config.wsPort). */
    port: number;
  };
  /**
   * A CTD OBS plugin's uplink the caller may use is connected: for a pick, the picked one; else the
   * one the profile rules choose (obs-uplink.ts pick()).
   */
  uplink: boolean;
  /** The address dial-in would connect to (Settings, the plugin's share, where OBS streams from), or null. */
  dial: { host: string; port: number } | null;
  /** The phone asked for one OBS by app id: the server's (`local`) or a desktop plugin's (`uplink`). Null: it did not pick. */
  pick: 'local' | 'uplink' | null;
}

/**
 * Where a session goes, or why it goes nowhere:
 * - `local-down`: server mode is on and the child is not running; nothing else can be reached
 *   (or the child was picked). Close code 4101: the phone tries again.
 * - `local-off`: the child was picked while server mode is off. 4100.
 * - `picked-gone`: the picked desktop OBS has no uplink the caller may use. 4100.
 * - `none`: server mode is off and no OBS is set up. 4100, as before Relay Max.
 */
export type ObsChoice = { via: 'local' | 'uplink' | 'dial' } | { via: null; why: 'local-down' | 'local-off' | 'picked-gone' | 'none' };

/** Dial-in's address is the child's own obs-websocket: the local link's, never dial-in's. */
export function dialIsLocalChild(r: Pick<ObsReach, 'local' | 'dial'>): boolean {
  return r.local.enabled && r.dial !== null && r.dial.port === r.local.port && isLoopbackHost(r.dial.host);
}

/**
 * THE ONE FUNCTION THAT DECIDES which OBS a session reaches (docs/relay-pro/MAX-INTEGRATION.md →
 * OBS control). Pure: obs-relay.ts gathers what can be reached and acts on the answer.
 *
 * A phone that picked an OBS gets that one or nothing, never another in its place. Otherwise, in
 * this order:
 * 1. the CTD OBS on this server, when server mode is on and the child is running;
 * 2. a CTD OBS plugin's uplink (a desktop CTD OBS keeps its uplink in server mode: it is not
 *    disconnected, it is just not the one chosen while the server's runs);
 * 3. dial-in, but never to the child's own obs-websocket: that port is reached as (1) or not at all,
 *    so the child is only ever dialled while it runs and only with its own password.
 * With server mode off (1) never applies and the answer is what it was before Relay Max.
 */
export function chooseObs(r: ObsReach): ObsChoice {
  const localUp = r.local.enabled && r.local.running;
  if (r.pick === 'local') return localUp ? { via: 'local' } : { via: null, why: r.local.enabled ? 'local-down' : 'local-off' };
  if (r.pick === 'uplink') return r.uplink ? { via: 'uplink' } : { via: null, why: 'picked-gone' };
  if (localUp) return { via: 'local' };
  if (r.uplink) return { via: 'uplink' };
  if (r.dial && !dialIsLocalChild(r)) return { via: 'dial' };
  return { via: null, why: r.local.enabled ? 'local-down' : 'none' };
}

// ---------------------------------------------------------------------------
// R1's service, as the router reads it
// ---------------------------------------------------------------------------

/** What the local link reads of R1's CTD OBS service (studio/obs.ts). */
export type LocalObsService = Pick<Obs, 'status' | 'config' | 'wsPassword'>;

/**
 * The CTD OBS on this server as the OBS relay sees it: a view of R1's service, read anew at every
 * call (nothing is cached: the switch, the child's state and the password file all change while
 * Relay runs). No CTD OBS bound (tests, tools) is server mode off.
 */
export class LocalObs {
  constructor(private readonly obs: () => LocalObsService | null) {}

  /** Server mode is on (RELAY_PRO_OBS=1 or the Settings toggle): the local CTD OBS can be picked. */
  get enabled(): boolean {
    return this.obs()?.status().enabled === true;
  }

  /**
   * Server mode is on and the child's state is `running`: the only time Relay connects to it.
   * `starting` does not count (the child has not answered /healthz yet, so OBS inside it is not
   * up), nor `restarting` or `stopped`.
   */
  get running(): boolean {
    const status = this.obs()?.status();
    return status?.enabled === true && status.state === 'running';
  }

  /**
   * Whether a token limited to `profileId` (null: every profile) may reach the local CTD OBS: it
   * runs ONE profile's show, so only that profile's tokens and every-profile tokens. A token of
   * another profile never sees it (GET /obs/targets), is never routed to it, and cannot pick it.
   */
  serves(profileId: string | null): boolean {
    if (profileId === null) return true;
    const status = this.obs()?.status();
    return status?.enabled === true && status.profileId === profileId;
  }

  /** The child's obs-websocket port (R1's config.wsPort). */
  get port(): number {
    return this.obs()?.config.wsPort ?? 0;
  }

  /** For chooseObs. */
  reach(): ObsReach['local'] {
    const status = this.obs()?.status();
    const enabled = status?.enabled === true;
    return { enabled, running: enabled && status.state === 'running', port: this.port };
  }

  /** Where the local dial connects: loopback, the child's port. */
  target(): { host: string; port: number } {
    return { host: LOCAL_OBS_HOST, port: this.port };
  }

  /**
   * The obs-websocket password, read from R1's file now (obs.wsPassword()). Null when there is no
   * usable one: before the child first started, or the file is missing or isn't one Relay wrote.
   * Never log it.
   */
  password(): string | null {
    return this.obs()?.wsPassword() ?? null;
  }

  /** For the admin's status (GET /api/obs-relay → `local`), while server mode is on. No secret, no path. */
  info(sessions: number): ObsLocalInfo {
    return { appId: LOCAL_OBS_APP_ID, name: LOCAL_OBS_NAME, enabled: this.enabled, running: this.running, port: this.port, sessions };
  }
}
