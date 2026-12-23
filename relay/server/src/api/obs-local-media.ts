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
//
// Off means inert: while server mode is off (R1's word: obsLocal.on) all three answer 404
// `not_found`, as a Relay without them does.
//
// The same builders (obsLocalReadUrl, obsLocalOutput) give the built-in token its addresses on the
// endpoints a paired CTD OBS uses (api/obs-builtin.ts), so there is one place that writes them.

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
import { SWITCHER, VIDEO_CAP } from '../../../shared/words.js';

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
 * Where the local OBS reads one MediaMTX path: `rtsp://ctdobs:<password>@127.0.0.1:<port>/<path>`
 * (a secret), or null while the RTSP listener is off (server mode off, OBS_LOCAL_RTSP_PORT=0, the
 * port taken). Always 127.0.0.1: the host is a constant here, never anything a request says.
 */
export function obsLocalReadUrl(obsLocal: ObsLocal, path: string): string | null {
  const rtsp = obsLocal.rtsp();
  if (!rtsp.enabled || rtsp.port === null) return null;
  const password = obsLocal.readPassword(path);
  return password ? rtspUrl(rtsp.port, path, password) : null;
}

/**
 * May the local OBS read this profile input as a feed? Never one marked as fed by it, and never
 * either input of the profile it runs, marked or not: those are where it sends (no feedback loop).
 * The auth hook has the same rule (mediamtx.ts obsLocalReadPassword).
 */
export function obsLocalMayReadInput(obsLocal: ObsLocal, profileId: string, feed: Feed): boolean {
  return !obsLocal.isMarked(profileId, feed) && !obsLocal.ownOutput(profileId);
}

/** Why an output has no address, in plain words for the page of CTD OBS; null when it has one. */
export type ObsLocalOutputAddress = { url: string; reason: null } | { url: null; reason: string };

export const OUTPUT_NOT_MARKED = `This input is not fed by the ${SWITCHER}. An admin links it in Relay (Settings, or PUT /api/v1/profiles/{id}/obs/local).`;
export const OUTPUT_SERVER_MODE_OFF = `${VIDEO_CAP} is switched off on this server.`;

/**
 * Where the local OBS publishes one canvas: SRT to 127.0.0.1 with its own key for that input
 * (never the profile's OBS key), with the passphrase while SRT encryption is on. Null, with the
 * reason, while the input isn't marked, SRT is off or server mode is off. Always 127.0.0.1.
 */
export function obsLocalOutput(services: AppServices, obsLocal: ObsLocal, profileId: string, feed: Feed, slug: string | null): ObsLocalOutputAddress {
  if (!obsLocal.on) return { url: null, reason: OUTPUT_SERVER_MODE_OFF };
  const srt = srtStatusOf(services.media);
  if (!srt.enabled || srt.port === null) return { url: null, reason: srt.reason ?? 'SRT is off on this server.' };
  const key = obsLocal.publishKey(profileId, feed);
  if (!key) return { url: null, reason: OUTPUT_NOT_MARKED };
  return { url: srtUrl('127.0.0.1', srt.port, 'publish', feedPath(feed, slug), key, OBS_LOCAL_SRT_LATENCY_MS, srtPassphraseOf(services)), reason: null };
}

/**
 * Everything the local OBS needs for one profile: what it reads (guest feeds, and the inputs of a
 * profile it does not run that it doesn't feed) over loopback RTSP, and where it publishes its two
 * canvases over loopback SRT. Null for an unknown profile. Holds secrets.
 */
export function buildObsLocalMedia(services: AppServices, obsLocal: ObsLocal, profileId: string): ObsLocalMedia | null {
  const slug = slugOf(services, profileId);
  if (slug === undefined) return null;
  const rtsp = obsLocal.rtsp();
  const srt = srtStatusOf(services.media);
  const passphrase = srt.enabled ? srtPassphraseOf(services) : null;

  const feeds: ObsLocalFeed[] = [];
  for (const feed of FEEDS) {
    if (!obsLocalMayReadInput(obsLocal, profileId, feed)) continue; // its own output: never read back (a loop)
    const path = feedPath(feed, slug);
    feeds.push({ kind: 'feed', feed, slot: null, name: FEED_NAMES[feed], path, online: feedOnline(services, profileId, feed), url: obsLocalReadUrl(obsLocal, path) });
  }
  for (const g of guestFeedsOf(services)?.list(profileId).guestFeeds ?? []) {
    const path = guestPath(g.slot);
    feeds.push({ kind: 'guest', feed: null, slot: g.slot, name: g.name, path, online: g.online, url: obsLocalReadUrl(obsLocal, path) });
  }

  const output = (feed: Feed): ObsLocalOutput => {
    const { url } = obsLocalOutput(services, obsLocal, profileId, feed, slug);
    return { feed, path: feedPath(feed, slug), marked: obsLocal.publishKey(profileId, feed) !== null, publishing: obsLocal.isPublishing(profileId, feed), url };
  };
  const outputs = { landscape: output('landscape'), vertical: output('vertical') };

  // Opaque: changes whenever a URL (or which feeds there are) would. Publishing/online state isn't in it.
  const revision = createHash('sha256')
    .update(JSON.stringify([feeds.map((f) => [f.path, f.name, f.url]), FEEDS.map((f) => outputs[f].url)]))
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

  /**
   * The routes exist only while server mode is on (off means inert): with it off, or in a Relay
   * with no CTD OBS, they answer 404 `not_found`, as an unknown path does.
   */
  const obsLocalOr404 = (req: FastifyRequest, reply: FastifyReply): ObsLocal | null => {
    const o = obsLocalOf(services);
    if (o?.on) return o;
    void sendProblem(reply, 404, 'not_found', `No such endpoint: ${req.method} ${req.url.split('?')[0] ?? ''}`);
    return null;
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
    const obsLocal = obsLocalOr404(req, reply);
    if (!obsLocal) return reply;
    const id = profileOf(req, reply, query(req).profile);
    if (id === null) return reply;
    await obsLocal.load();
    const media = buildObsLocalMedia(services, obsLocal, id);
    if (!media) return sendProblem(reply, 404, 'unknown_profile', 'No profile with this id (see GET /api/v1/profiles).');
    return reply.header('cache-control', 'no-store').send(media);
  });

  app.get('/profiles/:id/obs/local', { preHandler: requireToken('status:read') }, async (req, reply) => {
    const obsLocal = obsLocalOr404(req, reply);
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
    const obsLocal = obsLocalOr404(req, reply);
    if (!obsLocal) return reply;
    const id = profileOf(req, reply, params(req).id);
    if (id === null) return reply;
    const body = ObsLocalInputsBody.safeParse(req.body ?? {});
    if (!body.success) return sendProblem(reply, 400, 'invalid', 'Body: {"landscape": true|false, "vertical": true|false} (either or both).');
    // Marking while the profile is live is refused (ObsLocalLiveError → 409 `session_live`).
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
    detail: `profile=${profileId} fed by the ${SWITCHER}: ${obsLocal.marked(profileId).join(', ') || 'none'}, by API token ${JSON.stringify(token.name)} (${token.prefix}…)`,
    ip: req.ip ?? null,
  });
}
