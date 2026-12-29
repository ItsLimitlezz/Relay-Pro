// Relay Pro §3 (docs/PLAN.md): the internal link between Relay and the built-in Overlay ("Relay Pro
// Studio"). No pairing: at startup Relay issues (or reuses) an API token for Overlay, writes it to a
// file only the two processes read, and serves /api/v1 on a loopback-only plain-HTTP listener. The
// section-1 supervisor starts Overlay with internalLinkEnv(), and Overlay makes its built-in
// "Relay Pro (built in)" connection from it (overlay/src/connectors/builtin-relay.js).
//
// The token
// - Named "Relay Pro Studio (built in)" (in Relay Max "Relay Max overlays (built in)"), every profile, the scopes pairing gives CTD Overlay
//   (INTERNAL_LINK_SCOPES). Stored like any token (only its SHA-256 in app.db); its id is kept in
//   the `studio.internalToken` setting so Relay knows which one it is.
// - The secret lives in `$DATA_DIR/overlay-config/relay-internal.token` (mode 0600, directory 0700
//   when created here). At startup the file is read back: a secret that still verifies as the
//   stored token is reused (scopes topped up when this version needs more); anything else (no
//   file, a token deleted from the database, a restored backup) gets a new token, the old row is
//   deleted and the file rewritten. Overlay re-reads the file when Relay answers 401.
// - Not revocable by mistake: Settings → API shows it as built in, without Revoke, and
//   DELETE /api/tokens/<id> answers 409 `builtin_token`. What the Studio registers with it in the
//   hub is not listed among the connected apps there (withoutBuiltinApp), and
//   DELETE /api/apps/<id> answers 409 `builtin_app` for it. The hub never supersedes it (a re-paired
//   app can't revoke it). To rotate it: delete the token file and restart Relay Pro.
//
// The loopback listener
// - 127.0.0.1, port RELAY_INTERNAL_PORT (default 0: a free port picked at startup), plain HTTP,
//   whatever TLS_MODE, LAN_HTTP and HTTP_PORT say. Only /api/v1 is handed to the app (the same
//   handoff as the LAN plain-HTTP port, api/lan.ts); everything else is 404 and upgrades are
//   refused. It grants nothing a loopback peer doesn't already get on HTTP_PORT: every request
//   still needs its token.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import type { ApiScope, ApiTokenInfo } from '../../../shared/types.js';
import { wordsAreMax } from '../../../shared/words.js';
import { createLanHandler } from '../api/lan.js';
import type { ApiTokensRepo, AuditRepo, SettingsRepo } from '../services.js';

/** The token's name in Settings → API, in Relay Pro: as it always was. */
export const INTERNAL_TOKEN_NAME = 'Relay Pro Studio (built in)';
/** The same in Relay Max, beside "Relay Max video (built in)" (api/obs-local.ts). */
export const INTERNAL_TOKEN_NAME_MAX = 'Relay Max overlays (built in)';
/** The name a token issued now gets, and the one the built-in token is shown with. */
export function internalTokenName(): string {
  return wordsAreMax() ? INTERNAL_TOKEN_NAME_MAX : INTERNAL_TOKEN_NAME;
}
/**
 * The name a person reads for the built-in token. Its stored name is the one it was issued with
 * (a token can't be renamed: services.ts), which on a server that was Relay Pro before, or was
 * set up before Relay Max had a name of its own for it, is the other product's. Nothing finds the
 * token by its name (INTERNAL_TOKEN_SETTING holds its id), so only what is shown changes. A name
 * that is neither of the two is left as it is.
 */
export function shownInternalTokenName(stored: string): string {
  return stored === INTERNAL_TOKEN_NAME || stored === INTERNAL_TOKEN_NAME_MAX ? internalTokenName() : stored;
}
/** The overlay half in a log line or a message: "Relay Pro Studio", as it always was, or "Relay Max overlays". */
export function internalLinkOwner(): string {
  return wordsAreMax() ? 'Relay Max overlays' : 'Relay Pro Studio';
}
/** What pairing gives CTD Overlay (overlay/src/connectors/defs/ctd-multistream.js SCOPES); OBS state is status:read. */
export const INTERNAL_LINK_SCOPES: readonly ApiScope[] = ['status:read', 'chat:read', 'apps:read', 'apps:write'];
/** Settings key: `{ tokenId }` of the built-in token. */
export const INTERNAL_TOKEN_SETTING = 'studio.internalToken';
/** Overlay's config directory under DATA_DIR (its master key lives there too, section 1). */
export const OVERLAY_CONFIG_DIR = 'overlay-config';
export const INTERNAL_TOKEN_FILE = 'relay-internal.token';
/** Env var: the loopback listener's port (0 or unset: a free port). */
export const INTERNAL_PORT_ENV = 'RELAY_INTERNAL_PORT';

export interface InternalLinkEnv {
  /** e.g. http://127.0.0.1:41234/api/v1 */
  SKP_RELAY_INTERNAL_URL: string;
  /** Absolute path of the token file. */
  SKP_RELAY_INTERNAL_TOKEN_FILE: string;
}

export function internalTokenFile(dataDir: string): string {
  return path.join(dataDir, OVERLAY_CONFIG_DIR, INTERNAL_TOKEN_FILE);
}

/** The built-in token's id, or null. */
export function builtinTokenId(settings: Pick<SettingsRepo, 'get'>): string | null {
  const v = settings.get<{ tokenId?: unknown } | null>(INTERNAL_TOKEN_SETTING, null);
  return v && typeof v.tokenId === 'string' && v.tokenId ? v.tokenId : null;
}

export function isBuiltinToken(settings: Pick<SettingsRepo, 'get'> | undefined, tokenId: string): boolean {
  return settings !== undefined && builtinTokenId(settings) === tokenId;
}

/**
 * The connected apps a person is shown (Settings → API, GET /api/apps and the web UI's 'apps'
 * messages): every app but the one the built-in token registered, which is Relay Pro's own Studio
 * and no outside app. Decided by the token that registered the entry, never by its name, kind or
 * id: any app can call itself "CTD Overlay", and a CTD Overlay on another server that paired
 * normally stays listed. The external API (/api/v1/apps) and the hub itself keep the entry: the
 * CTD OBS plugin finds the overlays through it.
 */
export function withoutBuiltinApp<T extends { tokenId: string }>(settings: Pick<SettingsRepo, 'get'> | undefined, apps: readonly T[]): T[] {
  const id = settings ? builtinTokenId(settings) : null;
  return id === null ? [...apps] : apps.filter((a) => a.tokenId !== id);
}

/** Writes `content` to `file` with mode 0600 (temp file + rename, so a reader never sees half of it). */
export function writeSecretFile(file: string, content: string): void {
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, content, { mode: 0o600 });
    fs.chmodSync(tmp, 0o600); // the umask may have taken bits off; never more than 0600
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

function readSecretFile(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return null;
  }
}

export interface EnsureTokenDeps {
  repos: { apiTokens: ApiTokensRepo; settings: SettingsRepo; audit?: Pick<AuditRepo, 'log'> };
  dataDir: string;
  log?: Pick<Logger, 'info' | 'warn'>;
}

/**
 * Issue or reuse the built-in token and make sure the file holds its secret. Never logs the secret.
 * Throws when the file can't be written (the new token is deleted again then).
 */
export function ensureInternalToken({ repos, dataDir, log }: EnsureTokenDeps): { token: ApiTokenInfo; file: string; created: boolean } {
  const file = internalTokenFile(dataDir);
  const storedId = builtinTokenId(repos.settings);
  const secret = readSecretFile(file);
  const found = secret ? repos.apiTokens.verify(secret) : null;
  if (found && storedId === found.id) {
    // Exactly the fixed list, at every start: what is missing is added (a newer Relay), and
    // anything else the token was ever given is taken away again.
    const exact = found.scopes.length === INTERNAL_LINK_SCOPES.length && INTERNAL_LINK_SCOPES.every((s) => found.scopes.includes(s));
    const token = exact ? found : (repos.apiTokens.setScopes(found.id, INTERNAL_LINK_SCOPES) ?? found);
    // Already there: only make sure nobody loosened the file's mode meanwhile.
    try {
      fs.chmodSync(file, 0o600);
    } catch {
      /* best effort (Windows) */
    }
    return { token, file, created: false };
  }

  const created = repos.apiTokens.create({ name: internalTokenName(), scopes: [...INTERNAL_LINK_SCOPES], createdBy: null, profileId: null });
  try {
    writeSecretFile(file, `${created.secret}\n`);
  } catch (err) {
    repos.apiTokens.delete(created.token.id);
    throw err;
  }
  if (storedId && storedId !== created.token.id) repos.apiTokens.delete(storedId);
  repos.settings.set(INTERNAL_TOKEN_SETTING, { tokenId: created.token.id });
  const why = !storedId ? 'first start' : !secret ? 'token file missing' : 'token file no longer matches';
  try {
    repos.audit?.log({ userId: null, username: null, action: 'api_token.create', detail: `${created.token.name} (${created.token.scopes.join(', ')}) every profile ${created.token.prefix}… (${why})` });
  } catch {
    /* auditing never stops startup */
  }
  log?.info({ tokenId: created.token.id, reason: why }, 'internal link: issued the built-in Studio token');
  return { token: created.token, file, created: true };
}

const internalRequests = new WeakSet<http.IncomingMessage>();

/** The loopback listener marks each request it accepts, before the app sees it (as the tunnel's listener marks its own). */
export function markInternalLinkRequest(req: http.IncomingMessage): void {
  internalRequests.add(req);
}

/**
 * Whether this request came in on the loopback internal link: from a process on this machine that
 * was told the link's port, which no other listener can stand in for (the tunnel's and the LAN
 * port's requests are never marked). Relay Max: the built-in token of the CTD OBS on this
 * server works here and nowhere else (api/obs-builtin.ts).
 */
export function isInternalLinkRequest(req: http.IncomingMessage | null | undefined): boolean {
  return !!req && internalRequests.has(req);
}

/** Paths the loopback listener hands to the app: /api/v1 and below. */
export function isInternalPath(url: string | undefined): boolean {
  const p = (url ?? '').split('?')[0] ?? '';
  if (/%(?:2e|2f|5c|00)/i.test(p) || p.split('/').some((seg) => seg === '.' || seg === '..')) return false;
  return p === '/api/v1' || p.startsWith('/api/v1/');
}

export interface InternalListener {
  /** Resolves with the bound port. */
  listen(): Promise<number>;
  close(): Promise<void>;
}

export function createInternalListener(opts: {
  app: Pick<FastifyInstance, 'routing' | 'server'>;
  port?: number;
  log?: Pick<Logger, 'error'>;
}): InternalListener {
  const lan = createLanHandler(opts.app);
  // No requestTimeout, as in tls/http-listener.ts: it would cut a long upload off. Loopback only.
  const server = http.createServer({ requestTimeout: 0, headersTimeout: 10_000, maxHeaderSize: 16 * 1024 }, (req, res) => {
    if (!isInternalPath(req.url)) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      res.end('Not found');
      return;
    }
    try {
      markInternalLinkRequest(req);
      lan.request(req, res);
    } catch (err) {
      opts.log?.error({ err }, 'internal link request handoff failed');
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Internal error');
    }
  });
  server.on('upgrade', (_req: http.IncomingMessage, socket: Duplex) => {
    socket.on('error', () => socket.destroy());
    if (socket.writable) socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    else socket.destroy();
  });
  server.on('clientError', (_err, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    else socket.destroy();
  });
  let listening = false;
  return {
    listen() {
      return new Promise<number>((resolve, reject) => {
        server.once('error', reject);
        server.listen({ host: '127.0.0.1', port: opts.port ?? 0 }, () => {
          server.off('error', reject);
          listening = true;
          const addr = server.address();
          resolve(typeof addr === 'object' && addr ? addr.port : (opts.port ?? 0));
        });
      });
    },
    close() {
      if (!listening) return Promise.resolve();
      listening = false;
      return new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}

/** RELAY_INTERNAL_PORT: an integer 0–65535 (0 or unset: a free port). */
export function internalPortFrom(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[INTERNAL_PORT_ENV]?.trim();
  if (!raw) return 0;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error(`${INTERNAL_PORT_ENV} must be a port number (0–65535), got "${raw}"`);
  return n;
}

let current: (InternalLinkEnv & { close(): Promise<void> }) | null = null;

/**
 * Start the internal link: the token (and its file), then the loopback listener. Call once Relay's
 * app is built (main.ts, after app.listen). Returns the child env and a close().
 */
export async function startInternalLink(
  services: { repos: EnsureTokenDeps['repos']; config: { dataDir: string }; log: Logger },
  app: Pick<FastifyInstance, 'routing' | 'server'>,
  opts: { port?: number } = {},
): Promise<InternalLinkEnv & { close(): Promise<void> }> {
  const log = services.log.child({ mod: 'internal-link' });
  const { file } = ensureInternalToken({ repos: services.repos, dataDir: services.config.dataDir, log });
  const listener = createInternalListener({ app, port: opts.port ?? internalPortFrom(), log });
  const port = await listener.listen();
  const link = {
    SKP_RELAY_INTERNAL_URL: `http://127.0.0.1:${port}/api/v1`,
    SKP_RELAY_INTERNAL_TOKEN_FILE: path.resolve(file),
    close: async () => {
      if (current === link) current = null;
      await listener.close();
    },
  };
  current = link;
  log.info({ url: link.SKP_RELAY_INTERNAL_URL }, `internal link for ${internalLinkOwner()} listening on loopback`);
  return link;
}

/** Whether startInternalLink() has run (and not been closed). */
export function internalLinkReady(): boolean {
  return current !== null;
}

/**
 * The link's address (http://127.0.0.1:<port>/api/v1) while it is started, else null. Relay Pro
 * Max gives the same listener to the CTD OBS child (studio/obs-link.ts): one loopback listener for
 * both children, never a second one.
 */
export function internalLinkUrl(): string | null {
  return current?.SKP_RELAY_INTERNAL_URL ?? null;
}

/**
 * The environment the supervisor (section 1) gives the Overlay child process. Throws when the link
 * isn't started (startInternalLink in main.ts runs before the supervisor starts Overlay).
 */
export function internalLinkEnv(): InternalLinkEnv {
  if (!current) throw new Error('internal link not started: call startInternalLink() first');
  return { SKP_RELAY_INTERNAL_URL: current.SKP_RELAY_INTERNAL_URL, SKP_RELAY_INTERNAL_TOKEN_FILE: current.SKP_RELAY_INTERNAL_TOKEN_FILE };
}
