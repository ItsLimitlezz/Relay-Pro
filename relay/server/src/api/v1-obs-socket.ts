// The OBS socket relay's API (obs-relay.ts, docs/API.md §12):
// - GET /api/v1/obs/socket (WebSocket, obs:control): the relay CTD Live mobile connects to from anywhere.
// - PUT /api/v1/apps/{appId}/obs-websocket (obs:write): the CTD OBS plugin reports OBS's WebSocket
//   settings (on, port, password, its LAN address) so nobody has to type them into Relay.
// - GET /api/v1/apps/{appId}/obs/uplink (WebSocket, obs:write; Relay Pro): the OBS uplink the CTD
//   OBS plugin dials out to and keeps open (obs-uplink.ts, docs/API.md §12.3). Relay reaches OBS
//   through it first, and never connects to the OBS computer.
// - GET /api/v1/apps/{appId}/obs/socket (WebSocket, obs:control; API 1.23, RELAY MAX): the same
//   relay, to the OBS the phone picked: the CTD OBS inside Relay Pro (`ctd-obs-server`, server mode)
//   or a desktop CTD OBS's uplink. GET /api/v1/obs/targets lists what a phone may pick.

import net from 'node:net';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { classifyIp, normalizeIp } from '../tls/public-ip.js';
import { params, sendProblem } from './http.js';
import { APP_ID_RE } from './hub.js';
import { MAX_SOCKETS_PER_TOKEN, obsRelayFor } from './obs-relay.js';
import { LOCAL_OBS_APP_ID } from './obs-local.js';
import { PRODUCT_NAMES } from '../../../shared/shell.js';
import { SWITCHER, VIDEO_CAP, wordsAreMax } from '../../../shared/words.js';
import { OBS_UPLINK_SUBPROTOCOL, UPLINK_MAX_UPLINKS, uplinkServes } from './obs-uplink.js';
import type { V1Context } from './v1.js';

const ObsWebSocketBody = z.strictObject({
  enabled: z.boolean(),
  port: z.number().int().min(1).max(65535),
  authRequired: z.boolean(),
  password: z.string().max(256).nullable().optional(),
  /** The OBS machine's LAN addresses, best first (the plugin knows them; Relay may only see a NAT). */
  addresses: z.array(z.string().max(64)).max(8).optional(),
});

/** OBS's LAN address: the first private address the plugin listed, else the request's own address if private. */
export function obsHostFrom(addresses: readonly string[] | undefined, requestIp: string | undefined): string | null {
  const isLan = (a: string) => net.isIP(a) !== 0 && classifyIp(a) === 'private';
  for (const a of addresses ?? []) {
    const ip = normalizeIp(a.trim());
    if (ip && isLan(ip)) return ip;
  }
  const own = requestIp ? normalizeIp(requestIp) : null;
  return own && isLan(own) ? own : null;
}

export function registerObsSocketRoute(app: FastifyInstance, ctx: V1Context): void {
  const { services } = ctx;
  const relay = obsRelayFor(services);

  const socketSlot = async (req: FastifyRequest, reply: FastifyReply) => {
    const { token } = ctx.authOf(req);
    if (relay.socketsFor(token.id) >= MAX_SOCKETS_PER_TOKEN) {
      reply.header('retry-after', '30');
      return sendProblem(reply, 429, 'rate_limited', `At most ${MAX_SOCKETS_PER_TOKEN} ${wordsAreMax() ? 'control connections' : 'OBS sockets'} per token; close one first.`);
    }
  };

  app.get('/obs/socket', { websocket: true, preHandler: [ctx.requireToken('obs:control'), socketSlot] }, (socket, req) => {
    relay.accept(socket, ctx.authOf(req).token, req.ip ?? null);
  });

  // API 1.23: which OBSes this phone may pick, and the one /obs/socket reaches by default.
  app.get('/obs/targets', { preHandler: ctx.requireToken('obs:control') }, async (req, reply) => {
    const { token } = ctx.authOf(req);
    return reply.header('cache-control', 'no-store').send({ items: relay.targets(token.profileId ?? null) });
  });

  // API 1.23: a picked OBS must be one the phone may use. Refused before the upgrade when the id is
  // malformed (400), unknown or the local CTD OBS is off (404), or another profile's (403); one that
  // is registered but not connected is accepted and closed with 4100, like /obs/socket with no OBS.
  const pickable = async (req: FastifyRequest, reply: FastifyReply) => {
    const { token } = ctx.authOf(req);
    const id = params(req).appId;
    if (typeof id !== 'string' || !APP_ID_RE.test(id)) return sendProblem(reply, 400, 'invalid', 'App id: [a-z0-9-], 1 to 40 characters');
    if (id === LOCAL_OBS_APP_ID) {
      if (!relay.local.enabled) return sendProblem(reply, 404, 'not_found', wordsAreMax() ? `${VIDEO_CAP} is switched off on this server.` : 'CTD OBS isn\'t running on this server (server mode is off).');
      if (!relay.local.serves(token.profileId ?? null)) return sendProblem(reply, 403, 'profile_forbidden', `"${id}" runs another profile's show.`);
      return;
    }
    const appRecord = services.apps.get(id);
    if (!appRecord) return sendProblem(reply, 404, 'not_found', `No app is registered as "${id}".`);
    if (!uplinkServes(appRecord.profileId ?? null, token.profileId ?? null)) {
      return sendProblem(reply, 403, 'profile_forbidden', `"${id}" serves another profile.`);
    }
  };

  app.get('/apps/:appId/obs/socket', { websocket: true, preHandler: [ctx.requireToken('obs:control'), pickable, socketSlot] }, (socket, req) => {
    relay.accept(socket, ctx.authOf(req).token, req.ip ?? null, String(params(req).appId));
  });

  // The plugin's own app, registered by this very token (like PUT …/obs-websocket and POST …/events).
  // Only the token decides: where the request comes from (LAN, loopback, the tunnel) grants nothing.
  const ownApp = async (req: FastifyRequest, reply: FastifyReply) => {
    const { token } = ctx.authOf(req);
    const id = params(req).appId;
    if (typeof id !== 'string' || !APP_ID_RE.test(id)) return sendProblem(reply, 400, 'invalid', 'App id: [a-z0-9-], 1 to 40 characters');
    // The server's own CTD OBS is reached on loopback, never by uplink: no uplink under its id, also
    // not for an app that registered the id before it was reserved (it would be a second OBS with
    // the reserved id in GET /obs/targets).
    if (id === LOCAL_OBS_APP_ID) return sendProblem(reply, 409, 'app_owned', `"${id}" is reserved for ${wordsAreMax() ? `${PRODUCT_NAMES.max}'s own ${SWITCHER}` : `the CTD OBS built into ${PRODUCT_NAMES.max}`}; pick another app id.`);
    const appRecord = services.apps.get(id);
    if (!appRecord) return sendProblem(reply, 404, 'not_found', `No app is registered as "${id}": register it first (PUT /api/v1/apps/${id}).`);
    if (appRecord.tokenId !== token.id) return sendProblem(reply, 409, 'app_owned', `"${id}" was registered by another token.`);
  };
  const uplinkProtocol = async (req: FastifyRequest, reply: FastifyReply) => {
    const offered = String(req.headers['sec-websocket-protocol'] ?? '')
      .split(',')
      .map((p) => p.trim());
    if (!offered.includes(OBS_UPLINK_SUBPROTOCOL)) {
      return sendProblem(reply, 400, 'invalid', `Open the uplink as a WebSocket with subprotocol ${OBS_UPLINK_SUBPROTOCOL} (docs/API.md §12.3).`);
    }
  };

  // UPLINK_MAX_UPLINKS at once (what this one would replace, its app id's and its token's, aside).
  const uplinkRoom = async (req: FastifyRequest, reply: FastifyReply) => {
    const { token } = ctx.authOf(req);
    if (!relay.uplinks.hasRoomFor({ appId: String(params(req).appId), tokenId: token.id })) {
      reply.header('retry-after', '30');
      return sendProblem(reply, 429, 'rate_limited', wordsAreMax() ? `At most ${UPLINK_MAX_UPLINKS} other computers at once; disconnect one first.` : `At most ${UPLINK_MAX_UPLINKS} OBS uplinks at once; disconnect another OBS computer first.`);
    }
  };

  app.get('/apps/:appId/obs/uplink', { websocket: true, preHandler: [ctx.requireToken('obs:write'), ownApp, uplinkProtocol, uplinkRoom] }, (socket, req) => {
    const { token } = ctx.authOf(req);
    const appRecord = services.apps.get(String(params(req).appId));
    if (!appRecord || appRecord.tokenId !== token.id) {
      socket.close(4301, 'This app was removed from Relay.');
      return;
    }
    relay.uplinks.accept(socket, { appId: appRecord.id, tokenId: token.id, name: appRecord.name, profileId: appRecord.profileId ?? null });
  });

  app.put('/apps/:appId/obs-websocket', { preHandler: ctx.requireToken('obs:write'), bodyLimit: 4096 }, async (req, reply) => {
    const { token } = ctx.authOf(req);
    const id = params(req).appId;
    if (typeof id !== 'string' || !APP_ID_RE.test(id)) return sendProblem(reply, 400, 'invalid', 'App id: [a-z0-9-], 1 to 40 characters');
    const appRecord = services.apps.get(id);
    if (!appRecord) return sendProblem(reply, 404, 'not_found', `No app is registered as "${id}": register it first (PUT /api/v1/apps/${id}).`);
    if (appRecord.tokenId !== token.id) return sendProblem(reply, 409, 'app_owned', `"${id}" was registered by another token.`);
    const parsed = ObsWebSocketBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      return sendProblem(reply, 400, 'invalid', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
    }
    const body = parsed.data;
    const host = obsHostFrom(body.addresses, req.ip);
    const { changed } = await relay.reportFromPlugin({
      appId: id,
      tokenId: token.id,
      appName: appRecord.name,
      enabled: body.enabled,
      port: body.port,
      authRequired: body.authRequired,
      ...(body.password !== undefined ? { password: body.password } : {}),
      host,
    });
    // Never log or audit the password itself; only what changed, and only when something did.
    if (changed.length > 0) {
      services.repos.audit.log({
        userId: null,
        username: null,
        action: 'obs_relay.plugin_update',
        detail: `OBS WebSocket settings from ${appRecord.name} (${id}): ${changed.join(', ')}`,
        ip: req.ip ?? null,
      });
      services.log.info({ appId: id, changed }, 'obs relay: OBS WebSocket settings updated by the plugin');
    }
    const status = await relay.status();
    return reply
      .header('cache-control', 'no-store')
      .send({ host: status.host ?? host, port: status.port, hasPassword: status.hasPassword, manualHost: status.host !== null, uplink: relay.uplinks.get(id) !== null });
  });

  app.addHook('preClose', async () => {
    relay.closeAll();
  });
}
