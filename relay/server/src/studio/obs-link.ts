// Relay Max: the built-in connection between the CTD OBS child and Relay
// (docs/relay-pro/MAX-INTEGRATION.md → "For Lucia: the built-in connection as built"). No pairing:
// while CTD OBS on this server is on, Relay issues (or reuses) an API token for it, writes the
// secret to a file only the two processes read, and tells the child where Relay's API is, which
// file holds the token and which profile it runs. Modelled on the Studio's internal link
// (internal-link.ts), and on the same loopback listener: no second one is opened.
//
// OFF MEANS INERT. Whether CTD OBS is on is R1's to say (obsOf(services).status().enabled) and is
// asked, never kept. While it is off there is no token row, no token file, no mark made by Relay
// and nothing in Settings → API; switching it off REMOVES the token (row and file) and the hub
// entry it registered, rather than leaving them to go stale: a credential that works should not
// outlive what it is for, and a file nobody rewrites would hold a secret for a child that no
// longer runs.
//
// The token
// - Named LOCAL_OBS_TOKEN_NAME ("Relay Max OBS (built in)"), every profile, OBS_LINK_SCOPES.
//   Stored like any token (only its SHA-256 in app.db); its id is in the setting
//   LOCAL_OBS_TOKEN_SETTING ('obs.internalToken') so Relay knows which one it is.
// - Bound to the reserved hub app id `ctd-obs-server` both ways: it is the only token that may
//   register that id (api/obs-local.ts mayRegisterLocalObs), and that id is the only one it may
//   register (api/hub.ts).
// - It works on the loopback internal link and nowhere else: on any other listener (Relay's own
//   port, the LAN port, the tunnel) it is refused with 403 `internal_only` (api/v1.ts).
// - Issued, or reused, at every start of the child (childEnv below is what R1's supervisor calls
//   then), so it is there exactly when something can use it. The secret is in
//   `$DATA_DIR/obs-config/relay-internal.token` (0600, in R1's 0700 directory), written with a
//   temp file and a rename, so the child never reads half of it. A secret in the file that still
//   verifies as the stored token is reused (scopes topped up when this version needs more);
//   anything else (no file, a token deleted from the database, a restored backup) gets a new token,
//   the old row is deleted and the file rewritten. The child re-reads the file when Relay answers
//   401.
// - Not revocable by mistake: Settings → API shows it as built in, without Revoke; DELETE
//   /api/tokens/<id> answers 409 `builtin_token`; the hub never supersedes it. To rotate it:
//   delete the token file and restart CTD OBS (Settings → OBS → Restart), or restart Relay Pro.
//
// The profile CTD OBS runs
// - An admin's setting (OBS_PROFILE_SETTING, 'relayPro.obs.profile'), changed with PUT
//   /api/system/obs/profile and only while both the profile it runs and the new one are offline.
//   Not set: what the container says (CTD_OBS_RELAY_PROFILE), else the default profile.
// - Given to the child as CTD_OBS_RELAY_PROFILE with obs.addChildEnv, so R1's feedsProfile() and
//   status().profileId (the one place that says which profile CTD OBS feeds) follow it from the
//   child's next start.
// - Both of its inputs are marked as fed by CTD OBS (server) when server mode is switched on for it
//   (media/obs-local.ts), once: an admin who unmarks one afterwards is not overruled. Never while
//   that profile is live; then it is done when its show has ended.

import fs from 'node:fs';
import path from 'node:path';
import type { Logger } from 'pino';
import { DEFAULT_PROFILE_ID, FEEDS, type ApiScope, type ApiTokenInfo } from '../../../shared/types.js';
import { isLoopbackHost, LOCAL_OBS_NAME, LOCAL_OBS_TOKEN_NAME, LOCAL_OBS_TOKEN_SETTING, localObsTokenId } from '../api/obs-local.js';
import { ObsLocalLiveError, obsLocalOf } from '../media/obs-local.js';
import type { ApiTokensRepo, AppServices, AuditRepo, SettingsRepo } from '../services.js';
import { internalLinkUrl, writeSecretFile } from './internal-link.js';
import { obsOf, serverObsFeedChanged, type ObsChildEnv, type ObsChildEnvVars, type ObsStatus } from './obs.js';
import { SWITCHER, VIDEO } from '../../../shared/words.js';

/** The token file's name in DATA_DIR/obs-config (R1's directory for the child, 0700). */
export const OBS_TOKEN_FILE = 'relay-internal.token';
/**
 * What pairing gives the CTD OBS plugin today (docs/API.md §9.4 and §14: status, chat, ingest, the
 * hub, OBS events and show profiles; `feeds:watch` is what it asks for its dock's live preview), and
 * `overlays:render`, which no other token can have: where its Overlay sources draw from.
 * Not `obs:control` (it is the OBS that is controlled), `reports:read` or `system:admin`. No scope
 * here starts a show, changes auto go-live or reaches /obs/: no token can.
 */
export const OBS_LINK_SCOPES: readonly ApiScope[] = ['status:read', 'chat:read', 'ingest:read', 'apps:read', 'apps:write', 'obs:write', 'show:read', 'show:write', 'show:secrets', 'feeds:watch', 'overlays:render'];
/** Settings key: `{ profileId }`, the profile an admin chose for the CTD OBS on this server. */
export const OBS_PROFILE_SETTING = 'relayPro.obs.profile';
/** Settings key: `{ profileId }`, the profile whose inputs Relay marked when server mode was switched on. No row while it is off. */
export const OBS_MARKED_SETTING = 'obsLocal.markedFor';

export function obsTokenFile(configDir: string): string {
  return path.join(configDir, OBS_TOKEN_FILE);
}

/** The child was about to be given an address of Relay's API that is not on this machine. A bug, never a setting. */
export class ObsLinkNotLoopbackError extends Error {
  constructor() {
    super("The built-in link of CTD OBS only uses Relay's loopback address; this address is not loopback and was refused.");
    this.name = 'ObsLinkNotLoopbackError';
  }
}

/**
 * The address of Relay's API as the child is given it: plain HTTP, a loopback host, /api/v1.
 * Anything else throws ObsLinkNotLoopbackError: the token would be sent wherever it points.
 */
export function obsRelayUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new ObsLinkNotLoopbackError();
  }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (u.protocol !== 'http:' || !isLoopbackHost(host) || u.username !== '' || u.password !== '' || u.pathname !== '/api/v1' || u.search !== '' || u.hash !== '') throw new ObsLinkNotLoopbackError();
  return url;
}

function readSecretFile(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return null;
  }
}

export interface ObsTokenDeps {
  repos: { apiTokens: ApiTokensRepo; settings: SettingsRepo; audit?: Pick<AuditRepo, 'log'> };
  /** R1's directory for the child (obs.config.configDir). */
  configDir: string;
  log?: Pick<Logger, 'info' | 'warn'>;
}

/**
 * Issue or reuse the built-in token of the CTD OBS on this server and make sure the file holds its
 * secret. Never logs the secret. Throws when the file can't be written (the new token is deleted
 * again then). Only ever called while server mode is on.
 */
export function ensureObsToken({ repos, configDir, log }: ObsTokenDeps): { token: ApiTokenInfo; file: string; created: boolean } {
  const file = obsTokenFile(configDir);
  const storedId = localObsTokenId(repos.settings);
  const secret = readSecretFile(file);
  const found = secret ? repos.apiTokens.verify(secret) : null;
  if (found && storedId === found.id) {
    // Exactly the fixed list, at every start: what is missing is added (a newer Relay), and
    // anything else the token was ever given is taken away again.
    const exact = found.scopes.length === OBS_LINK_SCOPES.length && OBS_LINK_SCOPES.every((s) => found.scopes.includes(s));
    const token = exact ? found : (repos.apiTokens.setScopes(found.id, OBS_LINK_SCOPES) ?? found);
    try {
      fs.chmodSync(file, 0o600); // nobody loosened it meanwhile
    } catch {
      /* best effort (Windows) */
    }
    return { token, file, created: false };
  }

  const created = repos.apiTokens.create({ name: LOCAL_OBS_TOKEN_NAME, scopes: [...OBS_LINK_SCOPES], createdBy: null, profileId: null });
  try {
    writeSecretFile(file, `${created.secret}\n`); // a temp file in the same directory, then a rename
  } catch (err) {
    repos.apiTokens.delete(created.token.id);
    throw err;
  }
  if (storedId && storedId !== created.token.id) repos.apiTokens.delete(storedId);
  repos.settings.set(LOCAL_OBS_TOKEN_SETTING, { tokenId: created.token.id });
  const why = !storedId ? `${VIDEO} switched on` : !secret ? 'token file missing' : 'token file no longer matches';
  try {
    repos.audit?.log({ userId: null, username: null, action: 'api_token.create', detail: `${LOCAL_OBS_TOKEN_NAME} (${created.token.scopes.join(', ')}) every profile ${created.token.prefix}… (${why})` });
  } catch {
    /* auditing never stops the child's start */
  }
  log?.info({ tokenId: created.token.id, reason: why }, 'CTD OBS link: issued the built-in token');
  return { token: created.token, file, created: true };
}

/**
 * Server mode is off: the built-in token goes (its row, its setting, its file), so nothing is left
 * that works. Returns the removed token's id, or null when there was nothing (then nothing is
 * written at all).
 */
export function removeObsToken({ repos, configDir, log }: ObsTokenDeps): string | null {
  const file = obsTokenFile(configDir);
  const storedId = localObsTokenId(repos.settings);
  if (fs.existsSync(file)) fs.rmSync(file, { force: true });
  if (!storedId) return null;
  const token = repos.apiTokens.list().find((t) => t.id === storedId);
  repos.apiTokens.delete(storedId);
  repos.settings.delete(LOCAL_OBS_TOKEN_SETTING);
  try {
    repos.audit?.log({ userId: null, username: null, action: 'api_token.delete', detail: `${LOCAL_OBS_TOKEN_NAME} ${token ? `${token.prefix}… ` : ''}(${VIDEO} switched off)` });
  } catch {
    /* auditing never stops a switch */
  }
  log?.info({ tokenId: storedId }, 'CTD OBS link: removed the built-in token (CTD OBS is switched off)');
  return storedId;
}

/** The profile could not be changed: 404 `unknown_profile`, or 409 `session_live`. */
export class ObsProfileError extends Error {
  constructor(
    readonly statusCode: 404 | 409,
    readonly code: 'unknown_profile' | 'session_live',
    message: string,
  ) {
    super(message);
    this.name = 'ObsProfileError';
  }
}

export interface ObsLink {
  /**
   * For obs.addChildEnv: what the child is told of Relay at each of its starts (CTD_OBS_RELAY_URL,
   * CTD_OBS_RELAY_TOKEN_FILE, CTD_OBS_RELAY_PROFILE). Calling it is the child starting: the token
   * is issued or reused, the inputs of the profile are marked if they were not yet, and the RTSP
   * listener is brought up.
   */
  readonly childEnv: ObsChildEnv;
  /**
   * Server mode was switched, or may have been (PUT /api/system/obs, a start, stop or restart, and
   * once when Relay starts). On: the marks and the RTSP listener. Off: the token, its file and its
   * hub entry are removed, and the listener goes. Never throws.
   */
  sync(): Promise<void>;
  /** The profile the CTD OBS on this server runs, as the child is told at its next start. */
  profile(): string;
  /**
   * Choose the profile (an admin's setting). Only while the profile it runs and the new one are
   * both offline (ObsProfileError 409 `session_live`); an unknown one is 404. The old profile's
   * inputs are unmarked, the new one's marked, and a child that runs is restarted so that it, and
   * Relay with it, go by the new profile.
   */
  setProfile(profileId: string): Promise<{ profileId: string; changed: boolean; status: ObsStatus | null }>;
  /** The built-in token's id while one is issued. */
  tokenId(): string | null;
  /** Stop listening for shows ending (Relay's shutdown, tests). */
  close(): void;
}

export interface ObsLinkOptions {
  /** Relay's own environment (CTD_OBS_RELAY_PROFILE on the container is the default profile choice). */
  env?: NodeJS.ProcessEnv;
  /** Tests: the internal link's address (default: internalLinkUrl()). */
  internalUrl?: () => string | null;
}

type LinkServices = Pick<AppServices, 'repos' | 'log'> & Partial<Pick<AppServices, 'apps' | 'bus' | 'orchestrators'>>;

/** The built-in connection of these services' CTD OBS. main.ts makes one, binds it and adds its childEnv to R1's service. */
export function createObsLink(services: LinkServices, opts: ObsLinkOptions = {}): ObsLink {
  const env = opts.env ?? process.env;
  const log = services.log.child({ mod: 'obs-link' });
  const { repos } = services;
  const urlOf = opts.internalUrl ?? internalLinkUrl;
  const obs = () => obsOf(services);
  const on = (): boolean => {
    try {
      return obs()?.status().enabled === true;
    } catch {
      return false;
    }
  };
  const known = (id: string): boolean => id === DEFAULT_PROFILE_ID || !!repos.profiles.get(id);

  const profile = (): string => {
    const saved = repos.settings.get<{ profileId?: unknown } | null>(OBS_PROFILE_SETTING, null);
    if (saved && typeof saved.profileId === 'string' && saved.profileId && known(saved.profileId)) return saved.profileId;
    // Not chosen (or the chosen one was deleted): the container's word as R1 reads it, else the default profile.
    return env.CTD_OBS_RELAY_PROFILE?.trim() || DEFAULT_PROFILE_ID;
  };

  /**
   * Is a show running on this profile? The engines are told first that what CTD OBS feeds may have
   * changed: an engine asked for its state looks at that by itself and says nothing, so asking
   * here, right after a switch, would otherwise leave its dashboards untold (serverObsFeedChanged).
   */
  const isLive = (profileId: string): boolean => {
    try {
      if (!services.orchestrators) return false;
      serverObsFeedChanged({ orchestrators: services.orchestrators });
      return services.orchestrators.get(profileId).state().status !== 'offline';
    } catch {
      return false; // no such profile: nothing is on air there
    }
  };

  /** Mark both inputs of the profile CTD OBS runs, once per switch-on (and per profile). Not while it is live: then later. */
  let marksPending = false;
  const markDefaults = (): void => {
    const obsLocal = obsLocalOf(services);
    if (!obsLocal || !on()) return;
    const id = profile();
    const done = repos.settings.get<{ profileId?: unknown } | null>(OBS_MARKED_SETTING, null);
    if (done?.profileId === id) {
      marksPending = false;
      return;
    }
    if (!known(id)) return; // a name that is no profile of this server: nothing to mark
    if (isLive(id)) {
      if (!marksPending) log.info({ profileId: id }, 'CTD OBS link: the profile is live, its inputs are marked as fed by CTD OBS (server) once its show has ended');
      marksPending = true;
      return;
    }
    try {
      const added = obsLocal.mark(id, FEEDS);
      repos.settings.set(OBS_MARKED_SETTING, { profileId: id });
      marksPending = false;
      if (added.length > 0) {
        repos.audit.log({ userId: null, username: null, action: 'obs_local.inputs', detail: `profile=${id} fed by the ${SWITCHER}: ${obsLocal.marked(id).join(', ')} (${VIDEO} switched on for this profile)` });
      }
    } catch (err) {
      marksPending = err instanceof ObsLocalLiveError;
      if (!marksPending) log.warn({ profileId: id, error: err instanceof Error ? err.message : String(err) }, 'CTD OBS link: could not mark the inputs CTD OBS feeds');
    }
  };

  const tokenDeps = (): ObsTokenDeps | null => {
    const o = obs();
    return o ? { repos, configDir: o.config.configDir, log } : null;
  };

  const syncMedia = async (): Promise<void> => {
    await obsLocalOf(services)
      ?.sync()
      .catch((err: unknown) => log.warn({ error: err instanceof Error ? err.message : String(err) }, 'CTD OBS link: the loopback media could not follow the switch'));
  };

  const childEnv: ObsChildEnv = (): ObsChildEnvVars => {
    const id = profile();
    // Empty values, not absent ones, when there is no link: a CTD_OBS_RELAY_URL set on the
    // container must never stand in for Relay's own (it could point anywhere).
    const none: ObsChildEnvVars = { CTD_OBS_RELAY_URL: '', CTD_OBS_RELAY_TOKEN_FILE: '', CTD_OBS_RELAY_PROFILE: id };
    const deps = tokenDeps();
    if (!deps) return none;
    markDefaults();
    void syncMedia();
    let url: string;
    try {
      const raw = urlOf();
      if (!raw) {
        log.warn("CTD OBS link: Relay's internal link is not running, so CTD OBS is started without a connection to Relay");
        return none;
      }
      url = obsRelayUrl(raw);
    } catch (err) {
      log.error({ error: err instanceof Error ? err.message : String(err) }, 'CTD OBS link: refused');
      return none;
    }
    try {
      const { file } = ensureObsToken(deps);
      return { CTD_OBS_RELAY_URL: url, CTD_OBS_RELAY_TOKEN_FILE: path.resolve(file), CTD_OBS_RELAY_PROFILE: id };
    } catch (err) {
      log.error({ error: err instanceof Error ? err.message : String(err) }, 'CTD OBS link: the built-in token could not be issued; CTD OBS is started without a connection to Relay');
      return none;
    }
  };

  const sync = async (): Promise<void> => {
    try {
      if (on()) {
        markDefaults();
      } else {
        marksPending = false;
        const deps = tokenDeps();
        const removed = deps ? removeObsToken(deps) : null;
        if (removed) {
          try {
            services.apps?.removeByToken(removed); // `ctd-obs-server` leaves the hub with it
          } catch (err) {
            log.warn({ error: err instanceof Error ? err.message : String(err) }, `CTD OBS link: removing ${LOCAL_OBS_NAME} from the hub failed`);
          }
        }
        // The next switch-on marks both inputs again; marks left behind count for nothing meanwhile.
        if (repos.settings.get<unknown>(OBS_MARKED_SETTING, null) !== null) repos.settings.delete(OBS_MARKED_SETTING);
      }
    } catch (err) {
      log.error({ error: err instanceof Error ? err.message : String(err) }, 'CTD OBS link: following the switch failed');
    }
    await syncMedia();
  };

  // Marks put off because the profile was live are made when its show has ended.
  const off = services.bus?.on('session', (state) => {
    if (marksPending && state.status === 'offline') markDefaults();
  });

  return {
    childEnv,
    sync,
    profile,
    tokenId: () => localObsTokenId(repos.settings),
    close: () => void off?.(),
    async setProfile(next) {
      if (!known(next)) throw new ObsProfileError(404, 'unknown_profile', 'No profile with this id.');
      const current = profile();
      if (next === current) {
        // Chosen explicitly: saved, so that it no longer follows the container's variable.
        const saved = repos.settings.get<{ profileId?: unknown } | null>(OBS_PROFILE_SETTING, null);
        if (saved?.profileId !== next) repos.settings.set(OBS_PROFILE_SETTING, { profileId: next });
        return { profileId: next, changed: false, status: obs()?.status() ?? null };
      }
      // The child is restarted for this, which takes its picture away: never under a show.
      for (const id of [current, next]) {
        if (isLive(id)) throw new ObsProfileError(409, 'session_live', `Profile ${id} is live: the profile the ${SWITCHER} feeds can be changed only while both it and the new one are offline. End the stream first.`);
      }
      repos.settings.set(OBS_PROFILE_SETTING, { profileId: next });
      const obsLocal = obsLocalOf(services);
      if (obsLocal && on()) {
        // The old profile's inputs are no longer CTD OBS's outputs: its key stops working there.
        if (known(current)) await obsLocal.setMarked(current, { landscape: false, vertical: false }).catch(() => []);
        markDefaults();
      }
      // The child is told its profile when it starts: one that runs is started anew now. One an
      // admin stopped, or that could not start, is told at its next start.
      const o = obs();
      let status = o?.status() ?? null;
      if (o && status?.enabled && ['starting', 'running', 'restarting'].includes(status.state)) status = await o.restart();
      if (services.orchestrators) serverObsFeedChanged({ orchestrators: services.orchestrators });
      log.info({ from: current, to: next }, 'CTD OBS link: the profile CTD OBS runs was changed');
      return { profileId: next, changed: true, status };
    },
  };
}

const bound = new WeakMap<object, ObsLink>();

export function bindObsLink(services: object, link: ObsLink): void {
  bound.set(services, link);
}

/** The built-in connection of these services' CTD OBS, or null when none is bound (tests, tools). */
export function obsLinkOf(services: object): ObsLink | null {
  return bound.get(services) ?? null;
}
