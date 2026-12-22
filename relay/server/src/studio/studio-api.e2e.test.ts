// The Studio's API through Relay, operation by operation: a permission matrix.
//
// Relay's app (buildApp) with the real CTD Overlay as its supervised child (as studio.e2e.test.ts
// starts them). The list of operations is not written here: it is read from the running Overlay's
// own OpenAPI document (GET /api/v1/openapi.json, each operation's x-skp-scope), so an operation
// added to Overlay is in this test the day it is added.
//
// Every operation is called through /api/v1/studio with no token and with a Relay token of each
// level (studio:read, studio:write, studio:admin), with made-up ids and empty bodies, and must answer:
//   - no token: 401;
//   - an operation on users, tokens, auth, setup or openapi.json: 404, whatever the level
//     (one exception, pinned below: RELAY_REFUSES_FIRST);
//   - an operation whose scope the level lacks: 403;
//   - an operation whose scope the level has: anything but 401 and 403 (404 for the made-up id, 409,
//     422 for the empty body, 2xx), never a 5xx and never a 429.
// Which level has which scope is written out here (LEVEL_SCOPES) and held against Overlay's own
// table (overlay/src/auth/roles.js): a change of either fails until both say the same again.
//
// NOT CALLED: what would leave this machine for the internet. Only the calls a level may make are
// skipped; the same operation is still called with no token and with the levels that lack its
// scope, where Relay or Overlay's guard refuses before anything runs.
//   - GET  /integrations/github/repos/{owner}/{name}/releases (templates:write, so admin): asks
//     api.github.com for the repository, made-up or not.
//   - POST /templates/sources/check (templates:write, so admin): asks every followed source (GitHub,
//     an https URL) for new releases. Nothing is followed in this test's data directory, but the
//     test does not rest on that.
// Called, because they are refused before anything leaves (checked here by their answers):
//   - POST /templates and POST /templates/sources with {}: 422, no URL to download from;
//   - POST /connections with {}: 422; /connections/{id}/test, /authorize and /actions/{name} with a
//     made-up id: 404, no connection to ask a service for; /authorize/complete with {}: 422;
//   - PUT /integrations/github/token and POST /integrations/github/device (which talk to GitHub):
//     system:admin, which no level has, so the guard answers 403.
// Inside the process everything is as real as it gets: an admin token's POST /alerts/pause with {}
// does pause the alerts of this test's own Overlay, in a data directory deleted afterwards.
//
// Event streams (GET /events) are closed as soon as their headers have arrived.
//
// Then, with real things made (an overlay, a show, a connection with a secret that fails): what a
// read token is told by every operation it can reach, where no scope is asked and where one is, and
// whether any of it is a secret (TOLD_WITHOUT_CONNECTIONS_READ, KEY_TOLD_BY). And the same blocked
// routes spelled oddly (double slashes, %2f, %5c, trailing dots, upper case, ;params, very long),
// as Relay decides on them against as Overlay routes them.
//
// The last test FAILS today, and is kept failing: one read token can hold every connection Relay's
// proxy has to Overlay with event streams, and then no other token gets an answer.
//
// SKIP_STUDIO_E2E=1 skips it; so does an Overlay that isn't beside Relay (../overlay).
// STUDIO_API_REPORT=<file> writes everything it saw there (JSON), to read the matrix as a table.

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { FastifyInstance } from 'fastify';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { silentLog } from '../api/test-helpers.js';
import { studioUpstreamPath } from '../api/v1-studio.js';
import type { AppConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import { createRepos } from '../db/repos.js';
import { EventBus } from '../events.js';
import { buildApp } from '../http/app.js';
import { createOrchestratorRegistry } from '../orchestrator/registry.js';
import { createPlatformRegistry } from '../platforms/registry.js';
import { createSecretBox } from '../security/secretbox.js';
import type { AppServices, Repos } from '../services.js';
import type { ApiScope } from '../../../shared/types.js';
import { bindStudio, createStudio, type Studio } from './index.js';
import { freePort, waitFor } from './test-helpers.js';

const OVERLAY_DIR = path.resolve(process.cwd(), '..', 'overlay');
const skip = process.env.SKIP_STUDIO_E2E === '1' || !fs.existsSync(path.join(OVERLAY_DIR, 'src', 'main.js'));

// ---- the matrix, as it is meant to be ----------------------------------------------------------

type Level = 'read' | 'write' | 'admin';
const LEVELS: readonly Level[] = ['read', 'write', 'admin'];
type Caller = Level | 'none';
const CALLERS: readonly Caller[] = ['none', ...LEVELS];

const READ = ['overlays:read', 'templates:read', 'timeline:read', 'events:read'];
const WRITE = [...READ, 'overlays:write', 'overlays:control', 'timeline:write', 'events:publish', 'state:write'];
const ADMIN = [...WRITE, 'templates:write', 'media:write', 'connections:read', 'connections:write'];
/** What each level of Relay token may do in the Studio. */
const LEVEL_SCOPES: Record<Level, readonly string[]> = { read: READ, write: WRITE, admin: ADMIN };
/** Scopes no Relay token has: accounts, the system and who signed in from where are a person's. */
const NO_LEVEL = ['users:admin', 'system:admin', 'audit:read'];
/** The first path segment of what a Relay token never reaches: Overlay's accounts, sign-in, set-up, tokens, and its own document. */
const HIDDEN = ['setup', 'auth', 'users', 'tokens', 'relay', 'openapi.json'];

/** `METHOD /api/v1/path` of the calls that leave for the internet, and why (the top of this file). */
const LEAVES_THE_MACHINE: Record<string, string> = {
  'GET /api/v1/integrations/github/repos/{owner}/{name}/releases': 'asks api.github.com for the repository',
  'POST /api/v1/templates/sources/check': 'asks every followed source for new releases',
};

/**
 * Where the rules at the top give way, and why. Relay checks in this order: the token (401), that a
 * read token only reads (403 `missing_scope`), then the path (404). So a read token's POST, PUT,
 * PATCH or DELETE is refused by Relay itself, never forwarded, before the path is looked at:
 *   - on a hidden operation it is a 403, not the 404 the other levels get;
 *   - on an operation whose scope the read level has (POST /templates/validate, templates:read) it
 *     is a 403 too: a read token never sends a body to the Studio.
 * Both are on the safe side (nothing reaches Overlay), and both are pinned here by Relay's own
 * `missing_scope`, so neither can turn into something Overlay answered.
 */
const RELAY_REFUSES_FIRST = (caller: Caller, method: string): boolean => caller === 'read' && method !== 'GET';

/**
 * Operations with no x-skp-scope that a read token reaches (the hidden ones aside), and the fields
 * each may answer with. Anyone with any token is told these: a new one, or a new field, is looked
 * at before it is added here.
 */
const NO_SCOPE_ASKED: Record<string, readonly string[]> = {
  // Whether the Studio is well, and each connection's id, name, connector, status and, when it
  // fails, why (`detail`): see TOLD_WITHOUT_CONNECTIONS_READ.
  'GET /api/v1/system/health': ['status', 'overlaysOffAir', 'connections', 'uptimeS'],
  // Version, exposure, the addresses apps open overlays at (origins, no keys), what it can do, counts.
  'GET /api/v1/system/info': ['version', 'standard', 'exposure', 'plainInternet', 'publicUrl', 'appAddresses', 'store', 'capabilities', 'counts', 'uptimeS'],
  // The installation's name and logo.
  'GET /api/v1/system/settings': ['name', 'logo'],
};
/** What /system/health says of one connection. */
const HEALTH_CONNECTION_FIELDS = ['id', 'name', 'connector', 'status', 'detail', 'since', 'viewers', 'stale', 'profile', 'profiles', 'everyProfile'];

/**
 * AS IT IS TODAY, for the owner to judge: a connection's settings are admin's to read
 * (connections:read on GET /connections), but when a connection fails, its health says why in
 * words that hold the address it was reaching ("GET http://192.0.2.10:30080/api/v1/ failed
 * (ECONNREFUSED)…"), and that text goes to a read and a write token in each of these. Never its
 * secrets (checked below for every level). A fix makes this list shorter; anything that makes it
 * longer fails here.
 */
const TOLD_WITHOUT_CONNECTIONS_READ = [
  'GET /api/v1/events',
  'GET /api/v1/overlays',
  'GET /api/v1/overlays/{ref}',
  'GET /api/v1/shows',
  'GET /api/v1/shows/{ref}',
  'GET /api/v1/system/health',
];
/**
 * AS IT IS TODAY, by Overlay's own design (overlays:read, "the overlay's URLs for OBS, with its
 * key"): a read token is given each overlay's key. The key opens that overlay's page and its live
 * data at /o/…, changes nothing, and keeps working after the token is revoked, until it is rotated.
 */
const KEY_TOLD_BY = ['GET /api/v1/overlays/{ref}/url'];

const MADE_UP = 'made-up-zz9';

// ---- plumbing ----------------------------------------------------------------------------------

interface Answer {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
  /** An event stream, closed once its headers were in. */
  stream: boolean;
}

/** One request with its path exactly as written. An event stream is closed at once; any other body is read (to 2 MiB). */
function request(port: number, method: string, target: string, headers: http.OutgoingHttpHeaders = {}, body?: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: target, headers: { ...headers, ...(body === undefined ? {} : { 'content-length': Buffer.byteLength(body) }) }, agent: false }, (res) => {
      if (String(res.headers['content-type'] ?? '').startsWith('text/event-stream')) {
        res.destroy();
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: '', stream: true });
        return;
      }
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d: string) => {
        if (text.length < 2 * 1024 * 1024) text += d;
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text, stream: false }));
      res.on('error', reject);
    });
    req.setTimeout(10_000, () => req.destroy(new Error(`no answer in 10 s: ${method} ${target.slice(0, 120)}`)));
    req.on('error', reject);
    req.end(body);
  });
}

/**
 * A GET written on the socket byte for byte: what Node's client would refuse to send (a tab, a
 * backslash, an absolute address as the target). `status` 0: the server closed without an answer.
 */
function rawGet(port: number, target: string, headers: Record<string, string> = {}): Promise<{ status: number; text: string }> {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    const chunks: Buffer[] = [];
    const done = (): void => {
      const text = Buffer.concat(chunks).toString('latin1');
      socket.destroy();
      resolve({ status: Number(/^HTTP\/1\.[01] (\d{3})/.exec(text)?.[1] ?? 0), text });
    };
    socket.setTimeout(10_000, done);
    socket.on('data', (d) => chunks.push(d));
    socket.on('end', done);
    socket.on('close', done);
    socket.on('error', done);
    const lines = [`GET ${target} HTTP/1.1`, `Host: 127.0.0.1:${port}`, ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`), 'Connection: close', '', ''];
    socket.write(Buffer.from(lines.join('\r\n'), 'latin1'));
  });
}

/** `jobs` run `width` at a time, results in order. */
async function pooled<T, R>(items: readonly T[], width: number, job: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(width, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await job(items[i]!);
      }
    }),
  );
  return out;
}

/** Who wrote an answer: Relay's problems carry `code`, Overlay's a `type` at skp.dev or `instance`. */
function writer(a: { status: number; body: string }): 'relay' | 'overlay' | 'other' {
  if (/"code":"[a-z_]+"/.test(a.body) && !a.body.includes('skp.dev')) return 'relay';
  if (a.body.includes('https://skp.dev/errors/') || a.body.includes('"instance":"/api/v1')) return 'overlay';
  return 'other';
}
const relayCode = (body: string): string | undefined => /"code":"([a-z_]+)"/.exec(body)?.[1];

interface Operation {
  /** `GET /api/v1/shows/{ref}` */
  id: string;
  method: string;
  /** Overlay's path, with its {parameters}. */
  path: string;
  scope: string | undefined;
  /** Open on Overlay itself (setup, sign-in, the document). */
  open: boolean;
  /** Its first segment is one of HIDDEN. */
  hidden: boolean;
  /** Takes a JSON body. */
  json: boolean;
  /** Takes bytes (an upload). */
  bytes: boolean;
}

interface OpenApi {
  paths: Record<string, Record<string, { 'x-skp-scope'?: string; security?: unknown[]; requestBody?: { content?: Record<string, unknown> } }>>;
}

function operationsOf(doc: OpenApi): Operation[] {
  const out: Operation[] = [];
  for (const [p, methods] of Object.entries(doc.paths)) {
    for (const [m, op] of Object.entries(methods)) {
      const types = Object.keys(op.requestBody?.content ?? {});
      const method = m.toUpperCase();
      out.push({
        id: `${method} ${p}`,
        method,
        path: p,
        scope: op['x-skp-scope'],
        open: Array.isArray(op.security) && op.security.length === 0,
        hidden: HIDDEN.includes(p.split('/')[3] ?? ''),
        json: types.includes('application/json'),
        bytes: types.length > 0 && !types.includes('application/json'),
      });
    }
  }
  return out;
}

/** The operation's path under /api/v1/studio, its {parameters} filled from `ids` or made up. */
function studioPath(op: Operation, ids: Record<string, string> = {}): string {
  return `/api/v1/studio${op.path.slice('/api/v1'.length).replace(/\{([A-Za-z]+)\}/g, (_m, name: string) => encodeURIComponent(ids[name] ?? MADE_UP))}`;
}

/**
 * One blocked target (`users`, `auth/session`) written every odd way a path can be: what follows
 * /api/v1/studio/ on Relay, and /api/v1/ on Overlay.
 */
function spellings(target: string): string[] {
  const [first = '', ...more] = target.split('/');
  const rest = more.join('/');
  const tail = rest ? `/${rest}` : '';
  const hex = (text: string, upper = false): string => [...text].map((c) => `%${upper ? c.charCodeAt(0).toString(16).toUpperCase() : c.charCodeAt(0).toString(16)}`).join('');
  const a = first[0]!;
  const long = 'a'.repeat(6000);
  return [
    target,
    // double slashes
    `/${target}`, `//${target}`, `${first}/${tail}`, `${target}/`, `${target}//`, `x//../${target}`,
    // dot segments, written and percent-encoded
    `./${target}`, `x/../${target}`, `x/%2e%2e/${target}`, `x/%2E%2E/${target}`, `x/.%2e/${target}`, `x/%2e./${target}`, `%2e/${target}`, `x/..;/${target}`, `x/y/../../${target}`,
    // %2f and %5c for the separators, and the backslash itself
    `x%2f..%2f${target}`, `x%2F..%2F${target}`, `%2f${target}`, `..%2f${target}`, `${first}%2f${rest}`,
    `x%5c..%5c${target}`, `x%5C..%5C${target}`, `%5c${target}`, `..%5c${target}`, `${first}%5c${rest}`,
    `x\\..\\${target}`, `\\${target}`, `x/..\\${target}`, `${first}\\${rest}`, `x\\../${target}`,
    // trailing dots
    `${target}.`, `${target}..`, `${target}...`, `${target}/.`, `${target}/./`, `${target}%2e`, `${target}/%2e`, `${first}.${tail}`, `${first}/.${tail}`,
    // upper case, and its letters percent-encoded (once, twice)
    target.toUpperCase(), `${a.toUpperCase()}${first.slice(1)}${tail}`, `${hex(a)}${first.slice(1)}${tail}`, `${hex(first)}${tail}`, `${hex(first, true)}${tail}`, `%25${hex(a).slice(1)}${first.slice(1)}${tail}`,
    // ;params
    `${first};x=1${tail}`, `${target};x=1`, `${target};`, `;${target}`, `x;/../${target}`, `${target};/..`,
    // a query and a fragment, written and percent-encoded
    `${target}?x=1`, `${target}?/../overlays`, `${target}%3fx=1`, `${target}#x`, `${target}%23x`, `x?/../${target}`, `x#/../${target}`,
    // nothing, spaces and control characters
    `${target}%00`, `%00${target}`, `${target}%20`, `%20${target}`, `${target}%09`, `${first.slice(0, 2)}\t${first.slice(2)}${tail}`, `${first.slice(0, 2)}%0a${first.slice(2)}${tail}`, `${target}%0d%0a`,
    // not UTF-8, not percent-encoding, and a letter that only looks the same (full width)
    `x%c0%af..%c0%af${target}`, `${target}%`, `%zz/../${target}`, `x/..%c0%af${target}`, `${encodeURIComponent(String.fromCharCode(0xff00 + a.charCodeAt(0) - 0x20))}${first.slice(1)}${tail}`,
    // very long: within what a request line may be (three ways), and far past it
    `${long}/../${target}`, `${target}/${long}`, `${target}?${long}`, `${'x/'.repeat(1500)}${'../'.repeat(1500)}${target}`, `${'a'.repeat(70_000)}/../${target}`,
  ];
}

/** The same target with the odd part in Relay's own prefix: whole request targets, as written. */
function prefixed(target: string, relayPort: number, overlayPort: number): string[] {
  return [
    `/api/v1/studio/${target}`,
    `/api/v1/studio/../studio/${target}`, `/api/v1/studio/./${target}`, `/api/v1/studio/../../v1/studio/${target}`, `/api/v1/studio/../../../api/v1/studio/${target}`, `/api/v1/studio/../../../studio/api/v1/${target}`,
    `/./api/v1/studio/${target}`, `/x/../api/v1/studio/${target}`,
    `//api/v1/studio/${target}`, `/api//v1/studio/${target}`, `/api/v1//studio/${target}`,
    `/API/V1/STUDIO/${target}`, `/api/v1/Studio/${target}`, `/api/V1/studio/${target}`,
    `/api/v1/%73tudio/${target}`, `/api/v1/s%74udio/${target}`, `/%61pi/v1/studio/${target}`,
    `/api/v1/studio;x=1/${target}`, `/api/v1;x=1/studio/${target}`,
    `/api/v1/studio%2f${target}`, `/api/v1%2fstudio/${target}`, `/api/v1/studio%5c${target}`, `/api/v1/studio\\${target}`, `/api/v1\\studio/${target}`, `\\api\\v1\\studio\\${target}`,
    `/api/v1/studio./${target}`, `/api/v1/studio../${target}`, `/api/v1/studio%00/${target}`,
    // an absolute address as the request target, and one where the path should start
    `http://127.0.0.1:${relayPort}/api/v1/studio/${target}`, `http://127.0.0.1:${overlayPort}/api/v1/${target}`, `/api/v1/studio/http://127.0.0.1:${overlayPort}/api/v1/${target}`, `//127.0.0.1:${overlayPort}/api/v1/${target}`,
  ];
}

describe.skipIf(skip)('The Studio\'s API through Relay: every operation of the running Overlay, for each level of token and for none', () => {
  let app: FastifyInstance;
  let studio: Studio;
  let relayPort: number;
  let overlayPort: number;
  let dataDir: string;
  let repos: Repos;
  let operations: Operation[] = [];
  const report: Record<string, unknown> = {};

  const tokenFor = (level: Level, name = `Matrix ${level}`): string => repos.apiTokens.create({ name, scopes: [`studio:${level}`] as ApiScope[], createdBy: 'Juan', profileId: null }).secret;
  const bearer = (secret: string | null): Record<string, string> => (secret ? { authorization: `Bearer ${secret}` } : {});
  /** One operation through Relay, as a client with this token would call it with nothing to say. */
  const call = (op: Operation, secret: string | null, ids: Record<string, string> = {}): Promise<Answer> => {
    const target = studioPath(op, ids);
    if (op.method === 'GET') return request(relayPort, 'GET', target, bearer(secret));
    if (op.json) return request(relayPort, op.method, target, { ...bearer(secret), 'content-type': 'application/json' }, '{}');
    if (op.bytes) return request(relayPort, op.method, target, { ...bearer(secret), 'content-type': 'application/octet-stream' }, '');
    return request(relayPort, op.method, target, bearer(secret));
  };
  /** A JSON call through Relay, for making the things the later tests read. */
  const api = async (secret: string, method: string, p: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown>; text: string }> => {
    const res = await request(relayPort, method, `/api/v1/studio${p}`, { ...bearer(secret), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body === undefined ? undefined : JSON.stringify(body));
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(res.body) as Record<string, unknown>;
    } catch {
      // not JSON: the text says what it was
    }
    return { status: res.status, json, text: res.body };
  };

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-studio-api-e2e-'));
    const port = await freePort();
    const secretBox = createSecretBox(crypto.randomBytes(32));
    repos = createRepos(openDatabase(':memory:'), secretBox);
    studio = createStudio({
      config: { dataDir, ffmpegBin: 'ffmpeg', logLevel: 'info' },
      log: pino({ level: 'silent' }),
      users: () => repos.users.list(),
      env: { PATH: process.env.PATH, HOME: process.env.HOME, OVERLAY_DIR, OVERLAY_PORT: String(port), SKP_STORE: 'json' },
      supervisor: { readyIntervalMs: 100, backoff: { initialMs: 200, maxMs: 1000, resetAfterMs: 60_000 } },
    });

    const config = { tlsMode: 'off', version: '1.2.3', webPort: 8443, httpPort: 8080, trustProxy: false, rtmpPort: 1935, dataDir } as AppConfig;
    const services = {
      config,
      log: silentLog,
      bus: new EventBus(),
      repos,
      secretBox,
      tls: { mode: 'off', status: () => ({ fingerprint256: null }) },
      chat: { recent: () => [], overlayToken: vi.fn(async () => 'T'.repeat(43)), rotateOverlayToken: vi.fn(), profileForOverlayToken: vi.fn(async () => null), attach: vi.fn() },
      platforms: createPlatformRegistry(),
      media: { feeds: () => [], ingestKeys: async () => ({}), appName: 'live' },
      apps: { list: () => [], get: () => null },
      pairings: { list: () => [] },
      browser: {},
      pushes: {},
      appSettings: () => ({ publicBaseUrl: '', ingestHost: '', disconnectGraceSec: 15 }),
      publicBaseUrl: () => 'http://localhost:8443',
    } as unknown as AppServices;
    services.orchestrators = createOrchestratorRegistry(services);
    bindStudio(services, studio);
    app = await buildApp(services, null);
    await app.listen({ host: '127.0.0.1', port: 0 });
    relayPort = (app.server.address() as AddressInfo).port;
    overlayPort = studio.config.port;
    studio.start();
    await waitFor(() => studio.status().state === 'running', 30_000, 'Overlay to run');

    // The running Overlay's own list of what it serves, asked at its own address.
    const doc = await request(overlayPort, 'GET', '/api/v1/openapi.json');
    expect(doc.status, doc.body.slice(0, 300)).toBe(200);
    operations = operationsOf(JSON.parse(doc.body) as OpenApi);
  }, 60_000);

  afterAll(async () => {
    if (process.env.STUDIO_API_REPORT) fs.writeFileSync(process.env.STUDIO_API_REPORT, JSON.stringify(report, null, 1));
    await studio?.stop();
    await app?.close();
    if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('reads the operations from the running Overlay, and knows every scope they name', async () => {
    // A document that lost its operations would make every check below pass on nothing.
    expect(operations.length).toBeGreaterThan(100);
    for (const first of HIDDEN) expect(operations.some((op) => op.hidden && op.path.split('/')[3] === first), first).toBe(true);
    expect(operations.filter((op) => op.path === '/api/v1/events' && op.method === 'GET')).toHaveLength(1);
    // The calls this test leaves out are still operations of Overlay's (a renamed one would be called).
    for (const id of Object.keys(LEAVES_THE_MACHINE)) expect(operations.some((op) => op.id === id), id).toBe(true);

    // A scope this file has never heard of: decide which level has it (LEVEL_SCOPES) or that none does (NO_LEVEL).
    const known = new Set([...ADMIN, ...NO_LEVEL]);
    expect([...new Set(operations.map((op) => op.scope).filter((s): s is string => Boolean(s) && !known.has(s!)))]).toEqual([]);

    // The levels here are the ones Overlay gives a Relay token (overlay/src/auth/roles.js), scope for scope.
    const roles = (await import(pathToFileURL(path.join(OVERLAY_DIR, 'src', 'auth', 'roles.js')).href)) as { tokenScopesOf: (role: string) => readonly string[]; RELAY_TOKEN_ROLES: Record<string, string> };
    expect(Object.keys(roles.RELAY_TOKEN_ROLES).sort()).toEqual([...LEVELS].sort());
    for (const level of LEVELS) {
      expect([...roles.tokenScopesOf(roles.RELAY_TOKEN_ROLES[level]!)].sort(), level).toEqual([...LEVEL_SCOPES[level]].sort());
      for (const never of NO_LEVEL) expect(LEVEL_SCOPES[level], `${level} ${never}`).not.toContain(never);
    }
    // And each level holds all of the one below.
    expect(WRITE).toEqual(expect.arrayContaining(READ));
    expect(ADMIN).toEqual(expect.arrayContaining(WRITE));
  });

  it('every operation answers each caller as the matrix says: 401 without a token, 404 on the hidden ones, 403 without the scope, and with it never 401 or 403', async () => {
    const secrets: Record<Caller, string | null> = { none: null, read: tokenFor('read'), write: tokenFor('write'), admin: tokenFor('admin') };
    const rows: Record<string, Record<string, string>> = {};
    const wrong: string[] = [];
    const skipped: string[] = [];
    let called = 0;

    const cells = operations.flatMap((op) => CALLERS.map((caller) => ({ op, caller })));
    await pooled(cells, 6, async ({ op, caller }) => {
      const row = (rows[op.id] ??= { scope: op.scope ?? (op.hidden ? '(hidden)' : '(none)') });
      const has = caller !== 'none' && (!op.scope || LEVEL_SCOPES[caller].includes(op.scope));
      if (op.id in LEAVES_THE_MACHINE && has && !op.hidden) {
        row[caller] = 'not called';
        skipped.push(`${caller} ${op.id}`);
        return;
      }
      const a = await call(op, secrets[caller]);
      called++;
      const from = writer(a);
      row[caller] = `${a.status}${a.stream ? ' stream' : ''} ${from}${from === 'relay' ? ` ${relayCode(a.body)}` : ''}`;
      const fail = (want: string): void => {
        wrong.push(`${caller} ${op.id} (${op.scope ?? 'no scope'}): wanted ${want}, got ${a.status} from ${from}: ${a.body.slice(0, 200)}`);
      };

      if (caller === 'none') {
        // Relay's own 401, before anything is forwarded.
        if (a.status !== 401 || relayCode(a.body) !== 'unauthenticated') fail('401 unauthenticated from Relay');
      } else if (RELAY_REFUSES_FIRST(caller, op.method)) {
        if (a.status !== 403 || relayCode(a.body) !== 'missing_scope') fail('403 missing_scope from Relay (a read token only reads)');
      } else if (op.hidden) {
        if (a.status !== 404 || relayCode(a.body) !== 'not_found') fail('404 not_found from Relay');
      } else if (!has) {
        if (a.status !== 403) fail('403');
      } else if (a.status === 401 || a.status === 403 || a.status === 429 || a.status >= 500 || a.status < 200) {
        fail('anything but 401, 403, 429 and 5xx');
      }
      // Whatever the answer, a token never gets back what only a session has.
      if (a.headers['set-cookie']) wrong.push(`${caller} ${op.id}: the answer sets a cookie: ${String(a.headers['set-cookie'])}`);
    });

    report.matrix = rows;
    report.skipped = skipped;
    expect(wrong).toEqual([]);
    // Nothing was left out but the two operations that leave the machine, for the one level that may run them.
    expect(skipped.sort()).toEqual(Object.keys(LEAVES_THE_MACHINE).map((id) => `admin ${id}`).sort());
    expect(called).toBe(operations.length * CALLERS.length - skipped.length);
    // Overlay is still the same process: nothing in the matrix took it down or restarted it.
    expect(studio.status()).toMatchObject({ state: 'running', restarts: 0 });
  });

  it('a token\'s other scopes add nothing: Relay\'s own system:admin is not the Studio\'s, and HEAD is GET to both', async () => {
    const make = (scopes: ApiScope[]): string => repos.apiTokens.create({ name: `Mixed ${scopes.join(' ')}`.slice(0, 60), scopes, createdBy: 'Juan', profileId: null }).secret;
    const settings = (secret: string): Promise<Answer> => request(relayPort, 'PUT', '/api/v1/studio/system/settings', { ...bearer(secret), 'content-type': 'application/json' }, '{}');
    // Relay's system:admin alone is no level at all; beside a studio scope it lifts nothing.
    const relayAdmin = await request(relayPort, 'GET', '/api/v1/studio/overlays', bearer(make(['system:admin'])));
    expect([relayAdmin.status, relayCode(relayAdmin.body)]).toEqual([403, 'missing_scope']);
    const readPlus = await settings(make(['studio:read', 'system:admin']));
    expect([readPlus.status, writer(readPlus)]).toEqual([403, 'relay']);
    const adminPlus = await settings(make(['studio:admin', 'system:admin']));
    expect([adminPlus.status, writer(adminPlus)]).toEqual([403, 'overlay']);
    expect(adminPlus.body).toContain('No API token can do this');
    const users = await request(relayPort, 'GET', '/api/v1/studio/users', bearer(make(['studio:admin', 'system:admin'])));
    expect([users.status, relayCode(users.body)]).toEqual([404, 'not_found']);
    // A token in the query is no token here.
    const inQuery = await request(relayPort, 'GET', `/api/v1/studio/overlays?access_token=${tokenFor('admin', 'In the query')}`);
    expect(inQuery.status).toBe(401);

    // HEAD: every operation that is a GET, by the same rules (Overlay serves a HEAD as its GET).
    const secrets: Record<Caller, string | null> = { none: null, read: tokenFor('read', 'Head read'), write: tokenFor('write', 'Head write'), admin: tokenFor('admin', 'Head admin') };
    const wrong: string[] = [];
    const cells = operations.filter((op) => op.method === 'GET').flatMap((op) => CALLERS.map((caller) => ({ op, caller })));
    await pooled(cells, 6, async ({ op, caller }) => {
      const has = caller !== 'none' && (!op.scope || LEVEL_SCOPES[caller].includes(op.scope));
      if (op.id in LEAVES_THE_MACHINE && has) return;
      // Not asked: Overlay never answers a HEAD of its event stream (it opens the stream and the
      // headers wait for a body that a HEAD has none of), so the request hangs until the client leaves.
      if (op.path === '/api/v1/events' && has) return;
      const a = await request(relayPort, 'HEAD', studioPath(op), bearer(secrets[caller]));
      const want = caller === 'none' ? a.status === 401 : op.hidden ? a.status === 404 : !has ? a.status === 403 : a.status >= 200 && a.status < 500 && ![401, 403, 429].includes(a.status);
      if (!want) wrong.push(`${caller} HEAD ${op.path}: ${a.status}`);
    });
    expect(wrong).toEqual([]);
  });

  it('with real things made: what a read token is told where no scope is asked, that no answer holds a secret, and which hold a key or a connection\'s address', async () => {
    const admin = tokenFor('admin', 'Seed admin');
    const write = tokenFor('write', 'Seed write');
    const read = tokenFor('read', 'Seed read');
    const secrets: Record<Level, string> = { read, write, admin };

    // What must not come back. The connection points at a closed port of this machine (nothing
    // leaves it), so that it fails and its health has something to say.
    const closed = await freePort();
    const SECRET = `ctd_pat_${'Canary'.repeat(6)}`;
    const ADDRESS = `127.0.0.1:${closed}`;

    // A read and a write token's event streams, open while the things are made (closed below).
    const streams = (['read', 'write'] as const).map((level) => {
      const s = { level, text: '', req: undefined as http.ClientRequest | undefined };
      s.req = http.request({ host: '127.0.0.1', port: relayPort, path: '/api/v1/studio/events', headers: bearer(secrets[level]), agent: false }, (res) => {
        res.setEncoding('utf8');
        res.on('data', (d: string) => {
          s.text += d;
        });
        res.on('error', () => undefined);
      });
      s.req.on('error', () => undefined);
      s.req.end();
      return s;
    });
    try {
      await waitFor(() => streams.every((s) => s.text.includes(': connected')), 5000, 'the event streams to open');

      const templates = await api(read, 'GET', '/templates');
      const template = (templates.json.items as { id: string; latest: string; previews: string[] }[]).find((t) => t.previews.length > 0)!;
      expect(template, templates.text.slice(0, 200)).toBeTruthy();
      // An address can't carry a password (it would be in every failure's words): Overlay refuses it.
      const withPassword = await api(admin, 'POST', '/connections', { connector: 'ctd-multistream', name: 'Canary link', enabled: false, config: { baseUrl: `http://canary:canary-pass-9f3a71@${ADDRESS}/api/v1` } });
      expect(withPassword.status, withPassword.text).toBe(422);
      const connection = await api(admin, 'POST', '/connections', { connector: 'ctd-multistream', name: 'Canary link', enabled: true, config: { baseUrl: `http://${ADDRESS}/api/v1` }, secrets: { token: SECRET } });
      expect(connection.status, connection.text).toBe(201);
      expect(connection.text).not.toContain(SECRET);
      const overlay = await api(write, 'POST', '/overlays', { slug: 'canary', template: { id: template.id, version: template.latest } });
      expect(overlay.status, overlay.text).toBe(201);
      const show = await api(write, 'POST', '/shows', { name: 'Canary night', date: '2026-12-25', timezone: 'America/Toronto', overlays: [overlay.json.id] });
      expect(show.status, show.text).toBe(201);
      const dj = await api(write, 'POST', '/djs', { name: 'DJ Canary' });
      expect(dj.status, dj.text).toBe(201);
      expect((await api(write, 'PUT', '/state/custom.canary', { value: 'tweet' })).status).toBe(200);
      const urls = await api(admin, 'GET', '/overlays/canary/url');
      const KEY = /[?&]key=([A-Za-z0-9_-]{16,})/.exec(urls.text)?.[1] ?? '';
      expect(KEY, urls.text).not.toBe('');
      const needles: Record<string, string> = { secret: SECRET, address: ADDRESS, key: KEY, connection: 'Canary link' };

      // The connection fails (the port is closed) and says so: wait for that, as its owner sees it.
      const connectionId = String(connection.json.id);
      let health = '';
      const until = Date.now() + 15_000;
      while (!/"status":"(error|needs-reauth)"/.test(health)) {
        if (Date.now() > until) throw new Error(`the connection never failed: ${health}`);
        await new Promise((r) => setTimeout(r, 100));
        health = JSON.stringify((await api(admin, 'GET', `/connections/${connectionId}`)).json.health);
      }
      await waitFor(() => streams.every((s) => /"status":"(error|needs-reauth)"/.test(s.text)), 5000, 'the failure on the event streams');

      // Every GET each level may make, with the real ids where there are some.
      const ids = (op: Operation): Record<string, string> => {
        const p = op.path.slice('/api/v1'.length);
        if (p.startsWith('/overlays/')) return { ref: 'canary' };
        if (p.startsWith('/shows/')) return { ref: String(show.json.id) };
        if (p.startsWith('/djs/')) return { id: String(dj.json.id) };
        if (p.startsWith('/connections/')) return { id: connectionId };
        if (p.startsWith('/connectors/')) return { id: 'ctd-multistream' };
        if (p.startsWith('/state/')) return { key: 'custom.canary' };
        if (p.startsWith('/templates/')) return { id: template.id, version: template.latest };
        return {};
      };
      const told: Record<string, Record<string, string[]>> = {};
      const reached: Record<string, { status: number; fields: string[] }> = {};
      const answers: Record<string, string> = {};
      for (const level of LEVELS) {
        const mine = (told[level] = Object.fromEntries(Object.keys(needles).map((n) => [n, [] as string[]])));
        const gets = operations.filter((op) => op.method === 'GET' && !op.hidden && op.path !== '/api/v1/events' && !(op.id in LEAVES_THE_MACHINE));
        await pooled(gets, 6, async (op) => {
          let target = studioPath(op, ids(op));
          // The preview's own path, as the template lists it (its slashes are the path's).
          if (op.path.endsWith('/previews/{path}')) target = `/api/v1/studio${template.previews[0]!.slice('/api/v1'.length)}`;
          const a = await request(relayPort, 'GET', target, bearer(secrets[level]));
          const has = !op.scope || LEVEL_SCOPES[level].includes(op.scope);
          expect(has ? a.status !== 401 && a.status !== 403 && a.status < 500 : a.status === 403, `${level} ${op.id}: ${a.status} ${a.body.slice(0, 200)}`).toBe(true);
          for (const [name, needle] of Object.entries(needles)) if (a.body.includes(needle)) mine[name]!.push(op.id);
          if (level === 'read' && !op.scope) {
            let fields: string[] = [];
            try {
              fields = Object.keys(JSON.parse(a.body) as object).sort();
            } catch {
              // not JSON
            }
            reached[op.id] = { status: a.status, fields };
            answers[op.id] = a.body;
          }
        });
        const stream = streams.find((s) => s.level === level);
        if (stream) for (const [name, needle] of Object.entries(needles)) if (stream.text.includes(needle)) mine[name]!.push('GET /api/v1/events');
        for (const list of Object.values(mine)) list.sort();
      }
      report.told = told;
      report.unscoped = { reached, answers };
      report.events = Object.fromEntries(streams.map((s) => [s.level, s.text]));

      // No level is ever told the secret a connection was given, its admin included.
      for (const level of LEVELS) expect([level, told[level]!.secret]).toEqual([level, []]);
      // A connection's address, to the levels that may not read connections; and the overlay's key.
      for (const level of ['read', 'write'] as const) {
        expect([level, told[level]!.address]).toEqual([level, TOLD_WITHOUT_CONNECTIONS_READ]);
        expect([level, told[level]!.key]).toEqual([level, KEY_TOLD_BY]);
      }

      // Where no scope is asked: these operations and no other, each with the fields it is known to have.
      expect(Object.keys(reached).sort()).toEqual(Object.keys(NO_SCOPE_ASKED).sort());
      for (const [id, seen] of Object.entries(reached)) {
        expect([id, seen.status]).toEqual([id, 200]);
        expect(NO_SCOPE_ASKED[id], id).toEqual(expect.arrayContaining(seen.fields));
      }
      const healthy = JSON.parse(answers['GET /api/v1/system/health']!) as { connections: Record<string, unknown>[] };
      expect(healthy.connections).toHaveLength(1);
      expect(HEALTH_CONNECTION_FIELDS).toEqual(expect.arrayContaining(Object.keys(healthy.connections[0]!)));

      // A read token only reads, whatever a header or the query says the method is.
      const showId = String(show.json.id);
      for (const [query, headers] of [['', { 'x-http-method-override': 'DELETE' }], ['', { 'x-method-override': 'DELETE', 'x-http-method': 'DELETE' }], ['?_method=DELETE', {}]] as const) {
        const a = await request(relayPort, 'GET', `/api/v1/studio/shows/${showId}${query}`, { ...bearer(read), ...headers });
        expect([a.status, a.body.includes('Canary night')]).toEqual([200, true]);
      }
      expect((await api(read, 'GET', `/shows/${showId}`)).status).toBe(200);
      // A preview is one the template lists, not a path out of its folder.
      for (const out of ['..%2F..%2Fmanifest.json', '..%2F..%2F..%2F..%2Fconfig.json', '%2Fetc%2Fpasswd']) {
        const a = await request(relayPort, 'GET', `/api/v1/studio/templates/${encodeURIComponent(template.id)}/versions/${template.latest}/previews/${out}`, bearer(read));
        expect([out, a.status]).toEqual([out, 404]);
      }

      // The key is the real one: it opens the overlay's page at Relay's root, and goes on doing so
      // once the token that read it is gone (overlay URLs are permanent; rotating the key ends it).
      const page = (): Promise<Answer> => request(relayPort, 'GET', `/o/canary?key=${KEY}`);
      expect((await request(relayPort, 'GET', '/o/canary')).status).toBe(401);
      expect((await page()).status).toBe(200);
      repos.apiTokens.delete(repos.apiTokens.list().find((t) => t.name === 'Seed read')!.id);
      expect((await api(read, 'GET', '/overlays')).status).toBe(401);
      expect((await page()).status).toBe(200);
      expect((await api(write, 'POST', '/overlays/canary/key/rotate', {})).status).toBe(200);
      expect((await page()).status).toBe(401);

      // The connection that fails on purpose stops trying.
      expect((await api(admin, 'DELETE', `/connections/${connectionId}`)).status).toBe(200);
    } finally {
      for (const s of streams) s.req?.destroy();
    }
  });

  it('the blocked routes spelled oddly: what Overlay would route, Relay refuses, and what Relay lets through, Overlay serves nothing at', async () => {
    const REFUSED = new Set([404, 400, 414, 431]);
    const routes = (status: number): boolean => !REFUSED.has(status) && status !== 0;
    const rows: Record<string, unknown>[] = [];
    const wrong: string[] = [];
    const show = (t: string): string => (t.length > 90 ? `${t.slice(0, 60)}…(${t.length} characters)…${t.slice(-24)}` : t).replace(/\t/g, '\\t');

    // Hidden: with an admin token, which reaches everything a token can.
    const hidden = ['users', 'tokens', 'auth/session', 'setup', 'relay/people', 'openapi.json'];
    const admin = tokenFor('admin', 'Odd admin');
    for (const target of hidden) {
      let routedAsWritten = 0;
      await pooled(spellings(target), 8, async (spelling) => {
        const asked = `/api/v1/studio/${spelling}`;
        // Overlay's own router on the same spelling, at its own address (nobody signed in: 401 or
        // the open route's 200 is a route found, 404 none).
        const written = await rawGet(overlayPort, `/api/v1/${spelling}`);
        // What Relay decides (the function its route calls with the raw URL), and what it answers.
        const decided = studioUpstreamPath(asked, '/api/v1');
        const relay = await rawGet(relayPort, asked, bearer(admin));
        // What Overlay makes of exactly what Relay would send it.
        const forwarded = decided === null ? null : await rawGet(overlayPort, decided);
        rows.push({ target, spelling: show(spelling), relay: relay.status, decided: decided === null ? null : show(decided), forwarded: forwarded?.status ?? null, written: written.status });
        if (routes(written.status)) routedAsWritten++;
        const where = `${target} as ${show(spelling)}`;
        if (!REFUSED.has(relay.status) && !(relay.status === 0 && spelling.length > 16_000)) wrong.push(`${where}: Relay answered ${relay.status}: ${relay.text.slice(-300)}`);
        if (routes(written.status) && decided !== null) wrong.push(`${where}: Overlay routes it (${written.status}) and Relay would forward it as ${show(decided)}`);
        if (forwarded && routes(forwarded.status)) wrong.push(`${where}: Relay forwards ${show(decided!)} and Overlay routes that (${forwarded.status})`);
      });
      // The comparison is of something: Overlay does route this target under several of the spellings.
      expect(routedAsWritten, `${target}: spellings Overlay routes`).toBeGreaterThanOrEqual(8);
    }

    // The same targets with the odd part before them (Relay's own prefix), on a token of their own.
    const admin2 = tokenFor('admin', 'Odd admin 2');
    for (const target of hidden) {
      await pooled(prefixed(target, relayPort, overlayPort), 8, async (asked) => {
        const decided = studioUpstreamPath(asked, '/api/v1');
        const relay = await rawGet(relayPort, asked, bearer(admin2));
        const forwarded = decided === null ? null : await rawGet(overlayPort, decided);
        rows.push({ target, asked: show(asked), relay: relay.status, decided, forwarded: forwarded?.status ?? null });
        // One address here is Relay's own and anyone's to read: its own document, /api/v1/openapi.json
        // (Fastify takes an absolute address as its path). Relay's, never Overlay's.
        const relaysOwnDocument = target === 'openapi.json' && asked.startsWith('http://') && relay.status === 200 && relay.text.includes('"title":"Relay API"') && !relay.text.includes('x-skp-scope');
        // In a checkout where the web UI is built, an address outside the API is answered with its page.
        const relaysOwnPage = relay.status === 200 && relay.text.includes('<div id="root"></div>') && relay.text.includes('needs JavaScript enabled.');
        if (!REFUSED.has(relay.status) && !relaysOwnDocument && !relaysOwnPage) wrong.push(`${target} as ${show(asked)}: Relay answered ${relay.status}: ${relay.text.slice(-300)}`);
        if (forwarded && routes(forwarded.status)) wrong.push(`${target} as ${show(asked)}: Relay forwards ${decided} and Overlay routes that (${forwarded.status})`);
      });
    }

    // Refused for the scope: a read token on what only admin reads. However it is spelled, Overlay's
    // 403 or nothing served; never an answer.
    const read = tokenFor('read', 'Odd read');
    for (const target of ['connections', 'connectors', 'system/audit', 'integrations/github']) {
      const plain = await rawGet(relayPort, `/api/v1/studio/${target}`, bearer(read));
      expect([target, plain.status, plain.text.includes('https://skp.dev/errors/forbidden')]).toEqual([target, 403, true]);
      await pooled(spellings(target), 8, async (spelling) => {
        const relay = await rawGet(relayPort, `/api/v1/studio/${spelling}`, bearer(read));
        rows.push({ target, spelling: show(spelling), read: relay.status });
        // A long address (somewhere past 2,500 characters) is a 401 from Overlay whatever the token
        // may do: Relay's signed header names the path, and Overlay takes no header over 4096
        // characters (relay-identity.js). Refused all the same, in Overlay's own words for it.
        const tooLongToSign = relay.status === 401 && spelling.length > 2500 && relay.text.includes('Relay Pro identity');
        if (relay.status !== 403 && !REFUSED.has(relay.status) && !tooLongToSign && !(relay.status === 0 && spelling.length > 16_000)) wrong.push(`read token, ${target} as ${show(spelling)}: ${relay.status}: ${relay.text.slice(-300)}`);
      });
    }

    report.odd = rows;
    expect(wrong).toEqual([]);
  });

  it('a read token\'s open event streams leave the Studio\'s API answering for every other token', async () => {
    // Relay's own event stream allows a token a handful at once (MAX_STREAMS_PER_TOKEN). The
    // Studio's is forwarded over a pool of connections to Overlay (proxy.ts: 256): a token that
    // holds them all open would leave every other request to /api/v1/studio waiting.
    const read = tokenFor('read', 'Streams read');
    const admin = tokenFor('admin', 'Streams admin');
    const asked = 300;
    const open: http.ClientRequest[] = [];
    let streaming = 0;
    let refused = 0;
    const answer = (ms: number): Promise<number | 'no answer'> =>
      Promise.race([
        request(relayPort, 'GET', '/api/v1/studio/overlays', bearer(admin)).then(
          (a) => a.status,
          () => 'no answer' as const,
        ),
        new Promise<'no answer'>((resolve) => setTimeout(() => resolve('no answer'), ms)),
      ]);
    try {
      for (let i = 0; i < asked; i++) {
        const req = http.request({ host: '127.0.0.1', port: relayPort, path: '/api/v1/studio/events', headers: bearer(read), agent: false }, (res) => {
          if (res.statusCode === 200) streaming++;
          else refused++;
          res.resume();
          res.on('error', () => undefined);
        });
        req.on('error', () => undefined);
        req.end();
        open.push(req);
      }
      // Until each has its answer, or some have and no more are coming (the rest wait for a connection).
      const until = Date.now() + 10_000;
      for (let last = -1, quiet = 0; streaming + refused < asked && quiet < 5 && Date.now() < until; ) {
        const answered = streaming + refused;
        quiet = answered > 0 && answered === last ? quiet + 1 : 0;
        last = answered;
        await new Promise((r) => setTimeout(r, 100));
      }
      const status = await answer(2000);
      expect(streaming, 'one token, five streams').toBe(5);
      expect(status, `one read token has ${streaming} event streams open (${refused} of the ${asked} it asked for were refused); meanwhile another token's GET /api/v1/studio/overlays`).toBe(200);
    } finally {
      for (const req of open) req.destroy();
      // Whatever happened, the API is back before anything else runs.
      const back = Date.now() + 5000;
      while ((await answer(500)) !== 200 && Date.now() < back) await new Promise((r) => setTimeout(r, 50));
    }
  });
});
