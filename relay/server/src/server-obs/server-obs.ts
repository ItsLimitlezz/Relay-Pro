// CTD OBS on this server (Relay Pro Max): the seam between the Settings switch / web UI (R6) and
// the supervisor that runs CTD OBS as a child process (R1). The supervisor binds itself with
// bindServerObs(services, controller); until it does, the routes answer "not available" and the
// status reads off. Additive: nothing here changes services.ts.

import { offServerObsStatus, SERVER_OBS_ENV, type ServerObsStatus } from '../../../shared/server-obs.js';

/** What the supervisor gives the routes. */
export interface ServerObsController {
  /** The `obs` block, as GET /api/v1/status carries it. */
  status(): ServerObsStatus;
  /** Stop and start CTD OBS again. */
  restart(): Promise<void>;
  /** The effective on/off changed (Settings switch or env): start or stop CTD OBS. */
  setEnabled(enabled: boolean): Promise<void> | void;
}

const bound = new WeakMap<object, ServerObsController>();

export function bindServerObs(services: object, controller: ServerObsController): void {
  bound.set(services, controller);
}

export function serverObsOf(services: object): ServerObsController | null {
  return bound.get(services) ?? null;
}

/** Settings key the switch is stored under ({ enabled }). */
export const SERVER_OBS_SETTINGS_KEY = 'serverObs';

/** RELAY_PRO_OBS=1 (also "true"/"on"/"yes") turns server mode on regardless of the setting. */
export function serverObsEnvForced(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = (env[SERVER_OBS_ENV] ?? '').trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'on' || v === 'yes';
}

interface SettingsLike {
  get<T>(key: string, fallback: T): T;
  set(key: string, value: unknown): void;
}

/** The stored switch (off unless turned on). */
export function serverObsSetting(settings: SettingsLike): boolean {
  const stored = settings.get<unknown>(SERVER_OBS_SETTINGS_KEY, null);
  return typeof stored === 'object' && stored !== null && (stored as { enabled?: unknown }).enabled === true;
}

export function setServerObsSetting(settings: SettingsLike, enabled: boolean): void {
  settings.set(SERVER_OBS_SETTINGS_KEY, { enabled });
}

/** Server mode is on: the env forces it, or the switch is on. */
export function serverObsEnabled(settings: SettingsLike, env: NodeJS.ProcessEnv = process.env): boolean {
  return serverObsEnvForced(env) || serverObsSetting(settings);
}

/** The status block, from the supervisor when one is bound, else off. */
export function serverObsStatus(services: object, enabled: boolean): ServerObsStatus {
  const controller = serverObsOf(services);
  if (!controller) return offServerObsStatus(enabled);
  return controller.status();
}
