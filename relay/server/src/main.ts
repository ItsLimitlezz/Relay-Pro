// Composition root: build every service, wire them together, start listening.

import fs from 'node:fs';
import type https from 'node:https';
import path from 'node:path';
import pino, { type Logger } from 'pino';
import type { AppSettings } from '../../shared/api.js';
import { eventHubFor } from './api/event-hub.js';
import { bindIssueHistoryDatabase, issueHistoryFor } from './api/issue-history.js';
import { musicFor } from './music/music-service.js';
import { createAppRegistry } from './api/hub.js';
import { createLanHandler } from './api/lan.js';
import { createPairingService } from './api/pairing.js';
import { createScopeUpgradeService } from './api/scope-upgrade.js';
import { createChatHub } from './chat/chat-hub.js';
import { createBrowserManager } from './browser/browser-manager.js';
import { loadConfig, type AppConfig } from './config.js';
import { closeDatabase, openDatabase, type Db } from './db/database.js';
import { createRepos } from './db/repos.js';
import { EventBus } from './events.js';
import { buildApp } from './http/app.js';
import { createPushSupervisor } from './media/ffmpeg-supervisor.js';
import { createMediaServer, type RouteAuth } from './media/mediamtx.js';
import { GuestFeeds } from './media/guest-feeds.js';
import { createGuestFeedsRepo } from './db/guest-feeds-repo.js';
import { bindGuestFeeds } from './api/guest-feeds.js';
import { DEFAULT_GUEST_LIMITS } from './media/guest-feeds.js';
import { bindGuestRoutes, GuestRoutes, guestRoutesOf } from './media/guest-routes.js';
import { bindVerticalCrop, VerticalCrop, verticalCropOf, watchForCanvasOff } from './media/vertical-crop.js';
import { createGuestRoutesRepo } from './db/guest-routes-repo.js';
import { PullLinks } from './media/pull-links.js';
import { bindPullLinks } from './api/pull-links.js';
import { DEFAULT_PULL_LINK_MAX_READERS } from '../../shared/pull-links.js';
import { DEFAULT_PROFILE_ID, type Feed } from '../../shared/types.js';
import { transcodeCapabilitiesFor } from './media/transcode-capabilities.js';
import { createTranscodeRuntime } from './media/transcode-settings.js';
import { errorMessage, redactText } from './orchestrator/async-utils.js';
import { createOrchestratorRegistry } from './orchestrator/registry.js';
import { chatPackStore } from './platforms/instagram/chat-pack.js';
import { createPlatformRegistry } from './platforms/registry.js';
import { bindReportsDatabase, reportsFor } from './reports/index.js';
import type { DriverContext } from './platforms/types.js';
import { createSecretBox, loadMasterKey } from './security/secretbox.js';
import { announceSetupCodeIfNeeded } from './security/setup-code.js';
import { profileSecretScope, type AppServices } from './services.js';
import { createBlobStore, resolveBlobLimits, type BlobLimits } from './storage/blob-store.js';
import { bindStudio, createStudio, describeStudio, studioOf } from './studio/index.js';
import { createStudioHealth, studioHealthReporter } from './studio/health.js';
import { bindObs, createObs, describeObs, OBS_STOP_TIMEOUT_MS, obsOf, serverObsFeedChanged, type Obs } from './studio/obs.js'; // Relay Max
import { createTlsManager } from './tls/tls-manager.js';
import { internalLinkEnv, internalLinkOwner, startInternalLink } from './studio/internal-link.js'; // Relay Pro §3
import { editionOf, isMax } from './edition.js';
import { decideFirstStart } from './first-start.js';
import { bindLogBuffer, createLogBuffer } from './log-view.js';
import { wordsFor } from '../../shared/words.js';
import { alwaysOnEnv, obsCommandProblem } from './studio/obs-config.js';
import { bindObsLink, createObsLink, obsLinkOf } from './studio/obs-link.js'; // Relay Max: the child's built-in connection
import { bindRecordWatch, createRecordWatch, recordWatchOf } from './studio/obs-record-watch.js'; // Relay Max: a recording that stands still or won't stop
import { studioHostsEnv } from './studio/hosts.js';
import { inContainer, LAN_HTTP_HOST_ENV, localIPv4Addresses } from './api/access.js';
// Relay Pro §5: remote access without port forwarding (Cloudflare tunnel).
import { publicBaseUrlFn } from './tunnel/public-url.js';
import { bindRemoteAccess, RemoteAccess, remoteAccessOf, TUNNEL_SECRET_SCOPE } from './tunnel/remote-access.js';
import { bindSrtEncryption, SrtEncryption, SRT_SECRET_SCOPE } from './media/srt-encryption.js';
import { bindObsLocal, ObsLocal, OBS_LOCAL_SECRET_SCOPE } from './media/obs-local.js';
import { INTERNAL_READER_KEY, isValidKey } from './media/authorize.js';
import { DEFAULT_TUNNEL_PORT } from '../../shared/tunnel.js';

export const DEFAULT_APP_SETTINGS: AppSettings = {
  publicBaseUrl: '',
  ingestHost: '',
  disconnectGraceSec: 15,
};

function readVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/**
 * Hard deadline for a graceful shutdown. Keep it under the container's stop grace period
 * (stop_grace_period: 30s in docker-compose.yml and the TrueNAS app YAML). The orchestrator
 * teardown fits inside: push stop (<= ~7 s) + end() (DEFAULT_TIMINGS.shutdownEndTimeoutMs, 15 s),
 * leaving the rest for the browser session save and closing the listeners.
 */
export const SHUTDOWN_FORCE_EXIT_MS = 28_000;

/**
 * The hard deadline while CTD OBS is switched on (Relay Max). CTD OBS gets up to 30 s to stop
 * (OBS_STOP_TIMEOUT_MS), and it is stopped only after the lives have ended and the pushes have
 * stopped, so its 30 s come on top of that teardown: 28 s + 30 s = 58 s. Keep it under the
 * container's stop grace period, which is 60 s for an image that runs CTD OBS.
 */
export const SHUTDOWN_FORCE_EXIT_WITH_OBS_MS = SHUTDOWN_FORCE_EXIT_MS + OBS_STOP_TIMEOUT_MS;

/** The forced-exit limit for this shutdown: SHUTDOWN_FORCE_EXIT_MS, as ever, unless CTD OBS is switched on. */
export function shutdownForceExitMs(obs: Pick<Obs, 'status'> | null): number {
  try {
    return obs?.status().enabled ? SHUTDOWN_FORCE_EXIT_WITH_OBS_MS : SHUTDOWN_FORCE_EXIT_MS;
  } catch {
    return SHUTDOWN_FORCE_EXIT_MS;
  }
}

/** What main() hands to stopServices(). */
export interface ShutdownParts {
  services: AppServices;
  studio: { stop(): Promise<void> } | null;
  obs: { stop(): Promise<void> } | null;
  internalLink: { close(): Promise<unknown> } | null;
  app: { close(): Promise<unknown> };
  /** The background parts with nothing to wait for (music, reports, blob GC, …), closed last. */
  closeRest: () => void;
}

/**
 * Relay's shutdown, in order: the lives end, the pushes stop, then the children. The Studio is told
 * to stop at once, beside the rest, as it always was (SIGTERM, SIGKILL after 10 s): no stream goes
 * through it. CTD OBS is where the picture comes from when it runs here, so it is told to stop only
 * once the lives have ended and the pushes have stopped (SIGTERM, SIGKILL after 30 s); the rest of
 * the teardown goes on beside it. Never throws.
 */
export async function stopServices(parts: ShutdownParts): Promise<void> {
  const { services } = parts;
  const { log } = services;
  // The Studio stops beside the rest (SIGTERM, SIGKILL after 10 s): it never holds up a stream's end.
  const studioStopped = parts.studio?.stop().catch((err: unknown) => log.warn({ err }, 'stopping the Studio failed'));
  let obsStopped: Promise<unknown> | undefined;
  const stopObs = (): Promise<unknown> | undefined => (obsStopped ??= parts.obs?.stop().catch((err: unknown) => log.warn({ err }, 'stopping CTD OBS failed')));
  try {
    // Save browser sessions up front (storage state only, contexts stay open for end()), so a
    // slow end() cannot cost the login. browser.shutdown() saves again and closes afterwards.
    const earlySave = saveBrowserSessions(services);
    // Every profile's session ends in parallel, within the same budget.
    await services.orchestrators.shutdown();
    await earlySave;
    await services.pushes.stopAll();
    await guestRoutesOf(services)?.stopAll();
    await verticalCropOf(services)?.stop();
    // Nothing is being sent any more: now CTD OBS, while the rest closes.
    void stopObs();
    await services.browser.shutdown();
    await services.media.stop();
    await remoteAccessOf(services)?.stop(); // Relay Pro §5
    await services.tls.stop();
    await studioStopped;
    await stopObs();
    await parts.internalLink?.close(); // Relay Pro §3
    await parts.app.close();
    parts.closeRest();
  } catch (err) {
    log.error({ err }, 'error during shutdown');
  }
  // A teardown that failed half way still stops CTD OBS before Relay exits.
  await stopObs();
}

async function saveBrowserSessions(services: AppServices): Promise<void> {
  let accounts: { id: string }[];
  try {
    accounts = services.repos.accounts.list();
  } catch {
    return;
  }
  await Promise.all(
    accounts.map((a) =>
      services.browser.save(a.id).catch((err: unknown) =>
        services.log.warn({ accountId: a.id, error: err instanceof Error ? err.message : String(err) }, 'saving browser session on shutdown failed'),
      ),
    ),
  );
}

/** Secret-free log fields for something thrown (messages and stacks can embed RTMP URLs with keys). */
function crashFields(err: unknown): { error: string; name?: string; stack?: string } {
  if (!(err instanceof Error)) return { error: errorMessage(err) };
  return { error: errorMessage(err), name: err.name, ...(err.stack ? { stack: redactText(err.stack) } : {}) };
}

/**
 * Process-level safety net. An uncaught exception leaves the process in an unknown state: log it
 * and exit non-zero, so Docker (restart: unless-stopped) or TrueNAS restarts the app. An unhandled
 * promise rejection is only logged (Node's default would kill the process for it). Returns a
 * function that removes the handlers (tests).
 */
export function installProcessHandlers(
  log: Pick<Logger, 'fatal' | 'error'>,
  exit: (code: number) => void = (code) => process.exit(code),
): () => void {
  let exiting = false;
  const onException = (err: unknown, origin: string): void => {
    try {
      log.fatal({ ...crashFields(err), origin }, 'uncaught exception; exiting so the app is restarted');
    } catch {
      console.error('uncaught exception; exiting', errorMessage(err));
    }
    if (exiting) return;
    exiting = true;
    exit(1);
  };
  const onRejection = (reason: unknown): void => {
    try {
      log.error(crashFields(reason), 'unhandled promise rejection');
    } catch {
      console.error('unhandled promise rejection', errorMessage(reason));
    }
  };
  process.on('uncaughtException', onException);
  process.on('unhandledRejection', onRejection);
  return () => {
    process.off('uncaughtException', onException);
    process.off('unhandledRejection', onRejection);
  };
}

/** The database each set of services opened (createServices), closed last at shutdown (closeAppDatabase). */
const appDatabases = new WeakMap<AppServices, Db>();

/**
 * Closes the services' app.db (stream reports, music and the issue history keep their tables in it
 * too: one node:sqlite handle). Call it last, once everything that writes has stopped: the WAL is
 * checkpointed and the -wal/-shm removed. Never throws (logs instead); safe to call twice.
 */
export function closeAppDatabase(services: AppServices): void {
  const db = appDatabases.get(services);
  if (!db) return;
  appDatabases.delete(services);
  try {
    closeDatabase(db);
  } catch (err) {
    services.log.warn({ error: errorMessage(err) }, 'closing the database failed');
  }
}

/**
 * Relay's data is its own (password and token hashes, encrypted secrets): DATA_DIR 0700. Best effort:
 * a mounted dataset this user doesn't own keeps its mode, with a warning. Files are made 0600 by the
 * umask main() sets (process.umask(0o077)).
 */
export function makeDataDirPrivate(dataDir: string, log: Pick<Logger, 'warn'>): void {
  try {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    if ((fs.statSync(dataDir).mode & 0o077) !== 0) fs.chmodSync(dataDir, 0o700);
  } catch (err) {
    log.warn({ dataDir, error: errorMessage(err) }, 'could not make the data directory private (chmod 0700): other users on this host may read it');
  }
  // The database an older Relay made under umask 022 (0644): owner only too.
  for (const name of ['app.db', 'app.db-wal', 'app.db-shm']) {
    const file = path.join(dataDir, name);
    try {
      if ((fs.statSync(file).mode & 0o077) !== 0) fs.chmodSync(file, 0o600);
    } catch {
      /* not there, or not ours to change: the directory's mode protects it */
    }
  }
}

/** Owner-only files and directories for everything Relay (and the children it starts) makes from now on. */
export const PRIVATE_UMASK = 0o077;

export async function createServices(config: AppConfig): Promise<AppServices> {
  fs.mkdirSync(config.dataDir, { recursive: true });
  // Which product's words the messages written in shared code use (shared/words.ts). Words only.
  wordsFor(editionOf(config));

  const logOptions = {
    level: config.logLevel,
    redact: {
      paths: ['*.password', '*.passphrase', '*.streamKey', '*.accessToken', '*.refreshToken', '*.token', '*.url', 'req.headers.cookie'],
      censor: '[redacted]',
    },
  };
  // Relay Max: a copy of each line is kept, masked, for Settings › Health and logs (log-view.ts).
  // The container's output is written as ever. Relay Pro has no such view and no copy.
  const logBuffer = isMax(config) ? createLogBuffer() : null;
  const log = logBuffer
    ? pino(logOptions, pino.multistream([{ level: config.logLevel, stream: pino.destination(1) }, { level: config.logLevel, stream: logBuffer.stream }]))
    : pino(logOptions);
  const bus = new EventBus();
  const masterKey = loadMasterKey(config);
  const secretBox = createSecretBox(masterKey);
  const db = openDatabase(path.join(config.dataDir, 'app.db'));
  const repos = createRepos(db, secretBox);
  decideFirstStart(config, repos);

  // Relay Pro §5: the tunnel token (TUNNEL_TOKEN, else Settings → Remote access, encrypted), its
  // loopback listener and cloudflared. Nothing runs without a token.
  const remoteAccess = new RemoteAccess({
    log: log.child({ mod: 'tunnel' }),
    secrets: repos.secrets.scoped(TUNNEL_SECRET_SCOPE),
    envToken: config.tunnel?.token ?? null,
    port: config.tunnel?.port ?? DEFAULT_TUNNEL_PORT,
    bin: config.tunnel?.bin ?? 'cloudflared',
  });
  // TLS_MODE=auto asks Let's Encrypt for nothing while a tunnel token is set.
  const tls = createTlsManager({ config, log: log.child({ mod: 'tls' }), settings: repos.settings }, { tunnelActive: () => remoteAccess.wantsTunnel() });
  // Guest feeds (docs/GUEST-FEEDS.md): remote guests publish to guest/<slot> on the same MediaMTX;
  // read back only as LL-HLS / thumbnails, never pushed. Own table track (guest_feeds_meta).
  const guests = new GuestFeeds({
    repo: createGuestFeedsRepo(db),
    secrets: repos.secrets,
    bus,
    log: log.child({ mod: 'guest-feeds' }),
    limits: config.guestFeeds ?? DEFAULT_GUEST_LIMITS,
  });
  // Every profile's OBS ingest (the default profile keeps live/landscape|vertical and the 'ingest' keys).
  // Guest feed routing (docs/GUEST-FEEDS.md → Routing): passthrough to custom servers or into a
  // profile's input. Its own push supervisor and bus; the auth hook asks it about route keys.
  let liveCheck: (profileId: string) => boolean = () => false;
  let selfHosts: () => string[] = () => [];
  const guestRoutes = new GuestRoutes({
    config,
    repo: createGuestRoutesRepo(db),
    guests,
    secrets: repos.secrets,
    settings: repos.settings,
    profiles: repos.profiles,
    bus,
    log: log.child({ mod: 'guest-routes' }),
    isLive: (profileId) => liveCheck(profileId),
    selfHosts: () => selfHosts(),
    madeByRelay: (profileId, feed) => verticalCrop.makes(profileId, feed),
  });
  // Pull links (docs/GUEST-FEEDS.md → Pull link): OBS Media Source / VLC read a guest feed (or a
  // profile's own feed) straight from MediaMTX with a per-feed read key. Off by default.
  const pull = new PullLinks({
    secrets: repos.secrets,
    log: log.child({ mod: 'pull-links' }),
    maxReaders: config.pullLinkMaxReaders ?? DEFAULT_PULL_LINK_MAX_READERS,
    guestProfileOf: (slot) => guests.profileOf(slot),
    slugOf: (profileId) => {
      if (profileId === DEFAULT_PROFILE_ID) return null;
      return repos.profiles.get(profileId)?.slug;
    },
    profileOfSlug: (slug) => {
      if (slug === null) return DEFAULT_PROFILE_ID;
      const row = repos.profiles.getBySlug(slug);
      return row && row.id !== DEFAULT_PROFILE_ID ? row.id : null;
    },
  });
  bus.on('guest-feeds-changed', (e) => {
    for (const slot of e.removed) void pull.forgetGuest(slot).catch(() => {});
  });
  void pull.load().catch((err: unknown) => log.error({ err: err instanceof Error ? err.message : String(err) }, 'Could not load pull link keys'));
  // SRT encryption (docs/SRT.md → Encryption): one passphrase per install, on by default. An install
  // whose ingest secret already exists handed out SRT addresses before: Settings says to update them.
  const srtEncryption = new SrtEncryption({
    secrets: repos.secrets.scoped(SRT_SECRET_SCOPE),
    settings: repos.settings,
    log: log.child({ mod: 'srt' }),
    existingInstall: async () => isValidKey(await repos.secrets.scoped(profileSecretScope(DEFAULT_PROFILE_ID, 'ingest')).get(INTERNAL_READER_KEY)),
  });
  // CTD OBS on the server (docs/SRT.md → CTD OBS on the server): loopback read credentials and the
  // publish keys of the inputs it feeds. Whether server mode is on, and which profile CTD OBS runs,
  // it asks R1's service at every call (obsOf(services), bound below): with it off there is no
  // secret, no credential and no RTSP listener.
  const obsLocal = new ObsLocal({
    secrets: repos.secrets.scoped(OBS_LOCAL_SECRET_SCOPE),
    settings: repos.settings,
    log: log.child({ mod: 'obs-local' }),
    server: () => {
      const status = obsOf(services)?.status();
      return status ? { enabled: status.enabled, profileId: status.profileId } : null;
    },
    isLive: (profileId) => liveCheck(profileId),
  });
  // Without a graphics card CTD OBS sends landscape only and Relay makes the vertical input from it
  // (media/vertical-crop.ts): its own FFmpeg, its own one-time key, and only while CTD OBS's last
  // health report said software rendering with the vertical canvas off.
  const verticalCrop: VerticalCrop = new VerticalCrop({
    config,
    log: log.child({ mod: 'vertical-crop' }),
    obs: () => obsOf(services)?.status() ?? null,
    linked: (profileId) => obsLocal.isMarked(profileId, 'vertical'),
    obsSends: (profileId) => obsLocal.isPublishing(profileId, 'vertical'),
    routed: (profileId) => guestRoutes.isRouted(profileId, 'vertical'),
    slugOf: (profileId) => (profileId === DEFAULT_PROFILE_ID ? null : repos.profiles.get(profileId)?.slug),
    feed: (profileId, feed) => media.feed(profileId, feed),
    readUrl: (profileId) => media.readUrl(profileId, 'landscape'),
  });
  // The auth hook asks both: a guest route's key, else the key of Relay's own vertical picture.
  // OBS let in on an input stands both down (OBS's own feed always wins).
  const routeAuth: RouteAuth = {
    routeKey: (profileId: string, feed: Feed) => guestRoutes.routeKey(profileId, feed) ?? verticalCrop.routeKey(profileId, feed),
    obsPublished: (profileId: string, feed: Feed) => {
      guestRoutes.obsPublished(profileId, feed);
      verticalCrop.obsPublished(profileId, feed);
    },
  };
  const media = createMediaServer({ config, bus, log: log.child({ mod: 'mediamtx' }), repos, guests, routeAuth, pull, srtEncryption, obsLocal });
  // A feed coming or going, or an input linked or unlinked, is acted on at once (it also looks every 2 s).
  bus.on('feed', () => verticalCrop.check());
  obsLocal.onLinksChange(() => verticalCrop.check());
  guestRoutes.attachMedia(media);
  void guestRoutes.load();
  // Push ids are destination ids; the supervisor reads the destination's profile to pick its feeds.
  // A destination with a transcoding profile encodes in its own push while Settings → Transcoding is
  // on (off by default; docs/TRANSCODING.md). The capability service lives on `services`, built below.
  const pushes = createPushSupervisor({
    config,
    bus,
    log: log.child({ mod: 'ffmpeg' }),
    media,
    repos,
    transcode: createTranscodeRuntime(repos.settings, () => transcodeCapabilitiesFor(services)),
  });
  const browser = createBrowserManager({ config, log: log.child({ mod: 'browser' }), secrets: repos.secrets });
  // Per-profile chat + overlay tokens (the default profile keeps its 'chat' scope token, so the
  // existing OBS overlay URL keeps working).
  const chat = createChatHub({ bus, log: log.child({ mod: 'chat' }), secrets: repos.secrets, profiles: repos.profiles });
  const platforms = createPlatformRegistry();
  // The hub: connected apps (presence + resources) and "connect this app" pairing requests.
  const apps = createAppRegistry({ repos, bus, log: log.child({ mod: 'apps' }) });
  const pairings = createPairingService({ repos, bus, log: log.child({ mod: 'pairing' }), config });
  // Paired apps asking for more scopes for the token they hold (docs/API.md §9.3.1).
  const scopeUpgrades = createScopeUpgradeService({ repos, bus, log: log.child({ mod: 'scope-upgrade' }) });

  // Show-profile assets and bundles under DATA_DIR/blobs. Limits: defaults < ASSETS_QUOTA_BYTES < the
  // 'assets.limits' setting (Partial<BlobLimits>), read on every upload so a change applies at once.
  const blobStore = createBlobStore({
    dataDir: config.dataDir,
    repo: repos.blobs,
    limits: () => resolveBlobLimits(config.assetLimits, repos.settings.get<Partial<BlobLimits> | null>('assets.limits', null)),
    log: log.child({ mod: 'blobs' }),
  });

  const appSettings = (): AppSettings => ({ ...DEFAULT_APP_SETTINGS, ...repos.settings.get<Partial<AppSettings>>('app', {}) });

  // Every outside link (QR connect, OAuth redirects, overlay links, approve links): the "Public
  // address" setting, else the tunnel's hostname (Relay Pro §5), else PUBLIC_HOST / the public IP.
  const publicBaseUrl = publicBaseUrlFn({
    setting: () => appSettings().publicBaseUrl,
    tunnelHostname: () => remoteAccess.tunnelHostname(),
    config,
    publicIp: () => tls.status().publicIp,
  });

  const services = {
    config,
    log,
    bus,
    repos,
    secretBox,
    media,
    pushes,
    browser,
    chat,
    platforms,
    apps,
    pairings,
    scopeUpgrades,
    tls,
    blobStore,
    appSettings,
    publicBaseUrl,
  } as Omit<AppServices, 'orchestrators' | 'driverContext'> as AppServices;

  bindGuestFeeds(services, guests);
  bindRemoteAccess(services, remoteAccess);
  bindGuestRoutes(services, guestRoutes);
  bindVerticalCrop(services, verticalCrop);
  bindPullLinks(services, pull);
  bindSrtEncryption(services, srtEncryption);
  bindObsLocal(services, obsLocal);
  liveCheck = (profileId) => {
    try {
      return services.orchestrators.get(profileId).state().status !== 'offline';
    } catch {
      return false;
    }
  };
  selfHosts = () => [appSettings().ingestHost, config.publicHost ?? '', config.publicIp ?? '', tls.status().publicIp ?? ''].filter((h): h is string => Boolean(h));

  services.driverContext = async ({ platform, accountId, destinationId, signal }): Promise<DriverContext> => {
    const app = await repos.secrets.scoped(`app:${platform}`).getJson<Record<string, string>>('values');
    return {
      log: log.child({ mod: `platform:${platform}`, accountId, destinationId }),
      accountSecrets: accountId ? repos.secrets.scoped(`account:${accountId}`) : null,
      destinationSecrets: destinationId ? repos.secrets.scoped(`destination:${destinationId}`) : null,
      app: app && Object.keys(app).length > 0 ? app : null,
      browser,
      publicBaseUrl: publicBaseUrl(),
      signal: signal ?? new AbortController().signal,
      async updateAccount(patch) {
        if (!accountId) return;
        const updated = repos.accounts.update(accountId, patch);
        bus.emit('account', updated);
      },
    };
  };

  // One go-live engine per profile; profiles run independently and can be live at the same time.
  services.orchestrators = createOrchestratorRegistry(services);
  // Stream reports keep their tables in app.db, on their own schema track (reports/schema.ts).
  bindReportsDatabase(services, db);
  // The 7-day issue history (docs/API.md §17.7): its own table track too (db/issue-history-repo.ts).
  bindIssueHistoryDatabase(services, db);
  // Relay Pro's Studio: CTD Overlay as a child process Relay supervises, served under /studio/
  // (docs/relay-pro/STUDIO.md). Started in main() once Relay listens; never on the streaming path.
  // More environment for the child (read at every start) is added with studio.addChildEnv().
  // Relay Pro §2: the Studio's identity header names the earliest admin as Overlay's owner.
  const studio = createStudio({ config, log: log.child({ mod: 'studio' }), users: () => repos.users.list() });
  // SKP_HOSTS (where Overlay builds overlay URLs for CTD OBS), unless the operator set it: the
  // ingest host setting, LAN_HTTP_HOST, this machine's LAN addresses, the public address' host.
  studio.addChildEnv(
    studioHostsEnv({
      env: process.env,
      configDir: studio.config.configDir,
      sources: () => ({
        ingestHost: appSettings().ingestHost,
        lanHttpHost: process.env[LAN_HTTP_HOST_ENV] ?? null,
        publicBaseUrl: publicBaseUrl(),
        localAddresses: localIPv4Addresses(),
        inContainer: inContainer(),
      }),
      onDefault: (hosts) => log.child({ mod: 'studio' }).info({ hosts }, 'SKP_HOSTS is not set: the Studio builds overlay URLs for these hosts (set SKP_HOSTS to choose)'),
    }),
  );
  bindStudio(services, studio);
  // Relay Max only (config.edition, RELAY_EDITION=max): the video engine, CTD OBS, headless and
  // supervised beside the Studio (docs/relay-pro/OBS.md), and the built-in connection between
  // that child and Relay (studio/obs-link.ts). In Relay Pro neither is made: obsOf(services) and
  // obsLinkOf(services) are null, every part below that asks them finds nothing, and the engine's
  // routes are not registered (http/app.ts). Never on the streaming path.
  if (logBuffer) bindLogBuffer(services, logBuffer);
  if (isMax(config)) {
    // Always on in Relay Max (alwaysOnEnv): there is no switch for it in the web UI.
    bindObs(services, createObs({ config, env: alwaysOnEnv(process.env), log: log.child({ mod: 'obs' }), settings: repos.settings, users: () => repos.users.list() }));
    // RELAY_EDITION=max on an image without the engine: still Relay Max by name, and said at once
    // (the supervisor says it again each time it is asked to start).
    const engine = obsOf(services)?.config.command ?? '';
    const missing = obsCommandProblem(engine);
    if (missing) log.child({ mod: 'obs' }).warn({ command: engine }, `This is Relay Max (RELAY_EDITION=max), but its video engine is not in this image: ${missing}`);
    // At each start of the child its token is issued or reused and it is told Relay's loopback
    // address, the token's file and the profile it runs. With CTD OBS off none of it exists.
    const obsLink = createObsLink(services);
    bindObsLink(services, obsLink);
    obsOf(services)?.addChildEnv(obsLink.childEnv);
  } else if ((process.env.RELAY_PRO_OBS ?? '').trim() !== '') {
    log.child({ mod: 'obs' }).info('RELAY_PRO_OBS is set, but this is Relay Pro: it has no video engine, so the setting does nothing');
  }
  // A hung CTD OBS is restarted only while nothing of it arrives in Relay (studio/obs.ts).
  obsOf(services)?.setSendingCheck(() => obsLocal.anyPublishing());
  // Its status says when Relay makes the vertical input from landscape, and how that is going.
  obsOf(services)?.setVerticalSource((status) => verticalCrop.status(status));
  // Its recording is watched at each of those reads (no timer of its own): the engine goes on
  // saying "recording" while nothing is written, or after a stop it took (studio/obs-record-watch.ts).
  const watchedObs = obsOf(services);
  if (watchedObs) {
    const recordWatch = createRecordWatch({ log: log.child({ mod: 'obs' }) });
    bindRecordWatch(services, recordWatch);
    watchedObs.setRecordSource((status) => recordWatch.trouble(status));
    watchedObs.onHealth(() => recordWatch.look(watchedObs.status()));
    watchedObs.onNotRunning(() => recordWatch.look(watchedObs.status()));
  }
  // Relay's vertical picture follows what CTD OBS reports at once, not at its own next look…
  obsOf(services)?.onHealth(() => verticalCrop.check());
  // …and when the vertical input of the profile CTD OBS feeds goes offline while CTD OBS runs (its
  // vertical canvas was switched off, most likely), its health is read again within the second
  // instead of at the next 5 s read: Relay's own vertical picture starts that much sooner.
  bus.on('feed', (f) => {
    const obs = obsOf(services);
    if (obs && !f.online && f.feed === 'vertical' && obs.feedsProfile(f.profileId ?? DEFAULT_PROFILE_ID)) obs.lookSoon();
  });
  // …and while CTD OBS draws in software and sends the vertical input itself, its canvas can be
  // switched off at any moment: it reports that at once, its output takes seconds more to close,
  // and Relay's picture takes over on the report. So its health is read every half second then,
  // and also while it sends the vertical input and has not yet said how it draws (just started).
  obsOf(services)?.setWatchClosely(() => {
    const status = obsOf(services)?.status();
    return !!status && watchForCanvasOff(status.health, obsLocal.isPublishing(status.profileId, 'vertical'));
  });
  // An input linked to or unlinked from CTD OBS on this server: the dashboards are told (the session says which are).
  obsLocal.onChange(() => serverObsFeedChanged({ orchestrators: services.orchestrators }));
  // …and CTD OBS itself is told, or a relinked input stays silent: its plugin asks for its addresses
  // when it starts and on `guest.feeds.changed`, and nothing else said that /ingest now has (or no
  // longer has) an address for that input. What it may read changes with the links too (it never
  // reads an input it feeds), so that event is the true one to send.
  obsLocal.onLinksChange((profileId) => bus.emit('guest-feeds-changed', { profileId, removed: [], rekeyed: [] }));
  appDatabases.set(services, db);
  return services;
}

/** Stop the hub's background timers (presence checks, pairing and scope-upgrade expiry), when the implementation has them. */
function closeHub(services: AppServices): void {
  for (const part of [services.apps, services.pairings, services.scopeUpgrades]) (part as Partial<{ close(): void }>).close?.();
}

export async function main(): Promise<void> {
  // Before anything is written: app.db and its -wal, keys, certificates, Overlay's files (the
  // children inherit it) are made owner-only. MediaMTX, FFmpeg, Chromium and Overlay run as this
  // same user, so nothing that must read them is shut out.
  process.umask(PRIVATE_UMASK);
  const config = loadConfig(process.env, readVersion());
  const services = await createServices(config);
  const { log } = services;
  installProcessHandlers(log);
  makeDataDirPrivate(config.dataDir, log);

  // External API event buffer: subscribe before anything starts emitting.
  const apiEvents = eventHubFor(services);
  // Issue history: records the hub's issue.raised / issue.cleared (closes what the last run left open, prunes hourly).
  const issueHistory = issueHistoryFor(services);
  issueHistory?.start();
  // Spotify now playing + chat song requests (listens to chat, polls connected profiles).
  const music = musicFor(services);
  music.start();
  // Daily: drop blobs no show-profile revision or library entry has referenced for 7 days.
  const stopBlobGc = services.blobStore.startGc();
  // Which video encoders work here (docs/TRANSCODING.md §4): test encodes in the background, at low
  // priority; never delays startup and never touches streaming.
  const transcodeCaps = transcodeCapabilitiesFor(services);
  void transcodeCaps.start();

  // The Instagram chat reader's selector pack: load the operator's override, if one is stored
  // (docs/PLATFORMS.md → Instagram). A stored pack that no longer validates is ignored.
  const packProblems = chatPackStore.attach(services.repos.settings);
  if (packProblems.length > 0) log.warn({ problems: packProblems }, 'stored Instagram chat selector pack ignored; using the built-in one');
  else if (chatPackStore.state().source === 'override') log.info({ version: chatPackStore.active().version }, 'Instagram chat selector pack: operator override active');

  await services.media.start();
  verticalCropOf(services)?.start();
  await services.orchestrators.init();
  // Stream reports (docs/REPORTS.md): listens to the event bus; never in the go-live path.
  const reports = reportsFor(services);
  reports.start();

  // Relay Pro §5: read the stored tunnel token first, so TLS_MODE=auto knows whether to skip Let's Encrypt.
  await remoteAccessOf(services)?.load();
  const tlsMaterial = await services.tls.init();
  const app = await buildApp(services, tlsMaterial);
  await app.listen({ host: '0.0.0.0', port: config.webPort });
  log.info(`Web UI listening on ${tlsMaterial ? 'https' : 'http'}://0.0.0.0:${config.webPort}`);

  // LAN clients get /api/v1, /dock and /overlay over plain HTTP on HTTP_PORT (TLS modes only).
  services.tls.setLanHandler?.(createLanHandler(app));
  // Relay Pro §5: with a tunnel token, cloudflared delivers to 127.0.0.1:TUNNEL_PORT (all of it the internet).
  await remoteAccessOf(services)?.start(createLanHandler(app));

  // Relay Pro §3: the built-in Overlay's link (token file + loopback-only /api/v1; studio/internal-link.ts).
  // Before the supervisor starts Overlay (it reads internalLinkEnv()). A failure never stops Relay.
  const internalLink = await startInternalLink(services, app).catch((err: unknown) => {
    log.error({ error: errorMessage(err) }, `internal link for ${internalLinkOwner()} could not start`);
    return null;
  });
  // The Studio child gets the link's address and token file at every start (none when it didn't start).
  if (internalLink) studioOf(services)?.addChildEnv(() => ({ ...internalLinkEnv() }));

  await services.tls.start((material) => {
    if (tlsMaterial) {
      (app.server as https.Server).setSecureContext({ key: material.key, cert: material.cert });
      log.info('TLS certificate reloaded');
    }
  });

  announceSetupCodeIfNeeded(services.repos, log);

  // The Studio (CTD Overlay) starts once Relay serves; it restarts by itself if it exits.
  const studio = studioOf(services);
  if (studio) {
    log.info({ studio: describeStudio(studio) }, 'Studio (CTD Overlay)');
    studio.start();
  }
  // Its health is one of Relay's issues (studio.down, docs/API.md §17.2): raised in every profile once
  // it has been down longer than a start or a restart takes, cleared when it runs again.
  const studioHealth = studio
    ? createStudioHealth({
        status: () => studio.status(),
        report: studioHealthReporter({ issues: apiEvents, notice: (level, message) => services.bus.emit('notice', { level, message }) }),
        log: log.child({ mod: 'studio' }),
      })
    : null;
  studioHealth?.start();
  // Relay Max: a recording that stands still or did not stop is one of Relay's issues too
  // (record.stuck). No notice goes with it: the issue is said once, where the issues are.
  recordWatchOf(services)?.onStuck((stuck) => apiEvents.recordHealth(stuck));
  // CTD OBS (when it is on) starts once Relay serves too, and restarts by itself if it exits.
  const obs = obsOf(services);
  if (obs) {
    log.info({ obs: describeObs(obs) }, 'CTD OBS');
    // Its built-in connection first: with CTD OBS off, whatever an earlier run left (a token, its
    // file) is removed; with it on, the inputs it feeds are marked before the child asks.
    await obsLinkOf(services)?.sync();
    obs.start();
  }

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info({ signal }, 'shutting down');
    // 28 s as ever; 58 s while CTD OBS is switched on (it gets 30 s to stop, after the pushes).
    const force = setTimeout(() => {
      log.warn('shutdown took too long; exiting');
      process.exit(1);
    }, shutdownForceExitMs(obs));
    force.unref();
    studioHealth?.close(); // before the Studio is stopped: stopped on purpose is not down
    await stopServices({
      services,
      studio,
      obs,
      internalLink,
      app,
      closeRest: () => {
        music.close();
        reports.close();
        stopBlobGc();
        transcodeCaps.close();
        issueHistory?.close();
        apiEvents.close();
        closeHub(services);
      },
    });
    // Last, once nothing writes: app.db checkpointed and closed (no -wal left after a clean stop).
    closeAppDatabase(services);
    log.info('stopped');
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}
