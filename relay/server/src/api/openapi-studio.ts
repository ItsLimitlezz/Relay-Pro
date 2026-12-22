// One document for one API: Relay's own routes and the Studio's. The Studio (CTD Overlay, run by
// Relay) describes its API itself (GET /api/v1/openapi.json on its own port); mergeStudioApi adds
// that description to Relay's document under /studio, with Relay's token and Relay's three studio
// scopes in place of the Studio's own sign-in and scopes. fetchStudioApi reads it from the Studio.
// What the Studio sends is not trusted: it is copied key by key, never merged into an object as is.

import http from 'node:http';
import type { ApiScope } from '../../../shared/types.js';

/** Where the Studio's API is, under Relay's /api/v1 (the document's server url). */
export const STUDIO_API_PREFIX = '/studio';

/** First segments (after /api/v1/) that are not offered through Relay: the Studio's own accounts, sign-in and tokens, and its document. */
export const STUDIO_HIDDEN: ReadonlySet<string> = new Set(['setup', 'auth', 'users', 'tokens', 'relay', 'openapi.json']);

type Json = Record<string, unknown>;
type StudioScope = Extract<ApiScope, `studio:${string}`>;

const STUDIO_ROOT = '/api/v1';
const STUDIO_TAG = 'studio';
const TAG_DESCRIPTION = 'Overlays, templates, shows, state and events: the Studio.';
const METHODS = ['get', 'put', 'post', 'patch', 'delete', 'head'] as const;
const SCHEMA_REF = '#/components/schemas/';
const SCOPE_KEY = 'x-skp-scope';
/** Deeper than any real description; a document nested further (or one that loops) is not taken at all. */
const MAX_DEPTH = 64;
const MAX_BODY_BYTES = 2 * 1024 * 1024;

const READ_SCOPES: ReadonlySet<string> = new Set(['overlays:read', 'templates:read', 'timeline:read', 'events:read']);
const WRITE_SCOPES: ReadonlySet<string> = new Set(['overlays:write', 'overlays:control', 'timeline:write', 'events:publish', 'state:write']);
/** What no Relay token may do in the Studio: its accounts, its own settings and its audit log. */
const NEVER_SCOPES: ReadonlySet<string> = new Set(['users:admin', 'system:admin', 'audit:read']);

class TooDeep extends Error {}

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
/** A property the object has itself (never one from its prototype). */
const own = (obj: Json, key: string): unknown => (Object.hasOwn(obj, key) ? obj[key] : undefined);
/** An object's own entries, without the key that would set a prototype. */
const entries = (obj: Json): [string, unknown][] => Object.entries(obj).filter(([key]) => key !== '__proto__');
const capital = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

/**
 * A copy of a JSON value made of new plain objects and arrays, with every reference to a schema
 * renamed. Object.fromEntries defines each key as a plain property, so no key can reach a
 * prototype; anything that is not JSON (a function, a symbol) is left out.
 */
function copy(value: unknown, refName: (name: string) => string, depth = 0): unknown {
  if (depth > MAX_DEPTH) throw new TooDeep();
  if (Array.isArray(value)) return value.map((item) => copy(item, refName, depth + 1));
  if (isObject(value)) {
    return Object.fromEntries(
      entries(value).map(([key, item]) => [
        key,
        key === '$ref' && typeof item === 'string' && item.startsWith(SCHEMA_REF) ? SCHEMA_REF + refName(item.slice(SCHEMA_REF.length)) : copy(item, refName, depth + 1),
      ]),
    );
  }
  return value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : undefined;
}

/** Relay's scope for a Studio operation, or null when no token may do it. */
function studioScope(method: string, scope: unknown): StudioScope | null {
  if (scope === undefined) return method === 'get' || method === 'head' ? 'studio:read' : 'studio:write';
  if (typeof scope !== 'string') return 'studio:admin';
  if (NEVER_SCOPES.has(scope)) return null;
  if (READ_SCOPES.has(scope)) return 'studio:read';
  if (WRITE_SCOPES.has(scope)) return 'studio:write';
  return 'studio:admin';
}

/** 'studio' + Method + the path's words: get /studio/overlays/{id} → studioGetOverlaysId; a taken one gets 2, 3… */
function operationId(method: string, path: string, used: Set<string>): string {
  const words = path.slice(STUDIO_API_PREFIX.length).split(/[^A-Za-z0-9]+/).filter(Boolean);
  const base = `studio${capital(method)}${words.map(capital).join('')}`;
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}${n}`;
  used.add(id);
  return id;
}

/** The description with what the operation needs as its last sentence. */
function withNeeds(description: unknown, scope: StudioScope): string {
  const needs = `Needs \`${scope}\`.`;
  const text = typeof description === 'string' ? description.trim() : '';
  if (!text) return needs;
  return `${text}${/[.!?]$/.test(text) ? '' : '.'} ${needs}`;
}

/** Every operationId of a document's paths. */
function operationIds(paths: Json): Set<string> {
  const ids = new Set<string>();
  for (const item of Object.values(paths)) {
    if (!isObject(item)) continue;
    for (const op of Object.values(item)) {
      if (isObject(op) && typeof op.operationId === 'string') ids.add(op.operationId);
    }
  }
  return ids;
}

function merge(relay: Json, studio: Json, studioPaths: Json): Json {
  const relayPaths = isObject(relay.paths) ? relay.paths : {};
  const relayComponents = isObject(relay.components) ? relay.components : {};
  const relaySchemas = isObject(relayComponents.schemas) ? relayComponents.schemas : {};

  // The Studio's schemas: Studio + name, or with a number when Relay has one of that name.
  const studioComponents = own(studio, 'components');
  const studioSchemasIn = isObject(studioComponents) ? own(studioComponents, 'schemas') : undefined;
  const studioSchemas = isObject(studioSchemasIn) ? entries(studioSchemasIn) : [];
  const takenSchemas = new Set(Object.keys(relaySchemas));
  const schemaNames = new Map<string, string>();
  for (const [name] of studioSchemas) {
    const base = `Studio${name}`;
    let renamed = base;
    for (let n = 2; takenSchemas.has(renamed); n++) renamed = `${base}${n}`;
    takenSchemas.add(renamed);
    schemaNames.set(name, renamed);
  }
  // '#/components/schemas/Problem/properties/x': the schema is the part before the first slash.
  const refName = (name: string): string => {
    const slash = name.indexOf('/');
    const schema = slash < 0 ? name : name.slice(0, slash);
    return (schemaNames.get(schema) ?? `Studio${schema}`) + (slash < 0 ? '' : name.slice(slash));
  };

  const usedIds = operationIds(relayPaths);
  const paths = new Map<string, unknown>(Object.entries(relayPaths));
  for (const [studioPath, item] of entries(studioPaths)) {
    if (!studioPath.startsWith(`${STUDIO_ROOT}/`) || !isObject(item)) continue;
    const rest = studioPath.slice(STUDIO_ROOT.length);
    if (STUDIO_HIDDEN.has(rest.split('/')[1] ?? '')) continue;
    const path = STUDIO_API_PREFIX + rest;
    // A route Relay describes itself stays Relay's.
    const relayItem = paths.get(path);
    const mine = isObject(relayItem) ? relayItem : {};
    const operations: [string, Json][] = [];
    for (const method of METHODS) {
      const op = own(item, method);
      if (!isObject(op) || Object.hasOwn(mine, method)) continue;
      const scope = studioScope(method, own(op, SCOPE_KEY));
      if (!scope) continue;
      const copied = Object.fromEntries(entries(copy(op, refName) as Json).filter(([key]) => key !== SCOPE_KEY));
      operations.push([
        method,
        { ...copied, operationId: operationId(method, path, usedIds), tags: [STUDIO_TAG], description: withNeeds(copied.description, scope), security: [{ bearer: [] }] },
      ]);
    }
    if (operations.length) paths.set(path, { ...mine, ...Object.fromEntries(operations) });
  }

  const relayTags: unknown[] = Array.isArray(relay.tags) ? relay.tags : [];
  const tagged = relayTags.some((tag) => isObject(tag) && tag.name === STUDIO_TAG);
  const schemas = Object.fromEntries([...Object.entries(relaySchemas), ...studioSchemas.map(([name, schema]) => [schemaNames.get(name) ?? `Studio${name}`, copy(schema, refName)] as [string, unknown])]);
  return {
    ...relay,
    tags: tagged ? [...relayTags] : [...relayTags, { name: STUDIO_TAG, description: TAG_DESCRIPTION }],
    paths: Object.fromEntries(paths),
    ...(studioSchemas.length || isObject(relay.components) ? { components: { ...relayComponents, schemas } } : {}),
  };
}

/**
 * Relay's OpenAPI document with the Studio's added: its paths under /studio (tag `studio`, Relay's
 * bearer token, one of studio:read / studio:write / studio:admin named in each description) and
 * its schemas as Studio<Name>. Without its accounts, sign-in and tokens, and without what only its
 * own administrators may do. Pure: neither argument is changed; the parts of Relay's document that
 * stay as they are are shared with the result. `studio` is untrusted: when it isn't a document
 * (no object `paths`, or nested beyond reason), `relay` itself is returned.
 */
export function mergeStudioApi(relay: Record<string, unknown>, studio: unknown): Record<string, unknown> {
  if (!isObject(studio)) return relay;
  const studioPaths = own(studio, 'paths');
  if (!isObject(studioPaths)) return relay;
  try {
    return merge(relay, studio, studioPaths);
  } catch (err) {
    if (err instanceof TooDeep) return relay;
    throw err;
  }
}

/**
 * The Studio's OpenAPI document, read from its own port on this machine: the parsed JSON, or null
 * on any failure (refused, no answer within `timeoutMs` in all, a status other than 200, a body
 * over 2 MB or cut short, bad JSON). A redirect is not followed. Never rejects.
 */
export async function fetchStudioApi(port: number, timeoutMs = 2000): Promise<unknown> {
  return new Promise<unknown>((resolve) => {
    let request: http.ClientRequest | undefined;
    let settled = false;
    const finish = (value: unknown): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      request?.destroy();
      resolve(value);
    };
    // One deadline for the whole exchange: a body that trickles in is not waited for either.
    const timer = setTimeout(() => finish(null), timeoutMs);
    try {
      request = http.request(
        { host: '127.0.0.1', port, method: 'GET', path: `${STUDIO_ROOT}/openapi.json`, agent: false, headers: { host: `127.0.0.1:${port}`, accept: 'application/json' } },
        (res) => {
          if (res.statusCode !== 200 || Number(res.headers['content-length'] ?? 0) > MAX_BODY_BYTES) {
            res.resume();
            finish(null);
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) finish(null);
            else chunks.push(chunk);
          });
          res.on('end', () => {
            try {
              finish(JSON.parse(Buffer.concat(chunks).toString('utf8')));
            } catch {
              finish(null);
            }
          });
          res.on('error', () => finish(null));
          // Closed before its end: the body was cut short.
          res.on('close', () => finish(null));
        },
      );
      request.on('error', () => finish(null));
      request.end();
    } catch {
      // A port that is no port.
      finish(null);
    }
  });
}
