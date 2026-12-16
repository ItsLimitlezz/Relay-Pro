// CTD OBS on the server in the external API, its media (docs/API.md §21, API 1.23 additive;
// docs/SRT.md → CTD OBS on the server). Not api/obs-local.ts, which is the local OBS link (R3: which
// OBS a session reaches, the reserved app id):
//
//   GET /api/v1/obs/local/media?profile=<id>   ingest:read, loopback peers only: the local OBS's feed
//                                              URLs (loopback RTSP) and output URLs (loopback SRT)
//   GET /api/v1/profiles/{id}/obs/local        status:read: which inputs CTD OBS (server) feeds, and
//                                              whether it is publishing into them (no secrets)
//   PUT /api/v1/profiles/{id}/obs/local        system:admin (every profile): mark / unmark inputs
//
// The media route answers 404 (like an unknown path) to anything but a loopback peer that did not come
// through the tunnel: its URLs only work on this machine, and they are secrets.

import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  OBS_LOCAL_READER_USER,
  OBS_LOCAL_SRT_LATENCY_MS,
  type ObsLocalFeed,
  type ObsLocalMedia,
  type ObsLocalOutput,
} from '../../../shared/obs-local.js';
import { srtUrl } from '../../../shared/srt.js';
import { DEFAULT_PROFILE_ID, FEEDS, type ApiTokenInfo, type Feed } from '../../../shared/types.js';
import { obsLocalOf, type ObsLocal } from '../media/obs-local.js';
import { feedPath, guestPath } from '../media/paths.js';
import { srtPassphraseOf } from '../media/srt-encryption.js';
import { srtStatusOf } from '../media/srt-status.js';
import type { AppServices } from '../services.js';
import { isLoopbackPeer } from '../tunnel/trust.js';
import { guestFeedsOf } from './guest-feeds.js';
import { params, query, sendProblem } from './http.js';
import type { V1Context } from './v1.js';

export const ObsLocalInputsBody = z.strictObject({ landscape: z.boolean().optional(), vertical: z.boolean().optional() });

const FEED_NAMES: Record<Feed, string> = { landscape: 'Landscape', vertical: 'Vertical' };

/** The MediaMTX slug of a profile (null = the default profile), or undefined for an unknown one. */
function slugOf(services: AppServices, profileId: string): string | null | undefined {
  if (profileId === DEFAULT_PROFILE_ID) return null;
  const row = services.repos.profiles.get(profileId);
  return row ? row.slug : undefined;
}

function rtspUrl(port: number, path: string, password: string): string {
  return `rtsp://${OBS_LOCAL_READER_USER}:${encodeURIComponent(password)}@127.0.0.1:${port}/${path}`;
}

function feedOnline(services: AppServices, profileId: string, feed: Feed): boolean {
  try {
    return services.media.feed(profileId, feed).online;
  } catch {
    return false;
  }
}

/**
 * Everything the local OBS needs for one profile: what it reads (guest feeds, and the profile's
 * inputs it doesn't feed itself) over loopback RTSP, and where it publishes its two canvases over
 * loopback SRT. Null for an unknown profile. Holds secrets.
 */
export function buildObsLocalMedia(services: AppServices, obsLocal: ObsLocal, profileId: string): ObsLocalMedia | null {
  const slug = slugOf(services, profileId);
  if (slug === undefined) return null;
  const rtsp = obsLocal.rtsp();
  const srt = srtStatusOf(services.media);
  const passphrase = srt.enabled ? srtPassphraseOf(services) : null;
  const read = (path: string): string | null => {
    if (!rtsp.enabled || rtsp.port === null) return null;
    const password = obsLocal.readPassword(path);
    return password ? rtspUrl(rtsp.port, path, password) : null;
  };

  const srtRead = (path: string): string | null => {
    if (!srt.enabled || srt.port === null) return null;
    const password = obsLocal.readPassword(path);
    return password ? srtUrl('127.0.0.1', srt.port, 'read', path, password, OBS_LOCAL_SRT_LATENCY_MS, passphrase) : null;
  };

  const feeds: ObsLocalFeed[] = [];
  for (const feed of FEEDS) {
    if (obsLocal.isMarked(profileId, feed)) continue; // its own output: never read back (a loop)
    const path = feedPath(feed, slug);
    feeds.push({ kind: 'feed', feed, slot: null, name: FEED_NAMES[feed], path, online: feedOnline(services, profileId, feed), url: read(path), srtReadUrl: srtRead(path) });
  }
  for (const g of guestFeedsOf(services)?.list(profileId).guestFeeds ?? []) {
    const path = guestPath(g.slot);
    feeds.push({ kind: 'guest', feed: null, slot: g.slot, name: g.name, path, online: g.online, url: read(path), srtReadUrl: srtRead(path) });
  }

  const output = (feed: Feed): ObsLocalOutput => {
    const path = feedPath(feed, slug);
    const key = obsLocal.publishKey(profileId, feed);
    const url = key && srt.enabled && srt.port !== null ? srtUrl('127.0.0.1', srt.port, 'publish', path, key, OBS_LOCAL_SRT_LATENCY_MS, passphrase) : null;
    return { feed, path, marked: key !== null, publishing: obsLocal.isPublishing(profileId, feed), url };
  };
  const outputs = { landscape: output('landscape'), vertical: output('vertical') };

  // Opaque: changes whenever a URL (or which feeds there are) would. Publishing/online state isn't in it.
  const revision = createHash('sha256')
    .update(JSON.stringify([feeds.map((f) => [f.path, f.name, f.url, f.srtReadUrl]), FEEDS.map((f) => outputs[f].url)]))
    .digest('base64url')
    .slice(0, 16);

  return {
    profileId,
    revision,
    rtsp,
    srt: { enabled: srt.enabled, port: srt.port, encrypted: passphrase !== null, latencyMs: OBS_LOCAL_SRT_LATENCY_MS, reason: srt.reason },
    feeds,
    outputs,
  };
}

/** Registered by v1.ts. */
export function registerObsLocalApiRoutes(app: FastifyInstance, ctx: V1Context): void {
  const { services, requireToken, authOf, resolveProfile } = ctx;

  const obsLocalOr503 = (reply: FastifyReply): ObsLocal | null => {
    const o = obsLocalOf(services);
    if (!o) void sendProblem(reply, 503, 'unavailable', 'CTD OBS (server) is not available on this server.');
    return o;
  };

  /** `{id}` or `?profile=` checked against the token; null after sending the problem. */
  const profileOf = (req: FastifyRequest, reply: FastifyReply, raw: unknown): string | null => {
    const p = resolveProfile(authOf(req).token, raw, DEFAULT_PROFILE_ID);
    if (!p.ok) {
      void sendProblem(reply, p.status, p.code, p.detail);
      return null;
    }
    const id = p.profile ?? DEFAULT_PROFILE_ID;
    if (slugOf(services, id) === undefined) {
      void sendProblem(reply, 404, 'unknown_profile', 'No profile with this id (see GET /api/v1/profiles).');
      return null;
    }
    return id;
  };

  app.get('/obs/local/media', { preHandler: requireToken('ingest:read') }, async (req, reply) => {
    // Loopback only (and never through the tunnel, whose peer is loopback too): the URLs work only here.
    if (!isLoopbackPeer(req.raw)) return sendProblem(reply, 404, 'not_found', `No such endpoint: ${req.method} /api/v1/obs/local/media`);
    const obsLocal = obsLocalOr503(reply);
    if (!obsLocal) return reply;
    const id = profileOf(req, reply, query(req).profile);
    if (id === null) return reply;
    await obsLocal.load();
    const media = buildObsLocalMedia(services, obsLocal, id);
    if (!media) return sendProblem(reply, 404, 'unknown_profile', 'No profile with this id (see GET /api/v1/profiles).');
    return reply.header('cache-control', 'no-store').send(media);
  });

  app.get('/profiles/:id/obs/local', { preHandler: requireToken('status:read') }, async (req, reply) => {
    const obsLocal = obsLocalOr503(reply);
    if (!obsLocal) return reply;
    const id = profileOf(req, reply, params(req).id);
    if (id === null) return reply;
    return reply.header('cache-control', 'no-store').send(obsLocal.inputs(id));
  });

  app.put('/profiles/:id/obs/local', { preHandler: requireToken('system:admin') }, async (req, reply) => {
    const { token } = authOf(req);
    if (token.profileId !== null && token.profileId !== undefined) {
      return sendProblem(reply, 403, 'profile_forbidden', 'Marking inputs needs a system:admin token that is not limited to one profile.');
    }
    const obsLocal = obsLocalOr503(reply);
    if (!obsLocal) return reply;
    const id = profileOf(req, reply, params(req).id);
    if (id === null) return reply;
    const body = ObsLocalInputsBody.safeParse(req.body ?? {});
    if (!body.success) return sendProblem(reply, 400, 'invalid', 'Body: {"landscape": true|false, "vertical": true|false} (either or both).');
    const changed = await obsLocal.setMarked(id, body.data);
    if (changed.length > 0) auditApi(services, req, token, id, obsLocal);
    return reply.header('cache-control', 'no-store').send(obsLocal.inputs(id));
  });
}

function auditApi(services: AppServices, req: FastifyRequest, token: ApiTokenInfo, profileId: string, obsLocal: ObsLocal): void {
  services.repos.audit.log({
    userId: null,
    username: null,
    action: 'obs_local.inputs',
    detail: `profile=${profileId} fed by CTD OBS (server): ${obsLocal.marked(profileId).join(', ') || 'none'}, by API token ${JSON.stringify(token.name)} (${token.prefix}…)`,
    ip: req.ip ?? null,
  });
}
