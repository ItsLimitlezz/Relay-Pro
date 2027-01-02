// What this machine can do (docs/TRANSCODING.md §4): the cached transcoding capability probe, for
// every signed-in user (Settings → About / Transcoding), the admin's "check again", and the
// server-wide transcoding switch (settings key 'transcode'). The probe itself starts in main.ts.
// Also the Studio's state (CTD Overlay, run by Relay: studio/), and CTD OBS's (studio/obs.ts):
// its state and health for everyone signed in; its Settings toggle, start, stop and restart for admins.

import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { TranscodeSettingsResponse } from '../../../../shared/api.js';
import { MAX_WORKERS_LIMIT } from '../../../../shared/transcode.js';
import type { StudioStatusResponse } from '../../../../shared/studio-status.js';
import { transcodeCapabilitiesFor } from '../../media/transcode-capabilities.js';
import { readTranscodeSettings, TRANSCODE_SETTINGS_KEY } from '../../media/transcode-settings.js';
import type { AppServices } from '../../services.js';
import { studioOf } from '../../studio/index.js';
import { obsOf, serverObsFeedChanged } from '../../studio/obs.js';
import { ObsProfileError, obsLinkOf } from '../../studio/obs-link.js';
import { audit, requireAdmin, requireUser, sendError, type RouteOptions } from '../guards.js';
import { installErrorHandler } from '../validation.js';
import { SWITCHER, VIDEO, VIDEO_CAP } from '../../../../shared/words.js';
import { SYSTEM_LOGS_MAX_TAIL, SYSTEM_LOGS_TAIL, type SystemLogsResponse } from '../../../../shared/server-obs.js';
import { LOG_LINE_MAX, logBufferOf, maskLogText } from '../../log-view.js';
import { maxLogText } from '../../max-words.js';
import { obsCall, obsCallError } from '../../studio/obs-call.js';
import { registerVideoSettingsRoutes } from './system-video.js';
import { registerNdiRoutes } from './system-ndi.js';
import { registerRecordingsRoutes } from './system-recordings.js';
import { registerVideoOverlayRoutes } from './system-video-overlays.js';
import { registerDeskRoutes } from './system-desk.js';
import { registerFirstStartRoutes } from './system-first-start.js';

/** What the engine's routes answer on a server that has none (Relay Pro: http/app.ts never asks). */
const NO_ENGINE = 'This server has no video engine';

const obsBody = z.strictObject({ enabled: z.boolean() });
const obsProfileBody = z.strictObject({ profileId: z.string().min(1).max(64) });

/** Auto go-live of every profile as it counts now (SessionState.autoGoLive). Never throws. */
function autoGoLiveNow(services: AppServices): Map<string, boolean> {
  const out = new Map<string, boolean>();
  try {
    for (const orch of services.orchestrators.all()) out.set(orch.profileId, orch.state().autoGoLive);
  } catch {
    // no go-live engines to ask (a tool, a test)
  }
  return out;
}

/**
 * After something that may have changed what CTD OBS feeds (the switch, a start, a restart): the
 * go-live engines look again (studio/obs.ts: serverObsFeedChanged), and a profile whose auto
 * go-live counts differently now is written to the audit log. Nothing is saved for it: for the
 * profile CTD OBS feeds, auto go-live is off unless someone turned it on for it, and a profile it
 * no longer feeds has its own setting again (orchestrator.ts). A profile that is live keeps what it
 * has until its show has ended, so there is no entry for it here.
 */
function followObsFeed(services: AppServices, req: FastifyRequest, before: Map<string, boolean>): void {
  serverObsFeedChanged(services);
  for (const [profileId, now] of autoGoLiveNow(services)) {
    if (before.get(profileId) === now) continue;
    audit(services, req, 'session.auto', now ? `on: profile ${profileId}'s own setting again (${SWITCHER} no longer feeds it)` : `off: ${SWITCHER} feeds profile ${profileId}`);
  }
}

const settingsBody = z.strictObject({
  enabled: z.boolean().optional(),
  maxWorkers: z.number().int().min(1).max(MAX_WORKERS_LIMIT).optional(),
});

function transcodeResponse(services: AppServices): TranscodeSettingsResponse {
  return { settings: readTranscodeSettings(services.repos.settings), capabilities: transcodeCapabilitiesFor(services).get() };
}

const systemRoutes: FastifyPluginAsync<RouteOptions> = async (app, { services }) => {
  installErrorHandler(app);

  app.get('/api/system/transcode-capabilities', { preHandler: requireUser }, async (_req, reply) => {
    return reply.header('cache-control', 'no-store').send(transcodeCapabilitiesFor(services).get());
  });

  // Run the probe again (new GPU passed through, driver fixed). Low-priority test encodes; streams
  // that are running keep their encoder. Answers when the probe finished.
  app.post('/api/system/transcode-capabilities/refresh', { preHandler: requireAdmin }, async (req, reply) => {
    const caps = await transcodeCapabilitiesFor(services).start();
    audit(services, req, 'transcode.recheck', caps.state === 'ready' ? `working=${caps.encoders.filter((e) => e.ok).map((e) => e.encoder).join(',') || 'none'}` : caps.state);
    return reply.header('cache-control', 'no-store').send(caps);
  });

  // Relay Pro's Studio (CTD Overlay, run by Relay): starting | running | restarting | stopped |
  // disabled, its pid, restarts and last exit (docs/relay-pro/STUDIO.md).
  app.get('/api/system/studio', { preHandler: requireUser }, async (_req, reply) => {
    const studio = studioOf(services);
    const status: StudioStatusResponse = studio?.status() ?? { state: 'disabled', pid: null, port: null, restarts: 0, lastExit: null, problem: null, since: null };
    return reply.header('cache-control', 'no-store').send(status);
  });

  // Relay Max, Settings › Health and logs: the last lines of Relay's own log and of the video
  // engine's, masked (log-view.ts; the engine masks its own before it sends them, and they are
  // masked here once more). 404 in Relay Pro, which keeps no copy of its log.
  app.get('/api/system/logs', { preHandler: requireAdmin }, async (req, reply) => {
    const buffer = logBufferOf(services);
    if (!buffer) return reply.code(404).send({ error: 'Not found', code: 'not_found' });
    const asked = Number((req.query as { tail?: unknown }).tail);
    const tail = Number.isInteger(asked) && asked >= 1 ? Math.min(asked, SYSTEM_LOGS_MAX_TAIL) : SYSTEM_LOGS_TAIL;
    const answer = await obsCall(obsOf(services), req, 'GET', `/api/logs?tail=${tail}`);
    // An engine from before it could be asked for its log answers 404: say that, not a number.
    const problem = answer.status === 404 ? `This version of ${VIDEO} has no log to read here.` : obsCallError(answer);
    const body: SystemLogsResponse = {
      relay: buffer.tail(tail),
      video: problem ? null : answer.body.split('\n').filter((line) => line.trim() !== '').slice(-tail).map((line) => maxLogText(maskLogText(line)).slice(0, LOG_LINE_MAX)),
      videoError: problem ? maxLogText(maskLogText(problem)) : null,
    };
    return reply.header('cache-control', 'no-store').send(body);
  });

  // Relay Max, Settings › Video: the engine's own settings, through Relay (system-video.ts).
  registerVideoSettingsRoutes(app, services);
  // Relay Max, Settings › Video › NDI: the engine's NDI, through Relay (system-ndi.ts).
  registerNdiRoutes(app, services);
  // Relay Max, the Recordings page: the engine's recordings, listed, downloaded and deleted through Relay.
  registerRecordingsRoutes(app, services);
  // Relay Max, "Add to OBS": the Studio's overlays as browser sources in the engine's scenes.
  registerVideoOverlayRoutes(app, services);
  // Relay Max, the Studio: scenes, sources, transitions and sound (docs/relay-pro/ONE-SCREEN.md).
  registerDeskRoutes(app, services);
  // Relay Max, the first-start guide: whether to show it, and the first scene it ends with.
  registerFirstStartRoutes(app, services);

  // Relay Max: CTD OBS run by Relay (docs/relay-pro/OBS.md). 404 when this Relay has none.
  app.get('/api/system/obs', { preHandler: requireUser }, async (_req, reply) => {
    const obs = obsOf(services);
    if (!obs) return reply.code(404).send({ error: NO_ENGINE, code: 'not_found' });
    return reply.header('cache-control', 'no-store').send(obs.status());
  });

  // The Settings toggle: saved and applied at once (started, or stopped with SIGTERM). Streams never
  // wait on it. RELAY_PRO_OBS=1 keeps it on whatever is saved (the answer's `forced`).
  app.put('/api/system/obs', { preHandler: requireAdmin }, async (req, reply) => {
    const obs = obsOf(services);
    if (!obs) return reply.code(404).send({ error: NO_ENGINE, code: 'not_found' });
    const parsed = obsBody.safeParse(req.body ?? {});
    if (!parsed.success) return sendError(reply, 400, 'Body must be { "enabled": true | false }', 'invalid');
    const body = parsed.data;
    const prev = obs.status();
    const autoBefore = autoGoLiveNow(services);
    const status = await obs.setEnabled(body.enabled);
    if (prev.setting !== body.enabled) audit(services, req, 'obs.settings', `enabled=${String(body.enabled)}`);
    // The built-in connection follows the switch: off, its token and file are removed and the
    // loopback RTSP listener goes; on, they are there for the child (studio/obs-link.ts).
    await obsLinkOf(services)?.sync();
    followObsFeed(services, req, autoBefore);
    return reply.header('cache-control', 'no-store').send(status);
  });

  // The profile the CTD OBS on this server runs (its landscape and vertical inputs are where CTD
  // OBS sends). Changed only while that profile and the new one are offline: the child is started
  // anew for it. The answer is the status, whose `profileId` says what the child was told.
  app.put('/api/system/obs/profile', { preHandler: requireAdmin }, async (req, reply) => {
    const obs = obsOf(services);
    const link = obsLinkOf(services);
    if (!obs || !link) return reply.code(404).send({ error: NO_ENGINE, code: 'not_found' });
    const parsed = obsProfileBody.safeParse(req.body ?? {});
    if (!parsed.success) return sendError(reply, 400, 'Body must be { "profileId": "<a profile id>" }', 'invalid');
    const autoBefore = autoGoLiveNow(services);
    const before = link.profile();
    try {
      const result = await link.setProfile(parsed.data.profileId);
      if (result.changed) audit(services, req, 'obs.profile', `from=${before} to=${result.profileId}`);
    } catch (err) {
      if (err instanceof ObsProfileError) return sendError(reply, err.statusCode, err.message, err.code);
      throw err;
    }
    followObsFeed(services, req, autoBefore);
    return reply.header('cache-control', 'no-store').send(obs.status());
  });

  // An admin runs, stops or restarts the child by hand. None of them switches CTD OBS on (that is
  // the toggle above): while it is off they answer 409. A stop holds until a start, a restart, the
  // toggle switched on, or Relay's next start; it can take up to 30 s (SIGTERM, then SIGKILL).
  for (const action of ['start', 'stop', 'restart'] as const) {
    app.post(`/api/system/obs/${action}`, { preHandler: requireAdmin }, async (req, reply) => {
      const obs = obsOf(services);
      if (!obs) return reply.code(404).send({ error: NO_ENGINE, code: 'not_found' });
      if (!obs.status().enabled) return sendError(reply, 409, `${VIDEO_CAP} is switched off; switch it on first`, 'obs_disabled');
      const autoBefore = autoGoLiveNow(services);
      const status = await (action === 'start' ? obs.startNow() : action === 'stop' ? obs.stopNow() : obs.restart());
      audit(services, req, `obs.${action}`, `state=${status.state}`);
      await obsLinkOf(services)?.sync();
      followObsFeed(services, req, autoBefore); // a start is when the child is told its profile anew
      return reply.header('cache-control', 'no-store').send(status);
    });
  }

  app.get('/api/system/transcode', { preHandler: requireUser }, async (_req, reply) => {
    return reply.header('cache-control', 'no-store').send(transcodeResponse(services));
  });

  // The switch applies to pushes that start afterwards: a running stream is never interrupted.
  app.put('/api/system/transcode', { preHandler: requireAdmin }, async (req, reply) => {
    const body = settingsBody.parse(req.body ?? {});
    const before = readTranscodeSettings(services.repos.settings);
    const next = { ...before, ...(body.enabled !== undefined ? { enabled: body.enabled } : {}), ...(body.maxWorkers !== undefined ? { maxWorkers: body.maxWorkers } : {}) };
    const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => next[k] !== before[k]);
    if (changed.length > 0) {
      services.repos.settings.set(TRANSCODE_SETTINGS_KEY, next);
      audit(services, req, 'transcode.settings', changed.map((k) => `${k}=${String(next[k])}`).join(', '));
    }
    return reply.header('cache-control', 'no-store').send(transcodeResponse(services));
  });
};

export default systemRoutes;
