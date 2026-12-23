// Relay Max: what the first-start guide asks of the overlay half, over loopback and in the name of
// the person who is signed in: the templates there are, and one overlay made from the one they
// chose. The overlay half checks what that person may do, as it does for its own pages.
//
// The answers are read for an id, a name and a picture's path; an address or a key is never kept.

import http from 'node:http';
import type { FastifyRequest } from 'fastify';
import type { FirstStartTemplate } from '../../../shared/first-start.js';
import { maxTemplateText } from '../max-words.js';
import { STUDIO_PREFIX } from './config.js';
import { IDENTITY_HEADER } from './identity.js';
import type { Studio } from './index.js';
import { startSettings } from './overlay-start.js';
import { OVERLAY_ID_RE, StudioUnavailable } from './video-overlays.js';

const LOOPBACK = '127.0.0.1';
const TIMEOUT_MS = 5000;
const MAX_BYTES = 2 * 1024 * 1024;
/** A template's id as the overlay half has them ("com.ctd.takeover"). */
export const TEMPLATE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

type Person = Pick<FastifyRequest, 'user' | 'authSession' | 'ip' | 'protocol' | 'host'>;

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** One request of the overlay half's API, straight to its port. Never the error's own text: nothing of the request is repeated. */
function ask(studio: Studio, req: Person, method: 'GET' | 'POST', path: string, body?: unknown, csrf?: string): Promise<{ status: number; json: Record<string, unknown> }> {
  if (!studio.config.enabled) return Promise.reject(new StudioUnavailable('Overlays are switched off on this server.'));
  if (studio.status().state !== 'running') return Promise.reject(new StudioUnavailable("Overlays aren't running right now. Try again in a moment."));
  const identity = studio.identity.headersFor({ user: req.user, authSession: req.authSession, method }, path);
  if (!identity[IDENTITY_HEADER]) return Promise.reject(new StudioUnavailable('Relay could not sign the request.'));
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const down = (): void => reject(new StudioUnavailable("Overlays can't be reached right now. Try again in a moment."));
    const request = http.request(
      {
        host: LOOPBACK,
        port: studio.config.port,
        method,
        path,
        agent: false,
        timeout: TIMEOUT_MS,
        headers: {
          accept: 'application/json',
          ...identity,
          'x-forwarded-for': req.ip,
          'x-forwarded-proto': req.protocol,
          'x-forwarded-host': req.host,
          'x-forwarded-prefix': STUDIO_PREFIX,
          ...(csrf === undefined ? {} : { 'x-skp-csrf': csrf }),
          ...(payload === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > MAX_BYTES) request.destroy(new Error('too long'));
          else chunks.push(c);
        });
        res.on('error', down);
        res.on('end', () => {
          let json: unknown = null;
          try {
            json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch {
            // not JSON: the status says what it is
          }
          resolve({ status: res.statusCode ?? 0, json: isObject(json) ? json : {} });
        });
      },
    );
    request.on('timeout', () => request.destroy(new Error('timeout')));
    request.on('error', down);
    request.end(payload);
  });
}

interface Template extends FirstStartTemplate {
  version: string;
}

/** The path of a template's first picture on Relay's own origin, or null. Only a path of the templates' own previews is taken. */
function previewOf(item: Record<string, unknown>): string | null {
  const first = Array.isArray(item.previews) ? item.previews[0] : null;
  return typeof first === 'string' && /^\/api\/v1\/templates\/[A-Za-z0-9._~%/-]+$/.test(first) && !first.includes('..') ? `${STUDIO_PREFIX}${first}` : null;
}

async function read(studio: Studio, req: Person): Promise<Template[]> {
  const answer = await ask(studio, req, 'GET', '/api/v1/templates?limit=200');
  if (answer.status !== 200 || !Array.isArray(answer.json.items)) {
    throw new StudioUnavailable(answer.status === 403 ? 'You may not read templates.' : "The templates can't be read right now. Try again in a moment.");
  }
  const out: Template[] = [];
  for (const item of answer.json.items) {
    if (!isObject(item) || typeof item.id !== 'string' || !TEMPLATE_ID_RE.test(item.id) || typeof item.latest !== 'string') continue;
    // Left out of the "New overlay" list, or made to test the overlays with: nothing to start a show from.
    if (item.hidden === true || item.id.endsWith('.diagnostic')) continue;
    out.push({
      id: item.id,
      version: item.latest,
      name: typeof item.name === 'string' && item.name ? item.name : 'Template',
      description: typeof item.description === 'string' ? maxTemplateText(item.description) : '',
      preview: previewOf(item),
    });
  }
  return out;
}

/** The templates to choose from, with a picture where there is one. */
export async function listFirstTemplates(studio: Studio, req: Person): Promise<FirstStartTemplate[]> {
  return (await read(studio, req)).map(({ id, name, description, preview }) => ({ id, name, description, preview }));
}

/** The template chosen is not there (any more). */
export class TemplateNotFound extends Error {
  constructor() {
    super('There is no such template. It may have been removed.');
    this.name = 'TemplateNotFound';
  }
}

/**
 * Makes an overlay from the template, named after it ("takeover", or "takeover-2" when that is
 * taken), with something to see on it (overlay-start.ts). Resolves with its id.
 */
export async function makeFirstOverlay(studio: Studio, req: Person, templateId: string, timeZone?: string): Promise<string> {
  const template = (await read(studio, req)).find((t) => t.id === templateId);
  if (!template) throw new TemplateNotFound();
  const short = (template.id.split('.').at(-1) ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'overlay';
  // The overlay half takes a change only with the token it gives this person's session, as from its own pages.
  const { csrf } = (await ask(studio, req, 'GET', '/api/v1/auth/session')).json;
  if (typeof csrf !== 'string') throw new StudioUnavailable("Overlays can't be changed right now. Try again in a moment.");
  const settings = startSettings(template.id, timeZone);
  for (let n = 1; n <= 20; n++) {
    const made = await ask(studio, req, 'POST', '/api/v1/overlays', { slug: n === 1 ? short : `${short}-${n}`, template: { id: template.id, version: template.version }, settings }, csrf);
    if (made.status === 201 && typeof made.json.id === 'string' && OVERLAY_ID_RE.test(made.json.id)) return made.json.id;
    if (typeof made.json.type === 'string' && made.json.type.endsWith('/slug-taken')) continue;
    throw new StudioUnavailable(made.status === 403 ? 'You may not make overlays.' : 'The overlay could not be made from this template. Choose another one, or go on without.');
  }
  throw new StudioUnavailable('The overlay could not be made: its name is taken.');
}
