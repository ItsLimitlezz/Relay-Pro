// Relay Max, the Recordings page: what the video engine has recorded, listed, downloaded and
// deleted through Relay (docs/relay-pro/OBS.md → Recordings).
//
//   GET    /api/system/recordings          [signed in]  the list, newest first, and the disk's free space
//   GET    /api/system/recordings/<name>   [signed in]  the file (Range: one byte range, so a download resumes)
//   DELETE /api/system/recordings/<name>   [admin]      delete it (audited)
//
// The engine keeps the files and answers for them (its own /api/recordings calls, loopback only,
// signed with the identity of whoever asked). Relay keeps no copy and no index, and never names a
// folder: a recording is its file name, and anything that is not a plain name is not one (404
// here, before the engine is asked; the engine checks again against what its folder lists).
//
// A download is not read into memory: the engine's answer is piped to the browser a chunk at a
// time, at the browser's pace, and a browser that goes away ends the engine's read at once.
// 404 on a Relay without the engine (Relay Pro).

import { pipeline } from 'node:stream';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { isRecordingName, readRecordings } from '../../../../shared/recordings.js';
import { VIDEO, VIDEO_CAP } from '../../../../shared/words.js';
import type { AppServices } from '../../services.js';
import { obsCall, obsCallError, obsStream } from '../../studio/obs-call.js';
import { obsOf } from '../../studio/obs.js';
import { audit, requireAdmin, requireUser, sendError } from '../guards.js';

const NO_ENGINE = 'This server has no video engine';
/** An engine from before it could list its recordings. */
export const RECORDINGS_TOO_OLD = `This version of ${VIDEO} has no recordings to list here.`;
const NO_SUCH = 'No such recording.';
/** One byte range, as a browser resuming a download sends it. Anything else is left out: the whole file is sent. */
const RANGE_RE = /^bytes=\d{0,16}-\d{0,16}$/;
/** The most Relay reads of an answer that is not the file (a refusal's words). */
const ERROR_MAX_BYTES = 16 * 1024;

const parse = (text: string): Record<string, unknown> | null => {
  try {
    const v: unknown = JSON.parse(text);
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

/**
 * The header that names the saved file. The name is written twice, as browsers want it: a plain
 * ASCII one (anything else becomes "_"), and the real one in RFC 5987 form, where ' ( ) * must be
 * percent-encoded too (encodeURIComponent leaves them, and a browser then drops the whole name).
 */
export function attachmentHeader(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\%]/g, '_');
  const utf8 = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}

/** The engine's own path for a recording: its name as one path segment, exactly as it is signed. */
export const enginePath = (name: string): string => `/api/recordings/${encodeURIComponent(name)}`;

const PREFIX = '/api/system/recordings/';

/**
 * The name from the address, or null when it is not a recording's name. Read from the address
 * itself, as one path segment: a name may be longer than the router lets a named part be, and
 * nothing but this function decides what a name is.
 */
function nameOf(req: FastifyRequest): string | null {
  const url = (req.raw.url ?? '').split('?')[0] ?? '';
  if (!url.startsWith(PREFIX)) return null;
  const segment = url.slice(PREFIX.length);
  if (segment.includes('/')) return null;
  let name: string;
  try {
    name = decodeURIComponent(segment);
  } catch {
    return null;
  }
  return isRecordingName(name) ? name : null;
}

/** What is said when the engine's answer is not the file or a list. */
function refusal(reply: FastifyReply, status: number | null, error: string | null): FastifyReply {
  void reply.header('cache-control', 'no-store');
  if (status === 404) return sendError(reply, 404, NO_SUCH, 'not_found');
  if (status === 409) return sendError(reply, 409, error ?? 'This recording is still being recorded. Stop it first.', 'obs_recording_busy');
  if (status === 403) return sendError(reply, 403, error ?? 'Only an admin can delete recordings.', 'forbidden');
  if (status === 416) return reply.code(416).send({ error: 'That part of the file does not exist.', code: 'range' });
  return sendError(reply, 503, error ?? `${VIDEO_CAP} answered with something Relay can't read.`, 'obs_unavailable');
}

export function registerRecordingsRoutes(app: FastifyInstance, services: AppServices): void {
  app.get('/api/system/recordings', { preHandler: requireUser }, async (req, reply) => {
    const obs = obsOf(services);
    if (!obs) return reply.code(404).send({ error: NO_ENGINE, code: 'not_found' });
    const answer = await obsCall(obs, req, 'GET', '/api/recordings');
    const list = answer.status === 200 ? readRecordings(parse(answer.body)) : null;
    void reply.header('cache-control', 'no-store');
    if (list) return reply.send(list);
    if (answer.status === 404) return sendError(reply, 503, RECORDINGS_TOO_OLD, 'obs_no_recordings');
    return sendError(reply, 503, answer.status === 200 ? `${VIDEO_CAP} answered with something Relay can't read.` : (obsCallError(answer) ?? `${VIDEO_CAP} can't be reached right now.`), 'obs_unavailable');
  });

  app.get('/api/system/recordings/*', { preHandler: requireUser }, async (req, reply) => {
    const obs = obsOf(services);
    if (!obs) return reply.code(404).send({ error: NO_ENGINE, code: 'not_found' });
    const name = nameOf(req);
    if (!name) return refusal(reply, 404, null);
    const asked: Record<string, string> = typeof req.headers.range === 'string' && RANGE_RE.test(req.headers.range.trim()) ? { range: req.headers.range.trim() } : {};
    const answer = await obsStream(obs, req, enginePath(name), asked);
    const body = answer.body;
    if (!body) return refusal(reply, null, answer.problem);
    if (answer.status !== 200 && answer.status !== 206) {
      // Not the file: a few words at most. Read them (bounded) and say them.
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of body as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (size > ERROR_MAX_BYTES) break;
        chunks.push(chunk);
      }
      body.destroy();
      const error = parse(Buffer.concat(chunks).toString('utf8'))?.error;
      return refusal(reply, answer.status, typeof error === 'string' && error.trim() ? error.trim().slice(0, 300) : null);
    }
    // The file. Its headers are written here, from what is known to be safe to pass on: the size and
    // range as the engine says them, a type that is a video's or plain bytes, and the name Relay itself checked.
    const type = String(answer.headers['content-type'] ?? '');
    const headers: Record<string, string> = {
      'content-type': /^video\/[a-z0-9.+-]+$/i.test(type) ? type : 'application/octet-stream',
      'content-disposition': attachmentHeader(name),
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    };
    for (const h of ['content-length', 'content-range'] as const) {
      const v = answer.headers[h];
      if (typeof v === 'string' && /^[\w \-/*]{1,80}$/.test(v)) headers[h] = v;
    }
    reply.hijack();
    reply.raw.writeHead(answer.status, headers);
    if (req.method === 'HEAD') {
      body.destroy();
      reply.raw.end();
      return reply;
    }
    // A chunk at a time, at the browser's pace. Either side going away ends the other.
    pipeline(body, reply.raw, () => {
      body.destroy();
    });
    return reply;
  });

  app.delete('/api/system/recordings/*', { preHandler: requireAdmin }, async (req, reply) => {
    const obs = obsOf(services);
    if (!obs) return reply.code(404).send({ error: NO_ENGINE, code: 'not_found' });
    const name = nameOf(req);
    if (!name) return refusal(reply, 404, null);
    const answer = await obsCall(obs, req, 'DELETE', enginePath(name));
    if (answer.status !== 200) return refusal(reply, answer.status, obsCallError(answer));
    audit(services, req, 'obs.recording.delete', name.slice(0, 200));
    return reply.header('cache-control', 'no-store').send({ deleted: true });
  });
}
