import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import { ZodError } from 'zod';
import dockRoutes from '../api/dock.js';
import { lanHttpPlugin } from '../api/lan.js';
import v1Routes, { API_PREFIX } from '../api/v1.js';
import { EDITION_META, PRODUCT_NAME, type Edition } from '../../../shared/shell.js';
import overlayModeration from '../chat/overlay-moderation.js';
import { DriverError } from '../platforms/types.js';
import type { AppServices, TlsMaterial } from '../services.js';
import studioRoutes from '../studio/routes.js';
import obsRoutes from '../studio/obs-routes.js';
import authPlugin from './auth-plugin.js';
import { brandOf, editionOf, isMax } from '../edition.js';
import { sendError, type RouteOptions } from './guards.js';
import accountRoutes from './routes/accounts.js';
import assetRoutes from './routes/assets.js';
import auditRoutes from './routes/audit.js';
import authRoutes from './routes/auth.js';
import browserRoutes from './routes/browser.js';
import chatRoutes from './routes/chat.js';
import destinationRoutes from './routes/destinations.js';
import feedPreviewRoutes from './routes/feed-preview.js';
import guestFeedRoutes from './routes/guest-feeds.js';
import issueRoutes from './routes/issues.js';
import guestRouteRoutes from './routes/guest-routes.js';
import pullLinkRoutes from './routes/pull-links.js';
import healthRoutes from './routes/health.js';
import ingestRoutes from './routes/ingest.js';
import musicRoutes from './routes/music.js';
import pairingRoutes from './routes/pairings.js';
import scopeUpgradeRoutes from './routes/scope-upgrades.js';
import platformRoutes from './routes/platforms.js';
import profileRoutes from './routes/profiles.js';
import reportRoutes from './routes/reports.js';
import sessionRoutes from './routes/session.js';
import settingsRoutes from './routes/settings.js';
import shellRoutes from './routes/shell.js'; // Relay Pro §9: one interface
import setupRoutes from './routes/setup.js';
import systemRoutes from './routes/system.js';
import tokenRoutes from './routes/tokens.js';
import obsWebhookRoutes from './routes/obs-webhooks.js'; // Relay Pro §3
import userRoutes from './routes/users.js';
import wsRoutes from './routes/ws.js';
// Relay Pro §5: remote access through a Cloudflare tunnel (server/src/tunnel/).
import remoteAccessRoutes from '../tunnel/routes.js';
import srtEncryptionRoutes from './routes/srt-encryption.js';
import obsLocalRoutes from './routes/obs-local.js'; // Relay Max: CTD OBS on the server
import { tunnelTrustPlugin } from '../tunnel/trust.js';

/** Where the built web UI lives (vite build output). Missing in dev — the Vite dev server serves it. */
function webDir(): string | null {
  const dir = path.resolve(process.env.WEB_DIR ?? 'dist/web');
  return fs.existsSync(path.join(dir, 'index.html')) ? dir : null;
}

/**
 * The web UI's page for an edition other than the one it was built as (Relay Pro): the product's
 * name wherever the file has it, and the edition as a tag the page's script reads before anyone
 * has signed in (shared/shell.ts EDITION_META).
 */
export function webPage(html: string, edition: Edition, brand: string): string {
  const named = html.split(PRODUCT_NAME).join(brand);
  const tag = `<meta name="${EDITION_META}" content="${edition}" />`;
  if (/<head[\s>]/i.test(named)) return named.replace(/<head(\s[^>]*)?>/i, (head) => `${head}\n    ${tag}`);
  // No <head> to put it in: straight after the doctype (before it, the browser would drop to quirks mode).
  return named.replace(/^(\s*<!doctype[^>]*>)?/i, (doctype) => `${doctype}${tag}`);
}

/** The home-screen manifest with that name; null when the file is missing or unreadable (the file is served as it is). */
export function webManifest(file: string, brand: string): string | null {
  try {
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    return JSON.stringify({ ...manifest, name: brand, short_name: brand }, null, 2);
  } catch {
    return null;
  }
}

/** Relay Max's icons, made by scripts/icons.mjs with the names Relay Pro's have (web/public/max/). */
const MAX_ICONS: Record<string, string> = {
  'favicon.svg': 'image/svg+xml',
  'favicon.ico': 'image/x-icon',
  'icon-192.png': 'image/png',
  'icon-512.png': 'image/png',
  'icon-maskable.svg': 'image/svg+xml',
  'apple-touch-icon.png': 'image/png',
};

/** Those of them that are there, by the address each is served at; one that is missing leaves Relay Pro's file at it. */
export function maxIcons(dir: string): Map<string, { type: string; body: Buffer }> {
  const icons = new Map<string, { type: string; body: Buffer }>();
  for (const [name, type] of Object.entries(MAX_ICONS)) {
    try {
      icons.set(`/${name}`, { type, body: fs.readFileSync(path.join(dir, 'max', name)) });
    } catch {
      // Not in this build.
    }
  }
  return icons;
}

export async function buildApp(services: AppServices, tlsMaterial: TlsMaterial | null): Promise<FastifyInstance> {
  const { config } = services;
  const app = Fastify({
    loggerInstance: services.log.child({ mod: 'http' }),
    trustProxy: config.trustProxy,
    disableRequestLogging: true,
    bodyLimit: 1024 * 1024,
    ...(tlsMaterial ? { https: { key: tlsMaterial.key, cert: tlsMaterial.cert } } : {}),
  }) as unknown as FastifyInstance;

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) {
      return sendError(reply, 400, err.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), 'invalid');
    }
    if (err instanceof DriverError) {
      return sendError(reply, 400, err.message, err.code);
    }
    const e = err as { statusCode?: number; message?: string; code?: unknown };
    if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) {
      // Keep machine-readable codes from our own errors; Fastify's internal FST_* codes aren't API codes.
      const code = typeof e.code === 'string' && !e.code.startsWith('FST_') ? e.code : undefined;
      return sendError(reply, e.statusCode, e.message ?? 'Bad request', code);
    }
    req.log.error({ err }, 'request failed');
    return sendError(reply, 500, 'Internal error');
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
        connectSrc: ["'self'"],
        // The live preview plays through Media Source Extensions (hls.js): a blob: URL on the <video>.
        mediaSrc: ["'self'", 'blob:'],
        fontSrc: ["'self'", 'data:'],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        upgradeInsecureRequests: tlsMaterial ? [] : null,
      },
    },
    hsts: tlsMaterial ? { maxAge: 15552000, includeSubDomains: false } : false,
    crossOriginEmbedderPolicy: false,
  });
  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  await app.register(websocket, { options: { maxPayload: 1024 * 1024 } });

  const opts: RouteOptions = { services };
  // Relay Pro §5: requests from the tunnel listener are the internet (client IP = Cf-Connecting-Ip),
  // before rate limits, the auth plugin and every route.
  await app.register(tunnelTrustPlugin);
  // After helmet: LAN plain-HTTP requests (TlsManager.setLanHandler) drop the HTTPS-only headers.
  await app.register(lanHttpPlugin, opts);
  await app.register(authPlugin, opts);

  await app.register(healthRoutes, opts);
  await app.register(setupRoutes, opts);
  await app.register(authRoutes, opts);
  await app.register(userRoutes, opts);
  await app.register(auditRoutes, opts);
  await app.register(platformRoutes, opts);
  // Profiles: independent streaming set-ups (per-profile routes take ?profile=, see shared/api.ts).
  await app.register(profileRoutes, opts);
  await app.register(accountRoutes, opts);
  await app.register(destinationRoutes, opts);
  await app.register(sessionRoutes, opts);
  await app.register(ingestRoutes, opts);
  // Feed thumbnails + the live preview (LL-HLS proxied from the loopback MediaMTX, docs/PREVIEW.md).
  await app.register(feedPreviewRoutes, opts);
  await app.register(guestFeedRoutes, opts);
  await app.register(issueRoutes, opts);
  await app.register(guestRouteRoutes, opts);
  await app.register(pullLinkRoutes, opts);
  await app.register(srtEncryptionRoutes, opts); // Settings → OBS setup → SRT encryption (docs/SRT.md)
  if (isMax(services.config)) await app.register(obsLocalRoutes, opts); // Relay Max only: inputs fed by CTD OBS (server) (docs/SRT.md)
  await app.register(chatRoutes, opts);
  // Spotify now playing + chat song requests (Settings → Spotify).
  await app.register(musicRoutes, opts);
  await app.register(settingsRoutes, opts);
  await app.register(remoteAccessRoutes, opts); // Relay Pro §5: Settings → Remote access
  await app.register(reportRoutes, opts);
  await app.register(systemRoutes, opts);
  await app.register(shellRoutes, opts); // Relay Pro §9: the menu both halves show (GET /api/pro/shell)
  await app.register(browserRoutes, opts);
  await app.register(wsRoutes, opts);
  await app.register(tokenRoutes, opts);
  await app.register(obsWebhookRoutes, opts); // Relay Pro §3: Settings → OBS → OBS webhook
  await app.register(assetRoutes, opts);
  // The hub's admin side: pending app pairings + connected apps (Settings → API).
  await app.register(pairingRoutes, opts);
  // Apps asking for more scopes for the token they hold (Settings → API).
  await app.register(scopeUpgradeRoutes, opts);
  await app.register(overlayModeration, opts);
  // External API (bearer tokens, docs/API.md) + the OBS dock page that uses it.
  await app.register(v1Routes, { ...opts, prefix: API_PREFIX });
  await app.register(dockRoutes, opts);

  // The web UI's page and home-screen manifest carry the product's name. The files are built once,
  // as Relay Pro's; Relay Max's are those with the name changed and the edition written in, made
  // here at start (webPage, webManifest) and served in place of the files. So are its icons, at the
  // same addresses: every page of both halves names /favicon.svg and gets this product's.
  const dir = webDir();
  const edition = editionOf(config);
  const page = dir && edition === 'max' ? webPage(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), edition, brandOf(config)) : null;
  const manifest = dir && edition === 'max' ? webManifest(path.join(dir, 'manifest.webmanifest'), brandOf(config)) : null;

  // Relay Pro's Studio: CTD Overlay under /studio/, and its /o/, /sdk/, /media/ (studio/routes.ts).
  await app.register(studioRoutes, opts);
  // Relay Max only: CTD OBS Web under /obs/, for signed-in admins and operators (studio/obs-routes.ts).
  // In Relay Pro there is no such address: it is an unknown page like any other.
  // While video is off or can't be reached, a person who opens /obs/ gets Relay's own web UI page
  // there (the Switcher page says what the state is and what can be done), not the proxy's bare one.
  if (isMax(services.config)) await app.register(obsRoutes, { ...opts, webPage: () => page });

  if (dir) {
    // Files this edition answers itself. The static plugin passes them on (allowedPath) and they
    // are answered below, with every other address it does not know.
    const own = new Map<string, { type: string; body: string | Buffer }>(edition === 'max' ? maxIcons(dir) : []);
    if (page !== null) own.set('/index.html', { type: 'text/html; charset=utf-8', body: page });
    if (manifest !== null) own.set('/manifest.webmanifest', { type: 'application/manifest+json; charset=utf-8', body: manifest });
    const sendOwn = (reply: FastifyReply, file: { type: string; body: string | Buffer }) => reply.type(file.type).header('cache-control', 'no-cache').send(file.body);
    const sendPage = (reply: FastifyReply) => {
      const mine = own.get('/index.html');
      return mine ? sendOwn(reply, mine) : reply.type('text/html').sendFile('index.html');
    };
    await app.register(fastifyStatic, {
      root: dir,
      prefix: '/',
      wildcard: false,
      index: page === null ? ['index.html'] : false,
      ...(own.size > 0 ? { allowedPath: (pathName: string) => !own.has(pathName) } : {}),
    });
    app.setNotFoundHandler((req, reply) => {
      const url = req.raw.url ?? '/';
      const mine = own.get(url.split('?')[0] ?? '');
      if (mine && (req.method === 'GET' || req.method === 'HEAD')) return sendOwn(reply, mine);
      if (req.method === 'GET' && !url.startsWith('/api/') && !url.startsWith('/overlay/')) {
        return sendPage(reply);
      }
      return sendError(reply, 404, 'Not found', 'not_found');
    });
  } else {
    app.setNotFoundHandler((_req, reply) => sendError(reply, 404, 'Not found', 'not_found'));
  }

  return app;
}
