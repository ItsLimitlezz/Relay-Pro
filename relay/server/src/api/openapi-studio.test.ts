// The Studio's API in Relay's document: each rule of mergeStudioApi on a small hand-made Studio
// document, what an untrusted one may not do, fetchStudioApi against a local server, and the real
// Studio's document (CTD Overlay started beside Relay; skipped with SKIP_STUDIO_E2E=1 or without it).

import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { freePort } from '../studio/test-helpers.js';
import { openApiDocument } from './openapi.js';
import { fetchStudioApi, mergeStudioApi, STUDIO_API_PREFIX, STUDIO_HIDDEN } from './openapi-studio.js';

type Json = Record<string, any>;

const problem = { default: { description: 'A problem', content: { 'application/problem+json': { schema: { $ref: '#/components/schemas/Problem' } } } } };
const op = (extra: Json = {}): Json => ({ summary: 'An operation', tags: ['Overlays'], security: [{ session: [] }, { token: [] }], responses: { ...problem, '200': { description: 'OK' } }, ...extra });

const relayDoc = (): Json => ({
  openapi: '3.1.0',
  info: { title: 'Relay', version: '1' },
  servers: [{ url: '/api/v1' }],
  security: [{ bearer: [] }],
  tags: [{ name: 'status' }],
  paths: {
    '/status': { get: { operationId: 'getStatus', tags: ['status'], responses: { '200': { description: 'OK', content: { 'application/json': { schema: { $ref: '#/components/schemas/Status' } } } } } } },
  },
  components: {
    securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } },
    schemas: { Status: { type: 'object' }, Problem: { type: 'object', description: 'Relay\'s own' } },
  },
});

const studioDoc = (): Json => ({
  openapi: '3.1.0',
  info: { title: 'CTD Overlay API', version: '1' },
  servers: [{ url: '/' }],
  paths: {
    '/api/v1/overlays': {
      get: op({ 'x-skp-scope': 'overlays:read', description: 'Every overlay.' }),
      post: op({ 'x-skp-scope': 'overlays:write' }),
    },
    '/api/v1/overlays/{id}': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      get: op({ 'x-skp-scope': 'overlays:read' }),
      delete: op({ 'x-skp-scope': 'overlays:write' }),
      options: op(),
      trace: op(),
    },
    '/api/v1/overlays/{id}/control': { post: op({ 'x-skp-scope': 'overlays:control', description: 'Shows or hides it' }) },
    '/api/v1/templates': { get: op({ 'x-skp-scope': 'templates:read' }), post: op({ 'x-skp-scope': 'templates:write' }) },
    '/api/v1/timeline': { get: op({ 'x-skp-scope': 'timeline:read' }), put: op({ 'x-skp-scope': 'timeline:write' }) },
    '/api/v1/events': { get: op({ 'x-skp-scope': 'events:read' }), post: op({ 'x-skp-scope': 'events:publish' }) },
    '/api/v1/state/{key}': { patch: op({ 'x-skp-scope': 'state:write' }) },
    '/api/v1/media': { post: op({ 'x-skp-scope': 'media:write' }) },
    '/api/v1/connections': { get: op({ 'x-skp-scope': 'connections:read' }) },
    '/api/v1/system/health': { get: op({ security: [] }), head: op({ security: [] }) },
    '/api/v1/system/ping': { post: op() },
    '/api/v1/system/audit': { get: op({ 'x-skp-scope': 'audit:read' }) },
    '/api/v1/system/settings': { get: op(), put: op({ 'x-skp-scope': 'system:admin' }) },
    '/api/v1/system/restart': { post: op({ 'x-skp-scope': 'system:admin' }) },
    '/api/v1/people': { delete: op({ 'x-skp-scope': 'users:admin' }) },
    '/api/v1/setup': { post: op() },
    '/api/v1/auth/login': { post: op() },
    '/api/v1/users': { get: op({ 'x-skp-scope': 'overlays:read' }) },
    '/api/v1/users/{id}': { get: op({ 'x-skp-scope': 'overlays:read' }) },
    '/api/v1/tokens': { get: op() },
    '/api/v1/openapi.json': { get: op({ security: [] }) },
    '/healthz': { get: op() },
    '/api/v2/overlays': { get: op() },
    '/api/v1': { get: op() },
  },
  components: {
    securitySchemes: { session: { type: 'apiKey', in: 'cookie', name: 'skp_session' }, token: { type: 'http', scheme: 'bearer' } },
    schemas: {
      Problem: { type: 'object', properties: { problems: { type: 'array', items: { $ref: '#/components/schemas/Item' } } } },
      Item: { type: 'object', properties: { parent: { $ref: '#/components/schemas/Item' }, link: { $ref: '#/components/parameters/Other' } } },
    },
  },
});

const merged = (): Json => mergeStudioApi(relayDoc(), studioDoc());
const operations = (doc: Json): [string, string, Json][] =>
  Object.entries(doc.paths as Json).flatMap(([p, item]) => Object.entries(item as Json).map(([method, o]): [string, string, Json] => [p, method, o as Json]));
/** Every $ref string anywhere in a value. */
function refs(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) for (const item of value) refs(item, out);
  else if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      if (key === '$ref' && typeof item === 'string') out.push(item);
      else refs(item, out);
    }
  }
  return out;
}
/** What a local reference ('#/a/b') points at in a document, or undefined. */
function resolve(doc: Json, ref: string): unknown {
  if (!ref.startsWith('#/')) return undefined;
  let at: unknown = doc;
  for (const part of ref.slice(2).split('/')) {
    const key = part.replaceAll('~1', '/').replaceAll('~0', '~');
    if (typeof at !== 'object' || at === null || !Object.hasOwn(at, key)) return undefined;
    at = (at as Json)[key];
  }
  return at;
}

describe('mergeStudioApi', () => {
  it('puts the Studio\'s paths under /studio, after Relay\'s own', () => {
    const doc = merged();
    expect(STUDIO_API_PREFIX).toBe('/studio');
    expect(Object.keys(doc.paths)).toEqual([
      '/status',
      '/studio/overlays',
      '/studio/overlays/{id}',
      '/studio/overlays/{id}/control',
      '/studio/templates',
      '/studio/timeline',
      '/studio/events',
      '/studio/state/{key}',
      '/studio/media',
      '/studio/connections',
      '/studio/system/health',
      '/studio/system/ping',
      '/studio/system/audit',
      '/studio/system/settings',
    ]);
    expect(doc.paths['/status']).toEqual(relayDoc().paths['/status']);
    expect(doc.servers).toEqual([{ url: '/api/v1' }]);
    expect(doc.info).toEqual(relayDoc().info);
  });

  it('skips what is not under /api/v1/ and the hidden first segments', () => {
    const paths = Object.keys(merged().paths);
    expect([...STUDIO_HIDDEN].sort()).toEqual(['auth', 'openapi.json', 'setup', 'tokens', 'users']);
    for (const hidden of ['/studio/setup', '/studio/auth/login', '/studio/users', '/studio/users/{id}', '/studio/tokens', '/studio/openapi.json']) expect(paths).not.toContain(hidden);
    expect(paths.filter((p) => p.includes('healthz') || p.includes('v2') || p === '/studio' || p === '/studio/')).toEqual([]);
  });

  it('keeps /system/audit: audit:read is studio:admin like any other', () => {
    const audit = merged().paths['/studio/system/audit'].get;
    expect(audit.description).toBe('Needs `studio:admin`.');
    expect(audit.operationId).toBe('studioGetSystemAudit');
  });

  it('copies only get, put, post, patch, delete and head', () => {
    const doc = merged();
    expect(Object.keys(doc.paths['/studio/overlays/{id}'])).toEqual(['get', 'delete']);
    expect(Object.keys(doc.paths['/studio/system/health'])).toEqual(['get', 'head']);
    expect(Object.keys(doc.paths['/studio/timeline'])).toEqual(['get', 'put']);
    expect(Object.keys(doc.paths['/studio/state/{key}'])).toEqual(['patch']);
  });

  it('gives every Studio operation Relay\'s token and the studio tag, and no x-skp-scope', () => {
    const studioOps = operations(merged()).filter(([p]) => p.startsWith('/studio/'));
    expect(studioOps.length).toBe(19);
    for (const [, , o] of studioOps) {
      expect(o.security).toEqual([{ bearer: [] }]);
      expect(o.tags).toEqual(['studio']);
      expect(o).not.toHaveProperty('x-skp-scope');
      expect(o.summary).toBe('An operation');
      expect(o.responses['200']).toEqual({ description: 'OK' });
    }
  });

  it('maps the Studio\'s scopes to Relay\'s three and says which in the description', () => {
    const doc = merged();
    const needs = (p: string, method: string): string => doc.paths[p][method].description;
    // To read.
    expect(needs('/studio/overlays', 'get')).toBe('Every overlay. Needs `studio:read`.');
    expect(needs('/studio/overlays/{id}', 'get')).toBe('Needs `studio:read`.');
    expect(needs('/studio/templates', 'get')).toBe('Needs `studio:read`.');
    expect(needs('/studio/timeline', 'get')).toBe('Needs `studio:read`.');
    expect(needs('/studio/events', 'get')).toBe('Needs `studio:read`.');
    // To run the show.
    expect(needs('/studio/overlays', 'post')).toBe('Needs `studio:write`.');
    expect(needs('/studio/overlays/{id}', 'delete')).toBe('Needs `studio:write`.');
    expect(needs('/studio/overlays/{id}/control', 'post')).toBe('Shows or hides it. Needs `studio:write`.');
    expect(needs('/studio/timeline', 'put')).toBe('Needs `studio:write`.');
    expect(needs('/studio/events', 'post')).toBe('Needs `studio:write`.');
    expect(needs('/studio/state/{key}', 'patch')).toBe('Needs `studio:write`.');
    // Any other scope: the set-up.
    expect(needs('/studio/templates', 'post')).toBe('Needs `studio:admin`.');
    expect(needs('/studio/media', 'post')).toBe('Needs `studio:admin`.');
    expect(needs('/studio/connections', 'get')).toBe('Needs `studio:admin`.');
    expect(needs('/studio/system/audit', 'get')).toBe('Needs `studio:admin`.');
  });

  it('without a scope: studio:read to get or head, studio:write for the others', () => {
    const doc = merged();
    expect(doc.paths['/studio/system/health'].get.description).toBe('Needs `studio:read`.');
    expect(doc.paths['/studio/system/health'].head.description).toBe('Needs `studio:read`.');
    expect(doc.paths['/studio/system/ping'].post.description).toBe('Needs `studio:write`.');
  });

  it('a scope that is not a string is studio:admin', () => {
    const doc = mergeStudioApi(relayDoc(), { paths: { '/api/v1/odd': { get: op({ 'x-skp-scope': 7 }), post: op({ 'x-skp-scope': '' }) } } }) as Json;
    expect(doc.paths['/studio/odd'].get.description).toBe('Needs `studio:admin`.');
    expect(doc.paths['/studio/odd'].post.description).toBe('Needs `studio:admin`.');
    expect(doc.paths['/studio/odd'].get).not.toHaveProperty('x-skp-scope');
  });

  it('leaves out users:admin and system:admin operations, and a path left with none', () => {
    const doc = merged();
    expect(Object.keys(doc.paths['/studio/system/settings'])).toEqual(['get']);
    expect(doc.paths).not.toHaveProperty('/studio/system/restart');
    expect(doc.paths).not.toHaveProperty('/studio/people');
    // A path with nothing to copy at all.
    const none = mergeStudioApi(relayDoc(), { paths: { '/api/v1/a': {}, '/api/v1/b': { options: op() }, '/api/v1/c': 'x', '/api/v1/d': { get: 'x' } } }) as Json;
    expect(Object.keys(none.paths)).toEqual(['/status']);
  });

  it('names each operation studio + Method + the path in PascalCase', () => {
    const doc = merged();
    expect(doc.paths['/studio/overlays/{id}'].get.operationId).toBe('studioGetOverlaysId');
    expect(doc.paths['/studio/overlays'].post.operationId).toBe('studioPostOverlays');
    expect(doc.paths['/studio/overlays/{id}/control'].post.operationId).toBe('studioPostOverlaysIdControl');
    expect(doc.paths['/studio/state/{key}'].patch.operationId).toBe('studioPatchStateKey');
    expect(doc.paths['/studio/system/health'].head.operationId).toBe('studioHeadSystemHealth');
    const odd = mergeStudioApi(relayDoc(), { paths: { '/api/v1/obs-web_socket/{overlayId}/file.json/{path}': { delete: op({ operationId: 'theirs' }) } } }) as Json;
    expect(odd.paths['/studio/obs-web_socket/{overlayId}/file.json/{path}'].delete.operationId).toBe('studioDeleteObsWebSocketOverlayIdFileJsonPath');
  });

  it('numbers an operationId that is taken, by Relay or by the Studio', () => {
    const relay = relayDoc();
    relay.paths['/mine'] = { get: { operationId: 'studioGetOverlaysId' }, post: { operationId: 'studioGetOverlaysId2' } };
    const doc = mergeStudioApi(relay, { paths: { '/api/v1/overlays/{id}': { get: op() }, '/api/v1/overlays/id': { get: op() }, '/api/v1/overlays-id': { get: op() } } }) as Json;
    expect(doc.paths['/studio/overlays/{id}'].get.operationId).toBe('studioGetOverlaysId3');
    expect(doc.paths['/studio/overlays/id'].get.operationId).toBe('studioGetOverlaysId4');
    expect(doc.paths['/studio/overlays-id'].get.operationId).toBe('studioGetOverlaysId5');
    const ids = operations(merged()).map(([, , o]) => o.operationId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('adds the Studio\'s schemas as Studio<Name> and points every reference at them', () => {
    const doc = merged();
    expect(Object.keys(doc.components.schemas)).toEqual(['Status', 'Problem', 'StudioProblem', 'StudioItem']);
    expect(doc.components.schemas.Problem).toEqual(relayDoc().components.schemas.Problem);
    expect(doc.components.schemas.StudioProblem.properties.problems.items).toEqual({ $ref: '#/components/schemas/StudioItem' });
    expect(doc.components.schemas.StudioItem.properties.parent).toEqual({ $ref: '#/components/schemas/StudioItem' });
    // Not a schema: as it was.
    expect(doc.components.schemas.StudioItem.properties.link).toEqual({ $ref: '#/components/parameters/Other' });
    expect(doc.paths['/studio/overlays'].get.responses.default.content['application/problem+json'].schema).toEqual({ $ref: '#/components/schemas/StudioProblem' });
    // Relay's own references stay Relay's.
    expect(refs(doc.paths['/status'])).toEqual(['#/components/schemas/Status']);
    for (const ref of refs(doc).filter((r) => r.startsWith('#/components/schemas/'))) expect(resolve(doc, ref), ref).toBeDefined();
  });

  it('does not copy the Studio\'s security schemes', () => {
    const doc = merged();
    expect(doc.components.securitySchemes).toEqual({ bearer: { type: 'http', scheme: 'bearer' } });
    expect(doc.security).toEqual([{ bearer: [] }]);
  });

  it('a Studio schema whose new name Relay has gets a number, and its references follow', () => {
    const relay = relayDoc();
    relay.components.schemas.StudioProblem = { type: 'string' };
    const doc = mergeStudioApi(relay, studioDoc()) as Json;
    expect(doc.components.schemas.StudioProblem).toEqual({ type: 'string' });
    expect(doc.components.schemas.StudioProblem2.properties.problems.items).toEqual({ $ref: '#/components/schemas/StudioItem' });
    expect(doc.paths['/studio/overlays'].get.responses.default.content['application/problem+json'].schema).toEqual({ $ref: '#/components/schemas/StudioProblem2' });
    // A reference into a schema keeps what follows the name.
    const deep = mergeStudioApi(relay, { paths: { '/api/v1/a': { get: op({ responses: { '200': { schema: { $ref: '#/components/schemas/Problem/properties/x' } } } }) } }, components: { schemas: { Problem: {} } } }) as Json;
    expect(deep.paths['/studio/a'].get.responses['200'].schema.$ref).toBe('#/components/schemas/StudioProblem2/properties/x');
  });

  it('a route Relay describes itself stays Relay\'s', () => {
    const relay = relayDoc();
    relay.paths['/studio/overlays'] = { get: { operationId: 'relaysOwn', tags: ['status'] } };
    const doc = mergeStudioApi(relay, studioDoc()) as Json;
    expect(doc.paths['/studio/overlays'].get).toEqual({ operationId: 'relaysOwn', tags: ['status'] });
    expect(doc.paths['/studio/overlays'].post.operationId).toBe('studioPostOverlays');
    expect(relay.paths['/studio/overlays']).toEqual({ get: { operationId: 'relaysOwn', tags: ['status'] } });
  });

  it('adds the studio tag once', () => {
    const doc = merged();
    expect(doc.tags).toEqual([{ name: 'status' }, { name: 'studio', description: 'Overlays, templates, shows, state and events: the Studio.' }]);
    const again = mergeStudioApi(doc, studioDoc()) as Json;
    expect(again.tags.filter((t: Json) => t.name === 'studio').length).toBe(1);
    const bare = mergeStudioApi({ paths: {} }, { paths: { '/api/v1/a': { get: op() } } }) as Json;
    expect(bare.tags).toEqual([{ name: 'studio', description: 'Overlays, templates, shows, state and events: the Studio.' }]);
    expect(bare).not.toHaveProperty('components');
  });

  it('never changes what it is given', () => {
    const relay = relayDoc();
    const studio = studioDoc();
    const before = [JSON.stringify(relay), JSON.stringify(studio)];
    const doc = mergeStudioApi(relay, studio) as Json;
    expect(doc).not.toBe(relay);
    expect([JSON.stringify(relay), JSON.stringify(studio)]).toEqual(before);
    // Nor later through the result: what came from the Studio is a copy.
    doc.paths['/studio/overlays'].get.responses.default.description = 'changed';
    doc.components.schemas.StudioItem.type = 'changed';
    doc.tags.push({ name: 'more' });
    expect([JSON.stringify(relay), JSON.stringify(studio)]).toEqual(before);
    // Frozen inputs: a write to either would throw.
    const freeze = (value: unknown): unknown => {
      if (typeof value === 'object' && value !== null) {
        Object.values(value).forEach(freeze);
        Object.freeze(value);
      }
      return value;
    };
    expect(mergeStudioApi(freeze(relayDoc()) as Json, freeze(studioDoc()))).toEqual(merged());
  });

  it('returns Relay\'s document itself when the Studio\'s is not one', () => {
    const relay = relayDoc();
    for (const bad of [null, undefined, 'x', 7, true, [], [{ paths: {} }], {}, { paths: 1 }, { paths: null }, { paths: 'x' }, { paths: [] }, () => ({})]) expect(mergeStudioApi(relay, bad)).toBe(relay);
    // `paths` from a prototype is not the document's own.
    expect(mergeStudioApi(relay, Object.create({ paths: { '/api/v1/a': { get: op() } } }))).toBe(relay);
    expect(JSON.stringify(relay)).toBe(JSON.stringify(relayDoc()));
  });

  it('builds its objects key by key: __proto__ and the like reach no prototype', () => {
    // As JSON.parse makes them: an own key named __proto__.
    const studio = JSON.parse(`{
      "__proto__": { "paths": {} },
      "paths": {
        "__proto__": { "get": { "summary": "from a prototype" } },
        "/api/v1/__proto__": { "get": { "summary": "a path of that name" } },
        "/api/v1/constructor/{prototype}": { "get": { "summary": "c" } },
        "/api/v1/a": {
          "__proto__": { "post": { "summary": "inherited" } },
          "get": {
            "__proto__": { "polluted": true, "x-skp-scope": "overlays:read" },
            "constructor": { "prototype": { "polluted": true } },
            "summary": "a",
            "parameters": [{ "__proto__": { "polluted": true }, "name": "q", "in": "query" }],
            "responses": { "200": { "description": "OK", "content": { "application/json": { "schema": { "properties": { "__proto__": { "type": "string" }, "toString": { "type": "string" }, "hasOwnProperty": { "type": "string" } } } } } } }
          }
        }
      },
      "components": {
        "__proto__": { "schemas": { "Inherited": {} } },
        "schemas": { "__proto__": { "polluted": true }, "constructor": { "type": "object" }, "Ok": { "__proto__": { "polluted": true }, "type": "object" } }
      }
    }`);
    const doc = mergeStudioApi(relayDoc(), studio) as Json;
    expect(({} as Json).polluted).toBeUndefined();
    expect(Object.keys(doc.paths)).toEqual(['/status', '/studio/__proto__', '/studio/constructor/{prototype}', '/studio/a']);
    const a = doc.paths['/studio/a'];
    expect(Object.keys(a)).toEqual(['get']);
    expect(a.post).toBeUndefined();
    // The scope under __proto__ is not the operation's: none, so studio:read by its method.
    expect(a.get.description).toBe('Needs `studio:read`.');
    expect(a.get.polluted).toBeUndefined();
    expect(a.get.parameters[0].polluted).toBeUndefined();
    expect(a.get.parameters[0]).toEqual({ name: 'q', in: 'query' });
    // Names that are only names stay, as plain properties.
    expect(a.get.constructor).toEqual({ prototype: { polluted: true } });
    const properties = a.get.responses['200'].content['application/json'].schema.properties;
    expect(Object.keys(properties)).toEqual(['toString', 'hasOwnProperty']);
    expect(Object.keys(doc.components.schemas)).toEqual(['Status', 'Problem', 'Studioconstructor', 'StudioOk']);
    expect(doc.components.schemas.StudioOk).toEqual({ type: 'object' });
    // Every object of the result is a plain one, with no key named __proto__.
    const walk = (value: unknown): void => {
      if (typeof value !== 'object' || value === null) return;
      if (!Array.isArray(value)) {
        expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
        expect(Object.hasOwn(value, '__proto__')).toBe(false);
      }
      Object.values(value).forEach(walk);
    };
    walk(doc);
    expect(JSON.stringify(doc)).not.toContain('Inherited');
  });

  it('leaves out what is not JSON, and takes nothing from a document nested without end', () => {
    const relay = relayDoc();
    const doc = mergeStudioApi(relay, { paths: { '/api/v1/a': { get: op({ run: () => 1, big: 10n, mark: Symbol('x'), none: undefined, nothing: null, n: 1.5, yes: false }) } } }) as Json;
    const got = doc.paths['/studio/a'].get;
    expect(got.nothing).toBeNull();
    expect(got.n).toBe(1.5);
    expect(got.yes).toBe(false);
    expect(() => JSON.stringify(doc)).not.toThrow();
    expect(JSON.parse(JSON.stringify(got))).not.toHaveProperty('run');
    expect(JSON.parse(JSON.stringify(got))).not.toHaveProperty('big');
    // One that loops.
    const loop: Json = { summary: 'loop' };
    loop.self = loop;
    expect(mergeStudioApi(relay, { paths: { '/api/v1/a': { get: loop } } })).toBe(relay);
    // One far too deep (what JSON.parse accepts).
    const deep = JSON.parse(`{"paths":{"/api/v1/a":{"get":{"x":${'['.repeat(5000)}${']'.repeat(5000)}}}}}`);
    expect(mergeStudioApi(relay, deep)).toBe(relay);
    const deepSchema = JSON.parse(`{"paths":{},"components":{"schemas":{"A":${'{"a":'.repeat(5000)}1${'}'.repeat(5000)}}}}`);
    expect(mergeStudioApi(relay, deepSchema)).toBe(relay);
  });
});

describe('fetchStudioApi', () => {
  const servers: http.Server[] = [];
  /** A server on a free port of this machine, closed after the test. */
  const serve = (handler: http.RequestListener): Promise<number> =>
    new Promise((done) => {
      const server = http.createServer(handler);
      servers.push(server);
      server.listen(0, '127.0.0.1', () => done((server.address() as AddressInfo).port));
    });
  afterEach(async () => {
    for (const server of servers.splice(0)) {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    }
  });

  it('reads the document from /api/v1/openapi.json, as 127.0.0.1:<port>', async () => {
    const seen: { method?: string; url?: string; host?: string }[] = [];
    const port = await serve((req, res) => {
      seen.push({ method: req.method, url: req.url, host: req.headers.host });
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(studioDoc()));
    });
    expect(await fetchStudioApi(port)).toEqual(studioDoc());
    expect(seen).toEqual([{ method: 'GET', url: '/api/v1/openapi.json', host: `127.0.0.1:${port}` }]);
  });

  it('null for a status other than 200, and no redirect is followed', async () => {
    let asked = 0;
    const port = await serve((req, res) => {
      asked++;
      if (req.url === '/elsewhere') res.writeHead(200).end('{"paths":{}}');
      else if (asked === 1) res.writeHead(500, { 'content-type': 'application/json' }).end('{"paths":{}}');
      else if (asked === 2) res.writeHead(302, { location: '/elsewhere' }).end();
      else res.writeHead(204).end();
    });
    expect(await fetchStudioApi(port)).toBeNull();
    expect(await fetchStudioApi(port)).toBeNull();
    expect(await fetchStudioApi(port)).toBeNull();
    expect(asked).toBe(3);
  });

  it('null for a body that is not JSON, or cut short', async () => {
    let asked = 0;
    const port = await serve((_req, res) => {
      asked++;
      if (asked === 1) res.writeHead(200).end('{"paths":');
      else if (asked === 2) res.writeHead(200).end('');
      else {
        res.writeHead(200, { 'content-length': '100' });
        res.write('{"paths":{}}', () => res.destroy());
      }
    });
    expect(await fetchStudioApi(port)).toBeNull();
    expect(await fetchStudioApi(port)).toBeNull();
    expect(await fetchStudioApi(port)).toBeNull();
  });

  it('null for a body over 2 MB, said or not', async () => {
    const big = JSON.stringify({ paths: {}, pad: 'x'.repeat(2 * 1024 * 1024) });
    const under = JSON.stringify({ paths: {}, pad: 'x'.repeat(1024 * 1024) });
    let asked = 0;
    const port = await serve((_req, res) => {
      asked++;
      if (asked === 1) res.writeHead(200, { 'content-length': Buffer.byteLength(big) }).end(big);
      else if (asked === 2) {
        // Chunked: no length said.
        res.writeHead(200);
        res.write(big.slice(0, big.length / 2));
        res.end(big.slice(big.length / 2));
      } else res.writeHead(200).end(under);
    });
    expect(await fetchStudioApi(port)).toBeNull();
    expect(await fetchStudioApi(port)).toBeNull();
    expect(await fetchStudioApi(port)).toEqual(JSON.parse(under));
  });

  it('null when it never answers, within the time given', async () => {
    let asked = 0;
    const port = await serve(() => {
      asked++;
    });
    const started = Date.now();
    expect(await fetchStudioApi(port, 100)).toBeNull();
    expect(Date.now() - started).toBeLessThan(1500);
    expect(asked).toBe(1);
    // Nor for a body that keeps coming.
    let timer: NodeJS.Timeout | undefined;
    const slow = await serve((_req, res) => {
      res.writeHead(200);
      timer = setInterval(() => res.write(' '), 20);
      res.on('close', () => clearInterval(timer));
    });
    const again = Date.now();
    expect(await fetchStudioApi(slow, 100)).toBeNull();
    expect(Date.now() - again).toBeLessThan(1500);
    clearInterval(timer);
  });

  it('null for a closed port, and for a port that is none', async () => {
    const port = await freePort();
    expect(await fetchStudioApi(port)).toBeNull();
    for (const bad of [-1, 70000, Number.NaN, 1.5]) expect(await fetchStudioApi(bad, 200)).toBeNull();
  });
});

// The real thing: CTD Overlay, started on its own port as Relay starts it, and its document merged
// into Relay's real one.
const OVERLAY_MAIN = path.resolve(process.cwd(), '..', 'overlay', 'src', 'main.js');
const skipReal = process.env.SKIP_STUDIO_E2E === '1' || !fs.existsSync(OVERLAY_MAIN);

describe.skipIf(skipReal)('the real Studio\'s document', () => {
  let child: ChildProcess | undefined;
  let dir: string | undefined;
  afterEach(async () => {
    const running = child;
    child = undefined;
    if (running && running.exitCode === null && running.signalCode === null) {
      const gone = new Promise((done) => running.once('exit', done));
      running.kill('SIGTERM');
      const force = setTimeout(() => running.kill('SIGKILL'), 5000);
      await gone;
      clearTimeout(force);
    }
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    dir = undefined;
  });

  it('merges into Relay\'s: every reference resolves and every operationId is one of a kind', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-openapi-studio-'));
    const port = await freePort();
    let output = '';
    child = spawn(process.execPath, [OVERLAY_MAIN], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, SKP_DATA_DIR: path.join(dir, 'data'), SKP_CONFIG_DIR: path.join(dir, 'config'), SKP_PORT: String(port), SKP_HOST: '127.0.0.1', SKP_STORE: 'json', SKP_BASE_PATH: STUDIO_API_PREFIX, SKP_TRUST_PROXY: '127.0.0.1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout?.on('data', (d) => (output += d));
    child.stderr?.on('data', (d) => (output += d));
    let studio: unknown = null;
    for (const until = Date.now() + 30_000; studio === null && Date.now() < until && child.exitCode === null; ) {
      studio = await fetchStudioApi(port, 1000);
      if (studio === null) await new Promise((r) => setTimeout(r, 100));
    }
    expect(studio, `the Studio did not answer:\n${output.slice(-2000)}`).not.toBeNull();

    const theirs = studio as Json;
    const relay = openApiDocument('0.0.0');
    const before = JSON.stringify(relay);
    const doc = mergeStudioApi(relay, theirs) as Json;
    expect(doc).not.toBe(relay);
    expect(JSON.stringify(relay)).toBe(before);

    const relayPaths = Object.keys(relay.paths as Json);
    const studioPaths = Object.keys(doc.paths).filter((p) => !relayPaths.includes(p));
    expect(studioPaths.length).toBeGreaterThan(20);
    for (const p of studioPaths) expect(p.startsWith('/studio/'), p).toBe(true);
    for (const p of relayPaths) expect(doc.paths[p], p).toBe((relay.paths as Json)[p]);
    // Everything it describes under /api/v1/ is there, but the hidden and what no token may do.
    const expected = Object.entries(theirs.paths as Json)
      .filter(([p, item]) => p.startsWith('/api/v1/') && !STUDIO_HIDDEN.has(p.split('/')[3] ?? '') && Object.values(item as Json).some((o: any) => !['users:admin', 'system:admin'].includes(o['x-skp-scope'])))
      .map(([p]) => `/studio${p.slice('/api/v1'.length)}`);
    expect(studioPaths).toEqual(expected);
    for (const hidden of STUDIO_HIDDEN) expect(studioPaths.filter((p) => p === `/studio/${hidden}` || p.startsWith(`/studio/${hidden}/`))).toEqual([]);
    expect(doc.paths['/studio/system/audit'].get.description).toMatch(/Needs `studio:admin`\.$/);

    // Every reference resolves in the merged document.
    const all = refs(doc);
    expect(all.length).toBeGreaterThan(studioPaths.length);
    for (const ref of all) expect(resolve(doc, ref), ref).toBeDefined();
    // Every operationId is unique, Relay's and the Studio's together.
    const ops = operations(doc).filter(([, method]) => ['get', 'put', 'post', 'patch', 'delete', 'head'].includes(method));
    const ids = ops.map(([, , o]) => o.operationId);
    expect(ids.every((id) => typeof id === 'string' && id.length > 0)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    // And every Studio operation is as the rules say.
    const studioOps = ops.filter(([p]) => studioPaths.includes(p));
    for (const [p, method, o] of studioOps) {
      expect(o.operationId, `${method} ${p}`).toMatch(/^studio(Get|Put|Post|Patch|Delete|Head)[A-Za-z0-9]*$/);
      expect(o.tags).toEqual(['studio']);
      expect(o.security).toEqual([{ bearer: [] }]);
      expect(o).not.toHaveProperty('x-skp-scope');
      expect(o.description, `${method} ${p}`).toMatch(/Needs `studio:(read|write|admin)`\.$/);
    }
    expect(JSON.stringify(doc)).not.toContain('x-skp-scope');
    expect(doc.components.securitySchemes).toEqual((relay.components as Json).securitySchemes);
    expect(doc.tags.at(-1)).toEqual({ name: 'studio', description: 'Overlays, templates, shows, state and events: the Studio.' });
  }, 60_000);
});
