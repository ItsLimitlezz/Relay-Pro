// The local CTD OBS (RELAY PRO MAX, docs/API.md §12.4): in server mode CTD OBS runs headless inside
// the same image, as a child process Relay Pro's supervisor runs (studio/obs.ts, R1; on with
// RELAY_PRO_OBS=1 or the Settings toggle). Its obs-websocket listens on loopback only
// (127.0.0.1:CTD_OBS_WS_PORT, default 4455) with a password the supervisor writes to
// CTD_OBS_WS_PASSWORD_FILE ($DATA_DIR/obs-config/ws-password, mode 0600).
//
// Relay treats it as a built-in OBS target, the way the internal link treats "Relay Pro Studio
// (built in)" (studio/internal-link.ts):
// - It has a reserved app id, LOCAL_OBS_APP_ID ("ctd-obs-server", docs/relay-pro/MAX-INTEGRATION.md).
//   No token can register that id (PUT /apps/ctd-obs-server answers 409 app_owned) or open an OBS
//   uplink under it, so no app can pose as it or take it over, and nothing can revoke it.
// - Phones reach it on GET /api/v1/obs/socket (the default while server mode is on and CTD OBS is
//   running) or by picking it on GET /api/v1/apps/ctd-obs-server/obs/socket, exactly as they reach a
//   desktop OBS: obs-websocket 5 passes through unchanged, the Hello carries no challenge, and Relay
//   answers CTD OBS's challenge with the password from the file (read on every connect, so a rotated
//   password applies to the next session; never logged, never stored anywhere else).
// - It serves every profile, like a dialled OBS (one OBS per server); the profile rules for desktop
//   uplinks (obs-uplink.ts uplinkServes) are unchanged.

import fs from 'node:fs';
import type { ObsLocalInfo } from '../../../shared/api.js';
import type { ApiTokenInfo } from '../../../shared/types.js';
import type { Obs } from '../studio/obs.js';

/** The built-in local CTD OBS's app id (reserved: no token can register it). */
export const LOCAL_OBS_APP_ID = 'ctd-obs-server';
/** Its name in the target list and Settings → API. */
export const LOCAL_OBS_NAME = 'CTD OBS (server)';
export const LOCAL_OBS_HOST = '127.0.0.1';
/**
 * The name of the built-in token the CTD OBS child will call Relay with (CTD_OBS_RELAY_TOKEN_FILE,
 * docs/relay-pro/MAX-INTEGRATION.md → Names). Not issued yet: see mayRegisterLocalObs.
 */
export const LOCAL_OBS_TOKEN_NAME = 'Relay Pro Max OBS (built in)';

/**
 * Whether `token` may register the reserved app id LOCAL_OBS_APP_ID. Today no token may: the id is
 * reserved and nothing holds it.
 *
 * THE SEAM FOR THE BUILT-IN TOKEN (a later lane; modelled on studio/internal-link.ts): that lane
 * issues the token named LOCAL_OBS_TOKEN_NAME, writes its secret to
 * $DATA_DIR/obs-config/relay-internal.token (0600), records its id in a setting, and makes this
 * one function answer true for exactly that token id (as isBuiltinToken does for the Studio's).
 * Nothing else has to change for the child to register as `ctd-obs-server`: api/hub.ts asks here.
 */
export function mayRegisterLocalObs(_token: Pick<ApiTokenInfo, 'id'>): boolean {
  return false;
}
/** A password file larger than this isn't a password file. */
const MAX_PASSWORD_FILE_BYTES = 4096;

/** Where the local CTD OBS's settings come from: R1's supervisor in the app, a fixed config in tests. */
export interface LocalObsSource {
  /** Server mode: Relay runs CTD OBS (RELAY_PRO_OBS=1 or the Settings toggle). */
  enabled(): boolean;
  /** CTD OBS is up (the supervisor's state is 'running'): only then is it the default. */
  running(): boolean;
  port(): number;
  /** Absolute path of the obs-websocket password file, or null (CTD OBS runs without a password). */
  passwordFile(): string | null;
}

export interface LocalObsConfig {
  enabled: boolean;
  /** Default: same as enabled. */
  running?: boolean;
  port: number;
  passwordFile: string | null;
}

/** The supervisor's view (studio/obs.ts obsOf()); no CTD OBS bound (tests, tools) = server mode off. */
export function supervisorSource(obs: () => Pick<Obs, 'status' | 'config'> | null): LocalObsSource {
  return {
    enabled: () => obs()?.status().enabled ?? false,
    running: () => obs()?.status().state === 'running',
    port: () => obs()?.config.wsPort ?? 4455,
    passwordFile: () => obs()?.config.passwordFile ?? null,
  };
}

export function fixedSource(c: LocalObsConfig): LocalObsSource {
  return { enabled: () => c.enabled, running: () => c.running ?? c.enabled, port: () => c.port, passwordFile: () => c.passwordFile };
}

/** The password file can't be used: missing, unreadable, or readable by others. Carries a sentence for people. */
export class LocalObsPasswordError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LocalObsPasswordError';
  }
}

/**
 * CTD OBS's obs-websocket password, read from `file` now. Throws LocalObsPasswordError when the
 * file is missing, empty, too large, or (POSIX) readable or writable by anyone but its owner: a
 * password others can read isn't used.
 */
export function readLocalObsPassword(file: string): string {
  let st: fs.Stats;
  try {
    st = fs.statSync(file);
  } catch {
    throw new LocalObsPasswordError("CTD OBS's WebSocket password file is missing: restart CTD OBS in Settings.");
  }
  if (!st.isFile() || st.size > MAX_PASSWORD_FILE_BYTES) throw new LocalObsPasswordError("CTD OBS's WebSocket password file isn't a password file.");
  if (process.platform !== 'win32' && (st.mode & 0o077) !== 0) {
    throw new LocalObsPasswordError("CTD OBS's WebSocket password file is readable by others (it must be 0600): restart CTD OBS.");
  }
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8').trim();
  } catch {
    throw new LocalObsPasswordError("CTD Relay can't read CTD OBS's WebSocket password file.");
  }
  if (!text) throw new LocalObsPasswordError("CTD OBS's WebSocket password file is empty: restart CTD OBS in Settings.");
  return text;
}

export class LocalObs {
  constructor(private source: LocalObsSource) {}

  /** Replace where the settings come from (tests: a fixed config). */
  configure(c: LocalObsConfig): void {
    this.source = fixedSource(c);
  }

  /** Server mode is on: the local CTD OBS can be picked. */
  get enabled(): boolean {
    return this.source.enabled();
  }

  /** Server mode is on and CTD OBS is up: /obs/socket goes to it. */
  get isDefault(): boolean {
    return this.source.enabled() && this.source.running();
  }

  get port(): number {
    return this.source.port();
  }

  target(): { host: string; port: number } {
    return { host: LOCAL_OBS_HOST, port: this.source.port() };
  }

  /** The password from the file, read now; null when no file is configured. Throws LocalObsPasswordError. */
  password(): string | null {
    const file = this.source.passwordFile();
    return file ? readLocalObsPassword(file) : null;
  }

  info(sessions: number): ObsLocalInfo {
    return { appId: LOCAL_OBS_APP_ID, name: LOCAL_OBS_NAME, enabled: this.enabled, running: this.isDefault, port: this.port, sessions };
  }
}
