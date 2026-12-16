// Relay Pro Max: CTD OBS run by Relay, headless, beside the Studio (docs/relay-pro/OBS.md). Where
// it is, its loopback ports, where its data and Relay's secrets for it live, whether it is on, and
// the environment it runs with. Read from Relay's environment here, not in config.ts (a contract
// file): a bad value keeps CTD OBS off with a reason on its status, it never stops Relay.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import { INHERITED } from './config.js';
import { IDENTITY_SECRET_FILE } from './identity.js';
import { writeSecretFile } from './internal-link.js';

/** Where the combined image puts CTD OBS's server (RELAY_PRO_OBS_CMD overrides it). */
export const DEFAULT_OBS_COMMAND = '/opt/ctd-obs/bin/ctd-obs-server';
/** CTD OBS's web UI, its API and GET /healthz: loopback only, never published. */
export const DEFAULT_OBS_WEB_PORT = 4860;
/** CTD OBS's obs-websocket: loopback only, never published. */
export const DEFAULT_OBS_WS_PORT = 4455;
/** Where Relay serves CTD OBS's web UI (R2's proxy); CTD OBS builds its links under it. */
export const OBS_PREFIX = '/obs';
/** The obs-websocket password's file name in DATA_DIR/obs-config. */
export const OBS_WS_PASSWORD_FILE = 'ws-password';
/** The settings key of the Settings toggle: { enabled: boolean }. */
export const OBS_SETTINGS_KEY = 'relayPro.obs';

export interface ObsConfig {
  /** RELAY_PRO_OBS=1 (on|true|yes): on whatever the Settings toggle says. */
  forced: boolean;
  /** A bad RELAY_PRO_OBS_* value: CTD OBS can't run until it is fixed. null when all is well. */
  problem: string | null;
  /** The program Relay runs (RELAY_PRO_OBS_CMD; no shell, no arguments). */
  command: string;
  webPort: number;
  wsPort: number;
  /** DATA_DIR/obs: CTD OBS's own data (CTD_OBS_DATA_DIR), 0700. */
  dataDir: string;
  /** DATA_DIR/obs-config: what Relay writes for CTD OBS (the password and identity files), 0700. */
  configDir: string;
  /** CTD_OBS_WS_PASSWORD_FILE (0600). */
  passwordFile: string;
  /** CTD_OBS_IDENTITY_FILE (0600): the secret of the signed identity header (identity.ts). */
  identityFile: string;
}

const ON = new Set(['1', 'on', 'true', 'yes']);
const NOT_FORCED = new Set(['', '0', 'off', 'false', 'no']);

function port(env: NodeJS.ProcessEnv, name: string, fallback: number): number | string {
  const raw = (env[name] ?? '').trim();
  if (raw === '') return fallback;
  const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : `${name} must be a port from 1 to 65535 (got "${env[name]}")`;
}

/**
 * RELAY_PRO_OBS (1|on|true|yes forces it on; empty|0|off|false|no leaves it to the Settings toggle),
 * RELAY_PRO_OBS_CMD (default DEFAULT_OBS_COMMAND), RELAY_PRO_OBS_WEB_PORT (4860) and
 * RELAY_PRO_OBS_WS_PORT (4455), for development machines where those are taken.
 */
export function loadObsConfig(env: NodeJS.ProcessEnv, appConfig: Pick<AppConfig, 'dataDir'>): ObsConfig {
  const dataDir = path.join(appConfig.dataDir, 'obs');
  const configDir = path.join(appConfig.dataDir, 'obs-config');
  const problems: string[] = [];
  const switchValue = (env.RELAY_PRO_OBS ?? '').trim().toLowerCase();
  const forced = ON.has(switchValue);
  if (!forced && !NOT_FORCED.has(switchValue)) problems.push(`RELAY_PRO_OBS must be 1 or 0 (got "${env.RELAY_PRO_OBS}")`);
  const web = port(env, 'RELAY_PRO_OBS_WEB_PORT', DEFAULT_OBS_WEB_PORT);
  const ws = port(env, 'RELAY_PRO_OBS_WS_PORT', DEFAULT_OBS_WS_PORT);
  if (typeof web === 'string') problems.push(web);
  if (typeof ws === 'string') problems.push(ws);
  if (typeof web === 'number' && web === ws) problems.push('RELAY_PRO_OBS_WEB_PORT and RELAY_PRO_OBS_WS_PORT must differ');
  const command = (env.RELAY_PRO_OBS_CMD ?? '').trim() || DEFAULT_OBS_COMMAND;
  return {
    forced,
    problem: problems.length ? problems.join('; ') : null,
    command,
    webPort: typeof web === 'number' ? web : DEFAULT_OBS_WEB_PORT,
    wsPort: typeof ws === 'number' ? ws : DEFAULT_OBS_WS_PORT,
    dataDir,
    configDir,
    passwordFile: path.join(configDir, OBS_WS_PASSWORD_FILE),
    identityFile: path.join(configDir, IDENTITY_SECRET_FILE),
  };
}

/** Why `command` can't be run (a path that isn't there), or null (a bare name is left to PATH). */
export function obsCommandProblem(command: string): string | null {
  if (!command.includes('/') && !command.includes('\\')) return null;
  return fs.existsSync(command) ? null : `CTD OBS was not found at ${command}; set RELAY_PRO_OBS_CMD`;
}

/** More environment for the CTD OBS child, read at every start (R3's link, R4's feeds). */
export type ObsChildEnv = () => Record<string, string | undefined>;

/** The CTD_OBS_* variables Relay always sets itself: an operator's own value never replaces them. */
export const OBS_FIXED_ENV = ['CTD_OBS_SUPERVISED', 'CTD_OBS_DATA_DIR', 'CTD_OBS_WEB_PORT', 'CTD_OBS_WEB_BASE_PATH', 'CTD_OBS_WS_PORT', 'CTD_OBS_WS_PASSWORD_FILE', 'CTD_OBS_IDENTITY_FILE'] as const;

const PINO_TO_OBS: Record<string, string> = { trace: 'debug', debug: 'debug', info: 'info', warn: 'warn', error: 'error', fatal: 'error' };

/**
 * The child's environment: what Node and the OS need (never Relay's own secrets), CTD_OBS_LOG_LEVEL
 * from LOG_LEVEL, the operator's own CTD_OBS_* settings, then `extra` (later wins), and last the
 * contract's variables (OBS_FIXED_ENV).
 */
export function obsChildEnv(
  obs: Pick<ObsConfig, 'dataDir' | 'webPort' | 'wsPort' | 'passwordFile' | 'identityFile'>,
  appConfig: Pick<AppConfig, 'logLevel'>,
  parentEnv: NodeJS.ProcessEnv,
  extra: ObsChildEnv[] = [],
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of INHERITED) if (parentEnv[name] !== undefined) env[name] = parentEnv[name];
  env.CTD_OBS_LOG_LEVEL = PINO_TO_OBS[appConfig.logLevel] ?? 'info';
  for (const [name, value] of Object.entries(parentEnv)) if (name.startsWith('CTD_OBS_') && value !== undefined && value !== '') env[name] = value;
  for (const more of extra) {
    for (const [name, value] of Object.entries(more())) if (value !== undefined) env[name] = value;
  }
  return {
    ...env,
    CTD_OBS_SUPERVISED: '1',
    CTD_OBS_DATA_DIR: obs.dataDir,
    CTD_OBS_WEB_PORT: String(obs.webPort),
    CTD_OBS_WEB_BASE_PATH: OBS_PREFIX,
    CTD_OBS_WS_PORT: String(obs.wsPort),
    CTD_OBS_WS_PASSWORD_FILE: obs.passwordFile,
    CTD_OBS_IDENTITY_FILE: obs.identityFile,
  };
}

/** CTD OBS's data directory and Relay's directory for it, made (0700) if missing. */
export function prepareObsDirs(obs: Pick<ObsConfig, 'dataDir' | 'configDir'>): void {
  for (const dir of [obs.dataDir, obs.configDir]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(dir, 0o700);
    } catch {
      // A mounted dataset this user doesn't own keeps its mode.
    }
  }
}

const PASSWORD = /^[A-Za-z0-9_-]{32,128}$/;

/** The obs-websocket password in `file`, or a new one written there (0600): 32 random bytes, base64url. Kept across restarts. */
export function ensureObsWsPassword(file: string): string {
  const existing = readObsWsPassword(file);
  if (existing) {
    try {
      fs.chmodSync(file, 0o600);
    } catch {
      /* best effort (Windows) */
    }
    return existing;
  }
  const password = crypto.randomBytes(32).toString('base64url');
  writeSecretFile(file, `${password}\n`);
  return password;
}

/** The obs-websocket password in `file`, or null when there is none (yet) or it isn't one Relay wrote. */
export function readObsWsPassword(file: string): string | null {
  try {
    const text = fs.readFileSync(file, 'utf8').trim();
    return PASSWORD.test(text) ? text : null;
  } catch {
    return null;
  }
}
