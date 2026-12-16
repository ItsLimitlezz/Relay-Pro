// The local CTD OBS (RELAY PRO MAX, docs/API.md §12.4): in server mode CTD OBS runs headless inside
// the same image, as a child process Relay Pro's supervisor starts. Its obs-websocket listens on
// loopback only (127.0.0.1:CTD_OBS_WS_PORT, default 4455) with a password the supervisor writes to
// CTD_OBS_WS_PASSWORD_FILE (mode 0600).
//
// Relay treats it as a built-in OBS target, the way the internal link treats "Relay Pro Studio
// (built in)" (studio/internal-link.ts):
// - It has a reserved app id, LOCAL_OBS_APP_ID ("ctd-obs-server"). No token can register that id
//   (PUT /apps/ctd-obs-server answers 409 app_owned), so no app can pose as it or take it over, and
//   nothing can revoke it.
// - Phones reach it on GET /api/v1/obs/socket (the default while server mode is on) or by picking it
//   on GET /api/v1/apps/ctd-obs-server/obs/socket, exactly as they reach a desktop OBS: obs-websocket
//   5 passes through unchanged, the Hello carries no challenge, and Relay answers CTD OBS's challenge
//   with the password from the file (read on every connect, so a password the supervisor rotates
//   applies to the next session; never logged, never stored anywhere else).
// - It serves every profile, like a dialled OBS (one OBS per server); the profile rules for desktop
//   uplinks (obs-uplink.ts pick()) are unchanged.
//
// Server mode is on when CTD_OBS_SERVER_MODE is 1/true/on/yes. The supervisor (section 1) may also
// switch it at run time with configure(), e.g. to turn it on once the child is up.

import fs from 'node:fs';
import type { ObsLocalInfo } from '../../../shared/api.js';

/** The built-in local CTD OBS's app id (reserved: no token can register it). */
export const LOCAL_OBS_APP_ID = 'ctd-obs-server';
/** Its name in the target list and Settings → API. */
export const LOCAL_OBS_NAME = 'CTD OBS (server)';
export const LOCAL_OBS_HOST = '127.0.0.1';
export const DEFAULT_LOCAL_OBS_PORT = 4455;
export const SERVER_MODE_ENV = 'CTD_OBS_SERVER_MODE';
export const LOCAL_OBS_PORT_ENV = 'CTD_OBS_WS_PORT';
export const LOCAL_OBS_PASSWORD_FILE_ENV = 'CTD_OBS_WS_PASSWORD_FILE';
/** A password file larger than this isn't a password file. */
const MAX_PASSWORD_FILE_BYTES = 4096;

export interface LocalObsConfig {
  /** Server mode: the local CTD OBS is the default OBS for phones. */
  enabled: boolean;
  port: number;
  /** Absolute path of the obs-websocket password file, or null (CTD OBS runs without a password). */
  passwordFile: string | null;
}

/** The password file can't be used: missing, unreadable, or readable by others. Carries a sentence for people. */
export class LocalObsPasswordError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LocalObsPasswordError';
  }
}

function truthy(v: string | undefined): boolean {
  return /^(1|true|on|yes)$/i.test(v?.trim() ?? '');
}

/** CTD_OBS_SERVER_MODE, CTD_OBS_WS_PORT, CTD_OBS_WS_PASSWORD_FILE. Throws on a bad port. */
export function localObsConfigFromEnv(env: NodeJS.ProcessEnv = process.env): LocalObsConfig {
  const raw = env[LOCAL_OBS_PORT_ENV]?.trim();
  let port = DEFAULT_LOCAL_OBS_PORT;
  if (raw) {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`${LOCAL_OBS_PORT_ENV} must be a port number (1–65535), got "${raw}"`);
    port = n;
  }
  const file = env[LOCAL_OBS_PASSWORD_FILE_ENV]?.trim() || null;
  return { enabled: truthy(env[SERVER_MODE_ENV]), port, passwordFile: file };
}

export class LocalObs {
  private config: LocalObsConfig;

  constructor(config: LocalObsConfig = localObsConfigFromEnv()) {
    this.config = { ...config };
  }

  /** For the supervisor: switch server mode, or point at another port or password file. */
  configure(next: Partial<LocalObsConfig>): void {
    this.config = { ...this.config, ...next };
  }

  get enabled(): boolean {
    return this.config.enabled;
  }

  get port(): number {
    return this.config.port;
  }

  target(): { host: string; port: number } {
    return { host: LOCAL_OBS_HOST, port: this.config.port };
  }

  /**
   * CTD OBS's obs-websocket password, read from the file now. Null when no file is configured.
   * Throws LocalObsPasswordError when the file is missing, empty, too large, or (POSIX) readable or
   * writable by anyone but its owner: a password others can read isn't used.
   */
  password(): string | null {
    const file = this.config.passwordFile;
    if (!file) return null;
    let st: fs.Stats;
    try {
      st = fs.statSync(file);
    } catch {
      throw new LocalObsPasswordError("CTD OBS's WebSocket password file is missing: restart Relay Pro.");
    }
    if (!st.isFile() || st.size > MAX_PASSWORD_FILE_BYTES) throw new LocalObsPasswordError("CTD OBS's WebSocket password file isn't a password file.");
    if (process.platform !== 'win32' && (st.mode & 0o077) !== 0) {
      throw new LocalObsPasswordError("CTD OBS's WebSocket password file is readable by others (it must be 0600): restart Relay Pro.");
    }
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8').trim();
    } catch {
      throw new LocalObsPasswordError("CTD Relay can't read CTD OBS's WebSocket password file.");
    }
    if (!text) throw new LocalObsPasswordError("CTD OBS's WebSocket password file is empty: restart Relay Pro.");
    return text;
  }

  info(sessions: number): ObsLocalInfo {
    return { appId: LOCAL_OBS_APP_ID, name: LOCAL_OBS_NAME, enabled: this.config.enabled, port: this.config.port, sessions };
  }
}
