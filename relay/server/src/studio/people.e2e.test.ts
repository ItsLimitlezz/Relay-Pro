// End to end: Relay's app (buildApp, its real Users routes) with the real CTD Overlay as its
// supervised child. Relay Pro §2, removed users and changed roles (docs/relay-pro/SIGN-IN.md):
// a user removed in Relay loses their Studio API tokens at once, and their account there is turned
// off, not deleted; a role changed in Relay is the role in the Studio at once, with nobody visiting;
// someone added again is a new account; nobody but Relay can send the list (not the owner, not a
// token of either half, not through /studio/ or /api/v1/studio/, not a forged or replayed one);
// and it is right after Overlay was down at the moment, or Relay was (a change it never told).
// The list's own interval is out of the way here (ten minutes): what is seen is what the Users
// routes and the Studio's becoming ready send. The interval is people.test.ts's.
// SKIP_STUDIO_E2E=1 skips it; so does an Overlay that isn't beside Relay (../overlay).

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { silentLog } from '../api/test-helpers.js';
import type { AppConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import { createRepos } from '../db/repos.js';
import { EventBus } from '../events.js';
import { buildApp } from '../http/app.js';
import { createOrchestratorRegistry } from '../orchestrator/registry.js';
import { createPlatformRegistry } from '../platforms/registry.js';
import { createSecretBox } from '../security/secretbox.js';
import type { AppServices, Repos } from '../services.js';
import { SESSION_COOKIE } from '../../../shared/api.js';
import { PEOPLE_HEADER, PEOPLE_PATH, signPeople, type PeopleClaims } from './identity.js';
import { bindStudio, createStudio, type Studio } from './index.js';
import { peopleOf } from './people.js';
import { freePort, waitFor } from './test-helpers.js';

const OVERLAY_DIR = path.resolve(process.cwd(), '..', 'overlay');
const skip = process.env.SKIP_STUDIO_E2E === '1' || !fs.existsSync(path.join(OVERLAY_DIR, 'src', 'main.js'));
const PASSWORD = 'correct horse battery staple 42';

interface Answer {
  status: number;
  body: string;
}
/** A request exactly as written (no Origin, no forwarding header added by a client library). */
function raw(port: number, p: string, opts: { method?: string; headers?: http.OutgoingHttpHeaders; body?: string } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method: opts.method ?? 'GET', headers: opts.headers, agent: false }, (res) => {
      let body = '';
      res.on('data', (d) => {
        body += d;
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end(opts.body);
  });
}

/** Polls an async check every 50 ms until it is true. */
async function until(check: () => Promise<boolean>, what: string, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  for (;;) {
    if (await check().catch(() => false)) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

interface Person {
  id: string;
  cookie: string;
  /** Relay's CSRF token for this session (x-csrf-token on Relay's own /api/). */
  csrf: string;
}

describe.skipIf(skip)('Studio end to end: Overlay\'s accounts follow Relay\'s users', () => {
  let app: FastifyInstance;
  let studio: Studio;
  let url: string;
  let relayPort: number;
  let dataDir: string;
  let repos: Repos;
  let owner: Person;
  const logLines: string[] = [];

  /** A Relay session for this user. */
  const sessionFor = (id: string): Person => {
    const { record, token } = repos.authSessions.create(id, { ip: null, userAgent: null });
    return { id, cookie: `${SESSION_COOKIE}=${token}`, csrf: record.csrfToken };
  };
  /** A new Relay user, made past the routes (as setup or a restore would), signed in. */
  const person = (username: string, role: 'admin' | 'operator'): Person => sessionFor(repos.users.create({ username, passwordHash: 'x', role }).id);
  /** Relay's own Users API, as its web UI calls it. */
  const relayApi = (who: Person, method: string, p: string, body?: unknown): Promise<Answer> =>
    raw(relayPort, p, { method, headers: { cookie: who.cookie, 'x-csrf-token': who.csrf, origin: url, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  /** The Studio through Relay as this person; changes carry Overlay's CSRF token. */
  const studioApi = async (who: Person, method: string, p: string, body?: unknown): Promise<Answer> => {
    const headers: http.OutgoingHttpHeaders = { cookie: who.cookie };
    if (method !== 'GET') {
      const session = await raw(relayPort, '/studio/api/v1/auth/session', { headers: { cookie: who.cookie } });
      Object.assign(headers, { 'x-skp-csrf': (JSON.parse(session.body) as { csrf: string }).csrf, origin: url, 'content-type': 'application/json' });
    }
    return raw(relayPort, `/studio${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  };
  /** An Overlay API token of this person's, as its Authorization header. */
  const overlayToken = async (who: Person, name: string, scopes: string[]): Promise<{ authorization: string }> => {
    const made = await studioApi(who, 'POST', '/api/v1/tokens', { name, scopes });
    expect(made.status, made.body).toBe(201);
    return { authorization: `Bearer ${(JSON.parse(made.body) as { token: string }).token}` };
  };
  /** What a token gets at `p`: through Relay's /studio/, and straight at Overlay's port. */
  const withToken = async (token: { authorization: string }, p = '/api/v1/overlays'): Promise<[number, number]> => [(await raw(relayPort, `/studio${p}`, { headers: token })).status, (await raw(studio.config.port, p, { headers: token })).status];
  /** Overlay's accounts as its owner sees them. */
  const accounts = async (): Promise<{ id: string; username: string; role: string; disabled?: boolean }[]> => {
    const res = await studioApi(owner, 'GET', '/api/v1/users?limit=200');
    expect(res.status, res.body).toBe(200);
    return (JSON.parse(res.body) as { items: { id: string; username: string; role: string; disabled?: boolean }[] }).items;
  };
  const account = async (username: string) => (await accounts()).find((u) => u.username === username);
  const secret = (): Buffer => Buffer.from(fs.readFileSync(studio.identity.file, 'utf8').trim(), 'hex');
  /** A people header as Relay would sign it, for whoever holds the secret. */
  const peopleHeader = (key: Buffer, body: string, over: Partial<PeopleClaims> = {}): string => {
    const iat = Date.now();
    return signPeople(key, { v: 1, iat, exp: iat + 30_000, jti: crypto.randomBytes(16).toString('base64url'), m: 'PUT', p: PEOPLE_PATH, bh: crypto.createHash('sha256').update(body).digest('base64url'), run: 'a-run-of-the-test', seq: 1, ...over });
  };

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-people-e2e-'));
    const port = await freePort();
    const sink = new Writable({
      write(chunk, _enc, done) {
        logLines.push(...String(chunk).split('\n').filter(Boolean));
        done();
      },
    });
    const secretBox = createSecretBox(crypto.randomBytes(32));
    repos = createRepos(openDatabase(':memory:'), secretBox);
    studio = createStudio({
      config: { dataDir, ffmpegBin: 'ffmpeg', logLevel: 'debug' },
      log: pino({ level: 'debug' }, sink),
      users: () => repos.users.list(),
      peopleIntervalMs: 600_000,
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
    url = `http://127.0.0.1:${relayPort}`;
    // Relay Pro is set up (its first admin exists) before the Studio first runs.
    owner = person('Juan', 'admin');
    studio.start();
    await waitFor(() => studio.status().state === 'running', 30_000, 'Overlay to run');
    expect((await studioApi(owner, 'GET', '/api/v1/auth/session')).status).toBe(200);
  }, 60_000);

  afterAll(async () => {
    await studio?.stop();
    await app?.close();
    if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('a user removed in Relay: their Studio tokens stop at once and the account is turned off, not deleted; added again, a new account', async () => {
    const alex = person('alex', 'operator');
    expect(JSON.parse((await studioApi(alex, 'GET', '/api/v1/auth/session')).body)).toMatchObject({ via: 'relay', role: 'operator', user: { username: 'alex' } });
    const token = await overlayToken(alex, 'Stream Deck', ['overlays:read', 'events:read']);
    expect(await withToken(token)).toEqual([200, 200]);
    const show = await studioApi(alex, 'POST', '/api/v1/shows', { name: 'Friday', date: '2026-12-25', timezone: 'America/Toronto', overlays: [] });
    expect(show.status, show.body).toBe(201);
    const before = await account('alex');
    expect(before).toMatchObject({ role: 'operator' });
    expect(before!.disabled).toBeUndefined();

    // The owner removes alex in Relay's Users page. The answer doesn't wait for the Studio.
    const removed = await relayApi(owner, 'DELETE', `/api/users/${alex.id}`);
    expect(removed.status, removed.body).toBe(200);
    await until(async () => (await withToken(token))[1] === 401, 'the removed user\'s token to stop', 5000);
    expect(await withToken(token)).toEqual([401, 401]);
    expect(await withToken(token, '/api/v1/events')).toEqual([401, 401]);
    // Signed out of Relay with it: nothing of theirs is signed for the Studio any more.
    expect((await studioApi(alex, 'GET', '/api/v1/auth/session')).status).toBe(401);
    // The account is still there, turned off; what they made and the audit log's entries stay.
    expect(await account('alex')).toMatchObject({ id: before!.id, role: 'operator', disabled: true });
    expect((JSON.parse((await studioApi(owner, 'GET', '/api/v1/shows')).body) as { items: { name: string }[] }).items.map((s) => s.name)).toContain('Friday');
    const audit = (JSON.parse((await studioApi(owner, 'GET', '/api/v1/system/audit?limit=200')).body) as { items: { action: string; actor: string; target?: string; details?: Record<string, unknown> }[] }).items;
    expect(audit.some((e) => e.action === 'token.create' && e.actor === 'alex')).toBe(true);
    expect(audit.find((e) => e.action === 'user.disable')).toMatchObject({ actor: 'relay-pro', target: before!.id, details: { username: 'alex', reason: 'removed' } });

    // Added again under the same name: Relay gives a new id, the Studio a new account. Nothing old returns.
    const added = await relayApi(owner, 'POST', '/api/users', { username: 'alex', password: PASSWORD, role: 'operator' });
    expect(added.status, added.body).toBe(200);
    const again = sessionFor((JSON.parse(added.body) as { id: string }).id);
    expect(again.id).not.toBe(alex.id);
    const session = JSON.parse((await studioApi(again, 'GET', '/api/v1/auth/session')).body) as { user: { id: string; username: string } };
    expect(session.user.id).not.toBe(before!.id);
    expect(session.user.username).toBe('alex-2');
    expect((JSON.parse((await studioApi(again, 'GET', '/api/v1/tokens')).body) as { items: unknown[] }).items).toEqual([]);
    expect(await withToken(token)).toEqual([401, 401]);
    expect(await account('alex')).toMatchObject({ id: before!.id, disabled: true });
  });

  it('a role changed in Relay is the role in the Studio at once, with nobody visiting, and a token never does more than it', async () => {
    const sam = person('sam', 'admin');
    expect(JSON.parse((await studioApi(sam, 'GET', '/api/v1/auth/session')).body)).toMatchObject({ role: 'admin' });
    const token = await overlayToken(sam, 'bot', ['overlays:read', 'connections:read']);
    expect([await withToken(token), await withToken(token, '/api/v1/connections')]).toEqual([[200, 200], [200, 200]]);

    const demoted = await relayApi(owner, 'PATCH', `/api/users/${sam.id}`, { role: 'operator' });
    expect(demoted.status, demoted.body).toBe(200);
    await until(async () => (await account('sam'))?.role === 'operator', 'the Studio\'s copy of the role to follow', 5000);
    expect([await withToken(token), await withToken(token, '/api/v1/connections')]).toEqual([[200, 200], [403, 403]]);

    const promoted = await relayApi(owner, 'PATCH', `/api/users/${sam.id}`, { role: 'admin' });
    expect(promoted.status, promoted.body).toBe(200);
    await until(async () => (await account('sam'))?.role === 'admin', 'the role to follow back', 5000);
    expect(await withToken(token, '/api/v1/connections')).toEqual([200, 200]);
    expect((await account('sam'))!.disabled).toBeUndefined();
  });

  it('only Relay sends the list: not the owner, not a token of either half, not through /studio/ or /api/v1/studio/, not forged, altered or replayed', async () => {
    const lee = person('lee', 'operator');
    await studioApi(lee, 'GET', '/api/v1/auth/session');
    const ownersToken = await overlayToken(owner, 'everything', ['overlays:read', 'users:admin', 'system:admin']);
    const relayToken = repos.apiTokens.create({ name: 'Studio admin', scopes: ['studio:admin'], createdBy: 'Juan', profileId: null }).secret;
    // The list an attacker would want taken: only themselves, as the owner.
    const wanted = JSON.stringify({ users: [{ id: lee.id, name: 'lee', role: 'admin', owner: true }] });
    const json = { 'content-type': 'application/json' };
    const good = (): string => peopleHeader(secret(), wanted);

    // Through Relay: the routes are not there, for anyone, with any header of their own.
    const session = JSON.parse((await studioApi(owner, 'GET', '/api/v1/auth/session')).body) as { csrf: string };
    for (const p of ['/studio/api/v1/relay/people', '/studio/api/v1/%72elay/people', '/studio/api/v1/x/../relay/people']) {
      const asOwner = await raw(relayPort, p, { method: 'PUT', headers: { ...json, cookie: owner.cookie, origin: url, 'x-skp-csrf': session.csrf, [PEOPLE_HEADER]: good() }, body: wanted });
      expect([p, asOwner.status, JSON.parse(asOwner.body)]).toEqual([p, 404, { error: 'Not found', code: 'not_found' }]);
      expect([p, (await raw(relayPort, p, { method: 'PUT', headers: { ...json, ...ownersToken, [PEOPLE_HEADER]: good() }, body: wanted })).status]).toEqual([p, 404]);
    }
    for (const p of ['/api/v1/studio/relay/people', '/api/v1/studio/%72elay/people']) {
      const res = await raw(relayPort, p, { method: 'PUT', headers: { ...json, authorization: `Bearer ${relayToken}`, [PEOPLE_HEADER]: good() }, body: wanted });
      expect([p, res.status]).toEqual([p, 404]);
    }

    // Straight at Overlay's port, from this very machine: nothing but Relay's signature will do.
    const direct = (headers: http.OutgoingHttpHeaders, body = wanted) => raw(studio.config.port, PEOPLE_PATH, { method: 'PUT', headers: { ...json, ...headers }, body });
    expect((await direct({})).status).toBe(401);
    expect((await direct(ownersToken)).status).toBe(401);
    expect((await direct({ [PEOPLE_HEADER]: peopleHeader(crypto.randomBytes(32), wanted) })).status).toBe(401);
    // A real signature on another list (one that was seen on its way, say) doesn't carry this one.
    const everyone = JSON.stringify({ users: peopleOf(repos.users.list()) });
    expect((await direct({ [PEOPLE_HEADER]: peopleHeader(secret(), everyone) })).status).toBe(401);
    // Nor through a proxy, nor an empty one, even signed by Relay's own secret.
    expect((await direct({ [PEOPLE_HEADER]: good(), 'x-forwarded-for': '127.0.0.1' })).status).toBe(401);
    const empty = JSON.stringify({ users: [] });
    expect((await direct({ [PEOPLE_HEADER]: peopleHeader(secret(), empty) }, empty)).status).toBe(422);
    // A list Relay did send, sent again: once only.
    const once = { [PEOPLE_HEADER]: peopleHeader(secret(), everyone) };
    expect((await direct(once, everyone)).status).toBe(200);
    expect((await direct(once, everyone)).status).toBe(401);

    // Nothing moved: the owner is the owner, lee an operator, nobody was turned off by any of it.
    const now = await accounts();
    expect(now.find((u) => u.username === 'juan')).toMatchObject({ role: 'owner' });
    expect(now.find((u) => u.username === 'lee')).toMatchObject({ role: 'operator' });
    expect(now.filter((u) => u.disabled && u.username !== 'alex')).toEqual([]);
    expect((await studioApi(owner, 'GET', '/api/v1/users')).status).toBe(200);
  });

  it('right after Overlay was down at the moment of removal, and after Relay was (a change it never told)', async () => {
    const kim = person('kim', 'operator');
    const max = person('max', 'admin');
    for (const who of [kim, max]) expect((await studioApi(who, 'GET', '/api/v1/auth/session')).status).toBe(200);
    const kimToken = await overlayToken(kim, 'deck', ['overlays:read']);
    const maxToken = await overlayToken(max, 'bot', ['overlays:read', 'connections:read']);

    // Overlay dies; while it is down kim is removed in Relay. The request is answered as always.
    const { pid, restarts } = studio.status();
    process.kill(pid!, 'SIGKILL');
    await waitFor(() => studio.status().state !== 'running', 10_000, 'Relay to notice');
    const removed = await relayApi(owner, 'DELETE', `/api/users/${kim.id}`);
    expect(removed.status, removed.body).toBe(200);
    await waitFor(() => studio.status().restarts > restarts && studio.status().state === 'running', 30_000, 'Overlay to run again');
    // Told as it became ready: the token is refused from the start of this run of Overlay.
    await until(async () => (await withToken(kimToken))[1] === 401, 'the token of the user removed meanwhile to stop', 5000);
    expect(await account('kim')).toMatchObject({ disabled: true });
    expect(await withToken(maxToken)).toEqual([200, 200]);

    // Changes Relay never told (it stopped before it could, or its database was put back): a user
    // made an operator, another removed, past the routes. Nothing is sent, so nothing follows yet…
    const pat = person('pat', 'operator');
    expect((await studioApi(pat, 'GET', '/api/v1/auth/session')).status).toBe(200);
    const patToken = await overlayToken(pat, 'wall', ['overlays:read']);
    repos.users.update(max.id, { role: 'operator' });
    repos.authSessions.deleteForUser(pat.id);
    repos.users.delete(pat.id);
    await new Promise((r) => setTimeout(r, 300));
    expect([await withToken(maxToken, '/api/v1/connections'), await withToken(patToken)]).toEqual([[200, 200], [200, 200]]);
    // …until the Studio next becomes ready, as it does whenever Relay starts: the whole list again.
    const second = studio.status();
    process.kill(second.pid!, 'SIGKILL');
    await waitFor(() => studio.status().restarts > second.restarts && studio.status().state === 'running', 30_000, 'Overlay to run once more');
    await until(async () => (await withToken(patToken))[1] === 401, 'the token of the user removed past the routes to stop', 5000);
    expect(await withToken(maxToken, '/api/v1/connections')).toEqual([403, 403]);
    expect(await account('pat')).toMatchObject({ disabled: true });
    expect(await account('max')).toMatchObject({ role: 'operator' });
    expect((await account('max'))!.disabled).toBeUndefined();

    // The owner was never touched by any of it, and neither the secret nor a signed header is in the log.
    expect(await account('juan')).toMatchObject({ role: 'owner' });
    const log = logLines.join('\n');
    expect(log).not.toContain(secret().toString('hex'));
    expect(log).not.toMatch(/p1\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{43}/);
    expect(log).not.toMatch(/skp_pat_[A-Za-z0-9]{8}/);
    expect(log).toMatch(/accounts brought up to date with Relay Pro's users/);
  });
});
