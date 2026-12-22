// Relay Max, Settings › Video: the video engine's own settings (picture size, frame rate, encoder,
// sound, the recording's format and quality, the vertical canvas), read and changed by an admin
// through Relay.
//
//   GET /api/system/video   [admin]  the settings as the engine has them (shared/video-settings.ts)
//   PUT /api/system/video   [admin]  any part of them
//
// The engine holds them (its own GET/PUT /api/video, loopback only, signed with the identity of
// whoever asked: studio/obs-call.ts); Relay keeps nothing. 404 on a Relay without the engine.
//
// Relay never stops a show or a recording to apply a change, and neither does the engine: a change
// that needs one stopped is refused with 409, the reason in the engine's own words, and nothing changes.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  readSendingVertical,
  readVideoGroups,
  readVideoSettings,
  VERTICAL_OFF_CONFIRM_CODE,
  VERTICAL_OFF_QUESTION,
  VERTICAL_OFF_UNKNOWN_QUESTION,
  VIDEO_BITRATE_MAX,
  VIDEO_BITRATE_MIN,
  VIDEO_SIZE_MAX,
  VIDEO_SETTINGS_TOO_OLD,
  VIDEO_SIZE_MIN,
  type VideoSettingsSaved,
} from '../../../../shared/video-settings.js';
import { RECORD_ACTIONS, RECORD_TROUBLE_TEXT, type RecordResponse } from '../../../../shared/server-obs.js';
import { VIDEO, VIDEO_CAP } from '../../../../shared/words.js';
import type { AppServices } from '../../services.js';
import { parseObsRecord } from '../../studio/obs-health.js';
import { obsOf } from '../../studio/obs.js';
import { recordWatchOf } from '../../studio/obs-record-watch.js';
import { obsCall, obsCallError, type ObsCallResult } from '../../studio/obs-call.js';
import { audit, requireAdmin, requireUser, sendError } from '../guards.js';

/** What the routes answer on a server that has no engine (Relay Pro). */
const NO_ENGINE = 'This server has no video engine';
/** An engine from before it could be asked for its settings (shared: the page knows the sentence). */
export { VIDEO_SETTINGS_TOO_OLD };

const UNREADABLE = `${VIDEO_CAP} answered with something Relay can't read.`;

const size = z.number().int().min(VIDEO_SIZE_MIN).max(VIDEO_SIZE_MAX);
// The shape only: the engine checks every value against what it can do, and its words come back.
const changeBody = z.strictObject({
  video: z
    .strictObject({ baseWidth: size, baseHeight: size, outputWidth: size, outputHeight: size, fpsNum: z.number().int().min(1).max(240000), fpsDen: z.number().int().min(1).max(1001) })
    .partial()
    .optional(),
  encoder: z.strictObject({ bitrateKbps: z.number().int().min(VIDEO_BITRATE_MIN).max(VIDEO_BITRATE_MAX), preset: z.string().min(1).max(32) }).partial().optional(),
  audio: z.strictObject({ sampleRate: z.number().int(), channels: z.number().int() }).partial().optional(),
  recording: z.strictObject({ format: z.string().min(1).max(32), quality: z.string().min(1).max(32) }).partial().optional(),
  vertical: z.strictObject({ enabled: z.boolean(), width: size, height: size }).partial().optional(),
  confirm: z.boolean().optional(),
});

const json = (text: string): Record<string, unknown> | null => {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

/** Why the engine gave no usable answer, in words. */
function problemOf(answer: ObsCallResult): string {
  if (answer.status === 404) return VIDEO_SETTINGS_TOO_OLD;
  return obsCallError(answer) ?? UNREADABLE;
}

const recordBody = z.strictObject({ action: z.enum(RECORD_ACTIONS) });
/** An engine from before it could be asked to record. */
export const RECORD_TOO_OLD = `This version of ${VIDEO} can't record from here.`;

export function registerVideoSettingsRoutes(app: FastifyInstance, services: AppServices): void {
  // Relay Max, Record on the dashboard: start, stop, pause or resume the engine's recording, for
  // admins and operators (everyone who can run a show). One call to the engine's POST /api/record;
  // the file goes where the engine keeps its recordings, Relay names no path. Audited.
  app.post('/api/system/record', { preHandler: requireUser }, async (req, reply) => {
    const obs = obsOf(services);
    if (!obs) return reply.code(404).send({ error: NO_ENGINE, code: 'not_found' });
    const parsed = recordBody.safeParse(req.body ?? {});
    if (!parsed.success) return sendError(reply, 400, 'Body must be { "action": "start" | "stop" | "pause" | "resume" }', 'invalid');
    const answer = await obsCall(obs, req, 'POST', '/api/record', { body: JSON.stringify({ action: parsed.data.action }) });
    const body = json(answer.body);
    void reply.header('cache-control', 'no-store');
    if (answer.status === 200 && body) {
      audit(services, req, 'obs.record', parsed.data.action);
      obs.lookSoon(); // the status every page reads has the recording's state within the second
      const saved: RecordResponse = { record: parseObsRecord(body.record) ?? null };
      // The engine takes a stop and answers at once, with the recording as it is then: often
      // still running for a moment, and for good when it is stuck. So a stop is a success only
      // once the engine says it no longer records. Until then: 202, still trying to stop; and
      // once it has run on for RECORD_STOP_MS after a stop, 409: it did not stop.
      if (parsed.data.action === 'stop') {
        const trouble = recordWatchOf(services)?.stopTaken(obs.status(), saved.record) ?? null;
        if (trouble?.kind === 'not-stopped') return sendError(reply, 409, RECORD_TROUBLE_TEXT['not-stopped'].message, 'obs_record_not_stopped');
        if (saved.record?.active) return reply.code(202).send({ ...saved, stopping: true } satisfies RecordResponse);
      }
      return reply.send(saved);
    }
    const error = answer.status === 404 ? RECORD_TOO_OLD : (obsCallError(answer) ?? UNREADABLE);
    // The engine said no (already recording, not recording, nothing to pause): its words, as they are.
    if (answer.status === 409) return sendError(reply, 409, error, 'obs_record_refused');
    return sendError(reply, 503, error, answer.status === 404 ? 'obs_no_record' : 'obs_unavailable');
  });

  app.get('/api/system/video', { preHandler: requireAdmin }, async (req, reply) => {
    const obs = obsOf(services);
    if (!obs) return reply.code(404).send({ error: NO_ENGINE, code: 'not_found' });
    const answer = await obsCall(obs, req, 'GET', '/api/video');
    const settings = answer.status === 200 ? readVideoSettings(json(answer.body)) : null;
    void reply.header('cache-control', 'no-store');
    if (!settings) return sendError(reply, 503, answer.status === 200 ? UNREADABLE : problemOf(answer), answer.status === 404 ? 'obs_no_settings' : 'obs_unavailable');
    return reply.send(settings);
  });

  app.put('/api/system/video', { preHandler: requireAdmin }, async (req, reply) => {
    const obs = obsOf(services);
    if (!obs) return reply.code(404).send({ error: NO_ENGINE, code: 'not_found' });
    const parsed = changeBody.safeParse(req.body ?? {});
    if (!parsed.success) return sendError(reply, 400, `That is not a ${VIDEO} setting Relay knows: ${parsed.error.issues[0]?.path.join('.') || 'the body'}`, 'invalid');
    const { confirm, ...parts } = parsed.data;
    const change = Object.fromEntries(Object.entries(parts).filter(([, part]) => part !== undefined && Object.keys(part).length > 0));
    if (Object.keys(change).length === 0) return sendError(reply, 400, 'Nothing to change', 'invalid');
    // The vertical canvas off while the vertical is being sent ends the vertical picture of the show,
    // and the engine needs no stop for it. So it is asked here, at the write, from what the engine
    // says is being sent right now: the page's own view of that can be seconds old. Where the engine
    // doesn't say (the read failed, or its answer has no such field), it is asked all the same:
    // nothing is switched off on a guess.
    if (parts.vertical?.enabled === false && confirm !== true) {
      const now = await obsCall(obs, req, 'GET', '/api/video');
      const sent = now.status === 200 ? readSendingVertical(json(now.body)) : null;
      if (sent !== false) {
        const error = sent === true ? VERTICAL_OFF_QUESTION : VERTICAL_OFF_UNKNOWN_QUESTION;
        return reply.code(409).header('cache-control', 'no-store').send({ error, code: VERTICAL_OFF_CONFIRM_CODE, group: 'verticalEnabled', groups: ['verticalEnabled'] });
      }
    }
    const answer = await obsCall(obs, req, 'PUT', '/api/video', { body: JSON.stringify(change) });
    const body = json(answer.body);
    void reply.header('cache-control', 'no-store');
    if (answer.status === 200 && body) {
      const saved: VideoSettingsSaved = { groups: readVideoGroups(body.groups), restartNeeded: body.restartNeeded === true, settings: readVideoSettings(body.video) };
      // Sizes, rates and switches: nothing here is a secret or an address.
      if (saved.groups.length > 0) audit(services, req, 'obs.video', `${saved.groups.join(', ')}: ${JSON.stringify(change).slice(0, 300)}`);
      // The vertical canvas may have been switched: Relay's own vertical picture follows the engine's
      // next health report, so that is read at once and not at the next 5 s look.
      obs.lookSoon();
      return reply.send(saved);
    }
    const error = problemOf(answer);
    // The engine's reason, as it is: which change needs the show stopped (409), or which value it won't take (400).
    if (answer.status === 409 || answer.status === 400) {
      const group = typeof body?.group === 'string' ? body.group.slice(0, 32) : undefined;
      return reply.code(answer.status).send({ error, code: answer.status === 409 ? 'obs_video_refused' : 'invalid', ...(group ? { group } : {}), groups: readVideoGroups(body?.groups) });
    }
    if (answer.status === 403) return sendError(reply, 403, error, 'forbidden');
    return sendError(reply, 503, error, answer.status === 404 ? 'obs_no_settings' : 'obs_unavailable');
  });
}
