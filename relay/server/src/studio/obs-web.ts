// CTD OBS Web behind Relay (RELAY PRO MAX, lane R2): where its loopback web server is, the secret
// file its identity header is signed with, and the binding the /obs/ proxy (obs-routes.ts) finds it
// by. Relay Pro supervises CTD OBS as it does Overlay (lane R1: the supervisor spawns it and writes
// the secret file); this file is the joint between that supervisor and the proxy, and it never
// starts anything itself.
//
// Contract (docs/relay-pro/STUDIO.md → CTD OBS Web):
// - CTD OBS Web listens on loopback, port CTD_OBS_WEB_PORT (default 4860), and serves under its
//   base path CTD_OBS_WEB_BASE_PATH=/obs: Relay forwards /obs/… to it as it is (the prefix kept).
// - It answers GET /healthz on that port (the supervisor's readiness check; never proxied).
// - It trusts only Relay's signed identity header (identity.ts, audience 'ctd-obs'), with the
//   secret in the file CTD_OBS_IDENTITY_FILE names.
// Read from Relay's environment here, not in config.ts (a contract file): a bad value turns the
// proxy's target off with a reason, it never stops Relay.

import path from 'node:path';
import type { User } from '../../../shared/types.js';
import { createObsIdentity, identitySecretFile, type StudioIdentity } from './identity.js';

/** Where Relay serves CTD OBS Web, and CTD OBS Web's own base path (the same: forwarded as it is). */
export const OBS_PREFIX = '/obs';
export const DEFAULT_OBS_WEB_PORT = 4860;
/** The child's variables (set by the supervisor, R1). */
export const OBS_WEB_PORT_ENV = 'CTD_OBS_WEB_PORT';
export const OBS_WEB_BASE_PATH_ENV = 'CTD_OBS_WEB_BASE_PATH';
export const OBS_IDENTITY_FILE_ENV = 'CTD_OBS_IDENTITY_FILE';
/** The secret's default place: DATA_DIR/ctd-obs-config/relay-identity.key (never Overlay's overlay-config). */
export const OBS_CONFIG_DIR = 'ctd-obs-config';

export interface ObsWebConfig {
  /** False when CTD_OBS=off, or a setting is bad (`problem` says which). */
  enabled: boolean;
  problem: string | null;
  port: number;
  basePath: typeof OBS_PREFIX;
  identityFile: string;
}

const OFF = new Set(['off', 'false', '0', 'no']);
const ON = new Set(['', 'on', 'true', '1', 'yes']);

/** CTD_OBS (on by default; off|false|0|no turns it off), CTD_OBS_WEB_PORT (4860), CTD_OBS_IDENTITY_FILE. */
export function loadObsWebConfig(env: NodeJS.ProcessEnv, dataDir: string): ObsWebConfig {
  const identityFile = env[OBS_IDENTITY_FILE_ENV]?.trim() ? path.resolve(env[OBS_IDENTITY_FILE_ENV]!.trim()) : identitySecretFile(path.join(dataDir, OBS_CONFIG_DIR));
  const base = { basePath: OBS_PREFIX, identityFile } as const;
  const rawPort = (env[OBS_WEB_PORT_ENV] ?? '').trim();
  const port = rawPort === '' ? DEFAULT_OBS_WEB_PORT : /^\d+$/.test(rawPort) ? Number(rawPort) : NaN;
  const sw = (env.CTD_OBS ?? '').trim().toLowerCase();
  if (OFF.has(sw)) return { ...base, enabled: false, problem: null, port: Number.isInteger(port) ? port : DEFAULT_OBS_WEB_PORT };
  if (!ON.has(sw)) return { ...base, enabled: false, problem: `CTD_OBS must be on or off (got "${env.CTD_OBS}")`, port: DEFAULT_OBS_WEB_PORT };
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ...base, enabled: false, problem: `${OBS_WEB_PORT_ENV} must be a port from 1 to 65535 (got "${env[OBS_WEB_PORT_ENV]}")`, port: DEFAULT_OBS_WEB_PORT };
  }
  const basePath = env[OBS_WEB_BASE_PATH_ENV]?.trim();
  if (basePath && basePath.replace(/\/+$/, '') !== OBS_PREFIX) {
    return { ...base, enabled: false, problem: `${OBS_WEB_BASE_PATH_ENV} must be ${OBS_PREFIX} (Relay serves CTD OBS Web only there; got "${basePath}")`, port };
  }
  return { ...base, enabled: true, problem: null, port };
}

/** What the supervisor (R1) says about CTD OBS; the proxy only needs whether it should be up. */
export interface ObsWebStatus {
  state: 'starting' | 'running' | 'restarting' | 'stopped' | 'disabled' | string;
  restarts?: number;
}

/** What the /obs/ proxy needs: where CTD OBS Web is, its status (null: turned off), and the signer. */
export interface ObsWeb {
  readonly config: ObsWebConfig;
  readonly identity: StudioIdentity;
  status(): ObsWebStatus | null;
}

export interface CreateObsWebOptions {
  env?: NodeJS.ProcessEnv;
  dataDir: string;
  users: () => readonly Pick<User, 'id' | 'role' | 'createdAt'>[];
  /** The supervisor's status (R1); without one, CTD OBS counts as not running. */
  status?: () => ObsWebStatus | null;
  /** Overlay's identity file, which CTD OBS's must never be. */
  overlayIdentityFile?: string;
}

/**
 * The /obs/ proxy's view of CTD OBS. The supervisor (R1) calls identity.ensure() before each start
 * (or writes the file itself: ensure() then reads it), passes `CTD_OBS_IDENTITY_FILE=identity.file`
 * to the child, and gives its status here; then bindObsWeb(services, it).
 */
export function createObsWeb(opts: CreateObsWebOptions): ObsWeb {
  const config = loadObsWebConfig(opts.env ?? process.env, opts.dataDir);
  const identity = createObsIdentity({ file: config.identityFile, users: opts.users, overlayFile: opts.overlayIdentityFile });
  return {
    config,
    identity,
    status: () => (!config.enabled ? null : opts.status ? opts.status() : { state: 'stopped' }),
  };
}

const bound = new WeakMap<object, ObsWeb>();

export function bindObsWeb(services: object, obs: ObsWeb): void {
  bound.set(services, obs);
}

/** The CTD OBS Web of these services, or null when none is bound (not installed, or tests). */
export function obsWebOf(services: object): ObsWeb | null {
  return bound.get(services) ?? null;
}
