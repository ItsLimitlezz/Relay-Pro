// What this machine can do (docs/TRANSCODING.md §4): the cached transcoding capability probe, for
// every signed-in user (Settings → About / Transcoding), the admin's "check again", and the
// server-wide transcoding switch (settings key 'transcode'). The probe itself starts in main.ts.
// Also the Studio's state (CTD Overlay, run by Relay: studio/), and CTD OBS's (studio/obs.ts):
// its state and health for everyone signed in; its Settings toggle, start, stop and restart for admins.

import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { TranscodeSettingsResponse } from '../../../../shared/api.js';
import { MAX_WORKERS_LIMIT } from '../../../../shared/transcode.js';
import { transcodeCapabilitiesFor } from '../../media/transcode-capabilities.js';
import { readTranscodeSettings, TRANSCODE_SETTINGS_KEY } from '../../media/transcode-settings.js';
import type { AppServices } from '../../services.js';
import { studioOf } from '../../studio/index.js';
import { obsOf } from '../../studio/obs.js';
import { audit, requireAdmin, requireUser, sendError, type RouteOptions } from '../guards.js';
import { installErrorHandler } from '../validation.js';

const obsBody = z.strictObject({ enabled: z.boolean() });

/** Turn auto go-live off for the profile CTD OBS feeds (audited); an unknown profile is left alone. */
function autoGoLiveOffFor(services: AppServices, req: FastifyRequest, profileId: string): void {
  let orch;
  try {
    orch = services.orchestrators.get(profileId);
  } catch {
    return;
  }
  if (!orch.state().autoGoLive) return;
  orch.setAutoGoLive(false);
  audit(services, req, 'session.auto', `off: CTD OBS on this server feeds profile ${profileId}`);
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
    const status = studio?.status() ?? { state: 'disabled', pid: null, port: null, restarts: 0, lastExit: null, problem: null, since: null };
    return reply.header('cache-control', 'no-store').send(status);
  });

  // Relay Pro Max: CTD OBS run by Relay (docs/relay-pro/OBS.md). 404 when this Relay has none.
  app.get('/api/system/obs', { preHandler: requireUser }, async (_req, reply) => {
    const obs = obsOf(services);
    if (!obs) return reply.code(404).send({ error: 'CTD OBS is not part of this server', code: 'not_found' });
    return reply.header('cache-control', 'no-store').send(obs.status());
  });

  // The Settings toggle: saved and applied at once (started, or stopped with SIGTERM). Streams never
  // wait on it. RELAY_PRO_OBS=1 keeps it on whatever is saved (the answer's `forced`).
  app.put('/api/system/obs', { preHandler: requireAdmin }, async (req, reply) => {
    const obs = obsOf(services);
    if (!obs) return reply.code(404).send({ error: 'CTD OBS is not part of this server', code: 'not_found' });
    const parsed = obsBody.safeParse(req.body ?? {});
    if (!parsed.success) return sendError(reply, 400, 'Body must be { "enabled": true | false }', 'invalid');
    const body = parsed.data;
    const prev = obs.status();
    const status = await obs.setEnabled(body.enabled);
    // Relay Pro Max default: once CTD OBS on this server feeds a profile, that profile's auto go-live
    // is off. CTD OBS sends all the time, so auto go-live would go live the moment it starts; the
    // operator presses Go live (and may turn auto go-live back on deliberately).
    if (!prev.enabled && status.enabled) autoGoLiveOffFor(services, req, status.profileId);
    if (prev.setting !== body.enabled) audit(services, req, 'obs.settings', `enabled=${String(body.enabled)}`);
    return reply.header('cache-control', 'no-store').send(status);
  });

  // An admin runs, stops or restarts the child by hand. None of them switches CTD OBS on (that is
  // the toggle above): while it is off they answer 409. A stop holds until a start, a restart, the
  // toggle switched on, or Relay's next start; it can take up to 30 s (SIGTERM, then SIGKILL).
  for (const action of ['start', 'stop', 'restart'] as const) {
    app.post(`/api/system/obs/${action}`, { preHandler: requireAdmin }, async (req, reply) => {
      const obs = obsOf(services);
      if (!obs) return reply.code(404).send({ error: 'CTD OBS is not part of this server', code: 'not_found' });
      if (!obs.status().enabled) return sendError(reply, 409, 'CTD OBS is switched off; switch it on first', 'obs_disabled');
      const status = await (action === 'start' ? obs.startNow() : action === 'stop' ? obs.stopNow() : obs.restart());
      audit(services, req, `obs.${action}`, `state=${status.state}`);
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
