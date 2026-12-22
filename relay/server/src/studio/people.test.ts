// Relay Pro §2: Relay's users told to Overlay (people.ts). What is sent (every user as the identity
// header names them, the earliest admin the owner), when (ready, changed, the interval; one at a
// time, in order; nothing while the Studio is down or before setup), how it is signed (checked here
// by Overlay's own verifier: the joint is tested from both sides), and that a failure is logged
// once, tried again, and never thrown at whoever changed a user.

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { User } from '../../../shared/types.js';
import { createObsIdentity, createStudioIdentity, IDENTITY_HEADER, PEOPLE_HEADER, PEOPLE_PATH, type StudioIdentity } from './identity.js';
import { createStudioPeople, isRelayOnlyPath, peopleOf, type StudioPeople } from './people.js';
import { waitFor } from './test-helpers.js';

interface Verifier {
  people: {
    admit(req: unknown): { claims?: Record<string, unknown>; reason?: string };
    take(req: unknown, claims: unknown, bytes: Buffer): { people?: { at: number; users: unknown[] }; reason?: string; status?: number };
  };
  of(req: unknown): { identity?: unknown; reason?: string };
}
const overlayVerifier = async (file: string): Promise<Verifier> => {
  const mod = (await import(path.resolve(__dirname, '../../../../overlay/src/auth/relay-identity.js'))) as { createRelayIdentity: (o: { file: string }) => Verifier };
  return mod.createRelayIdentity({ file });
};

const user = (id: string, role: User['role'], createdAt: string, username = id): User => ({ id, username, role, totpEnabled: false, createdAt, lastLoginAt: null });
const JUAN = user('u-juan', 'admin', '2026-01-01', 'Juan');
const SAM = user('u-sam', 'admin', '2026-02-01', 'sam');
const ALEX = user('u-alex', 'operator', '2025-06-01', 'alex');

interface Got {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  remote: string;
}

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** A stand-in for Overlay's port: keeps what it got, answers as `answer` says. */
async function overlay(answer: (got: Got, n: number) => { status: number; body?: unknown; delayMs?: number } = () => ({ status: 200, body: { users: 0, disabled: 0, enabled: 0, updated: 0 } })): Promise<{ port: number; got: Got[] }> {
  const got: Got[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const one: Got = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks), remote: req.socket.remoteAddress ?? '' };
      got.push(one);
      const a = answer(one, got.length);
      setTimeout(() => {
        res.writeHead(a.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(a.body ?? {}));
      }, a.delayMs ?? 0);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  }));
  return { port: (server.address() as AddressInfo).port, got };
}

interface LogLine {
  level: 'info' | 'warn' | 'debug';
  obj: Record<string, unknown>;
  msg: string;
}
function memoryLog(): { lines: LogLine[]; log: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void; debug: (o: object, m: string) => void } } {
  const lines: LogLine[] = [];
  const at = (level: LogLine['level']) => (obj: object, msg: string) => void lines.push({ level, obj: obj as Record<string, unknown>, msg });
  return { lines, log: { info: at('info'), warn: at('warn'), debug: at('debug') } };
}

function identityIn(dir: string, users: () => readonly User[]): StudioIdentity {
  const identity = createStudioIdentity({ file: path.join(dir, 'relay-identity.key'), users });
  identity.ensure();
  return identity;
}

function setup(opts: { port: number; users?: User[]; running?: () => boolean; intervalMs?: number; timeoutMs?: number }): { people: StudioPeople; users: User[]; identity: StudioIdentity; file: string; lines: LogLine[] } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-people-'));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const users = opts.users ?? [ALEX, JUAN, SAM];
  const identity = identityIn(dir, () => users);
  const { lines, log } = memoryLog();
  const people = createStudioPeople({ users: () => users, identity, port: opts.port, running: opts.running ?? (() => true), log: log as never, intervalMs: opts.intervalMs ?? 60_000, timeoutMs: opts.timeoutMs });
  cleanups.push(() => people.stop());
  return { people, users, identity, file: identity.file, lines };
}

describe('peopleOf', () => {
  it('names every user as the identity header does: id, username, role, and the earliest admin the owner', () => {
    expect(peopleOf([ALEX, SAM, JUAN])).toEqual([
      { id: 'u-alex', name: 'alex', role: 'operator', owner: false },
      { id: 'u-sam', name: 'sam', role: 'admin', owner: false },
      { id: 'u-juan', name: 'Juan', role: 'admin', owner: true },
    ]);
    expect(peopleOf([])).toEqual([]);
  });
});

describe('isRelayOnlyPath', () => {
  it('is Overlay\'s /api/v1/relay/…, however the path is written, and nothing else', () => {
    for (const p of [PEOPLE_PATH, '/api/v1/relay', '/api/v1/relay/', '/api/v1/relay/people?x=1', '/api/v1/%72elay/people', '/api/v1/x/../relay/people', '/api/v1/x/%2e%2e/relay/people', '/api/%76%31/relay/anything/else', '/o/../api/v1/relay/people']) {
      expect([p, isRelayOnlyPath(p)]).toEqual([p, true]);
    }
    for (const p of ['/', '/api/v1/users', '/api/v1/overlays?next=/api/v1/relay/people', '/api/v1/relays', '/api/v2/relay/people', '/api/v1/connections/relay', '/o/api/v1/relay', '/api/v1/Relay/people', '/api/v1/relay%2Fpeople', '/api/v1/%zz']) {
      expect([p, isRelayOnlyPath(p)]).toEqual([p, false]);
    }
  });
});

describe('createStudioPeople', () => {
  it('sends the whole list, signed for this request and body: Overlay\'s own verifier takes it, once, and nothing else', async () => {
    const { port, got } = await overlay();
    const { people, identity, file } = setup({ port });
    people.ready();
    await people.settled();
    expect(got).toHaveLength(1);
    const one = got[0]!;
    expect([one.method, one.url, one.headers['content-type'], one.headers.host]).toEqual(['PUT', PEOPLE_PATH, 'application/json', `127.0.0.1:${port}`]);
    expect(JSON.parse(one.body.toString())).toEqual({ users: peopleOf([ALEX, JUAN, SAM]) });
    // Straight from Relay: nothing forwarded, nobody's cookie, token or identity.
    for (const name of ['x-forwarded-for', 'x-forwarded-proto', 'x-forwarded-host', 'forwarded', 'via', 'cookie', 'authorization', IDENTITY_HEADER]) expect([name, one.headers[name]]).toEqual([name, undefined]);

    const verifier = await overlayVerifier(file);
    const req = { method: one.method, url: one.url, headers: one.headers, socket: { remoteAddress: one.remote }, client: { ip: one.remote, proxied: false } };
    const admitted = verifier.people.admit(req);
    expect(admitted.claims).toMatchObject({ v: 1, m: 'PUT', p: PEOPLE_PATH, seq: 1 });
    // Another body under the same header; then the one that was signed; then the same again.
    expect(verifier.people.take(req, admitted.claims, Buffer.from(JSON.stringify({ users: peopleOf([JUAN]) })))).toMatchObject({ reason: 'another-body' });
    const taken = verifier.people.take(req, admitted.claims, one.body);
    expect(taken.people?.users).toEqual(peopleOf([ALEX, JUAN, SAM]));
    expect(taken.people?.at).toBe(admitted.claims!.iat);
    expect(verifier.people.take(req, admitted.claims, one.body)).toMatchObject({ reason: 'replayed' });
    // The same header is no identity, forwarded as a person's request would be or not.
    expect(verifier.of({ ...req, headers: { [IDENTITY_HEADER]: one.headers[PEOPLE_HEADER] }, client: { proxied: true } })).toMatchObject({ reason: 'malformed' });
    // An identity header Relay signs for a person is no list of users, whatever its prefix.
    const header = identity.headersFor({ user: JUAN, authSession: { id: 's' } as never, method: 'PUT' }, PEOPLE_PATH)[IDENTITY_HEADER]!;
    for (const h of [header, header.replace(/^v1\./, 'p1.')]) {
      expect(verifier.people.admit({ ...req, headers: { ...one.headers, [PEOPLE_HEADER]: h } }).reason).toMatch(/^(malformed|signature)$/);
    }
    // From another machine, or through a proxy: not Relay itself.
    const fresh = identity.headersForPeople!(one.body, { run: 'another-run-0001', seq: 1 });
    expect(verifier.people.admit({ ...req, headers: { ...one.headers, ...fresh }, socket: { remoteAddress: '192.168.1.9' } })).toMatchObject({ reason: 'not-from-relay' });
    expect(verifier.people.admit({ ...req, headers: { ...one.headers, ...fresh, 'x-forwarded-for': '127.0.0.1' } })).toMatchObject({ reason: 'not-from-relay' });
    expect(verifier.people.admit({ ...req, headers: { ...one.headers, ...fresh } }).claims).toBeTruthy();
  });

  it('a list signed with CTD OBS\'s key, or by its signer, is none', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-people-'));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const obs = createObsIdentity({ file: path.join(dir, 'obs.key'), users: () => [JUAN] });
    obs.ensure();
    expect(obs.headersForPeople!(Buffer.from('{}'), { run: 'run-0001', seq: 1 })).toEqual({});
    // Before the secret is read (the Studio never started): nothing is signed, nothing is sent.
    const { port, got } = await overlay();
    const { log } = memoryLog();
    const unready = createStudioIdentity({ file: path.join(dir, 'k'), users: () => [JUAN] });
    const people = createStudioPeople({ users: () => [JUAN], identity: unready, port, running: () => true, log: log as never, intervalMs: 60_000 });
    cleanups.push(() => people.stop());
    people.changed();
    await people.settled();
    expect(got).toHaveLength(0);
  });

  it('tells Overlay when the Studio is ready and whenever users change, each list in order; never while it is down or before setup', async () => {
    const { port, got } = await overlay();
    let running = false;
    const { people, users } = setup({ port, users: [], running: () => running });
    // Down: nothing. Up, but nobody yet (before setup): nothing.
    people.changed();
    people.ready();
    running = true;
    people.ready();
    await people.settled();
    expect(got).toHaveLength(0);

    users.push(JUAN);
    people.changed();
    await people.settled();
    users.push(ALEX);
    people.changed();
    await people.settled();
    users.splice(1, 1); // alex removed
    people.changed();
    await people.settled();
    expect(got.map((g) => (JSON.parse(g.body.toString()) as { users: { id: string }[] }).users.map((u) => u.id))).toEqual([['u-juan'], ['u-juan', 'u-alex'], ['u-juan']]);
    const claims = got.map((g) => JSON.parse(Buffer.from(String(g.headers[PEOPLE_HEADER]).split('.')[1]!, 'base64url').toString()) as { run: string; seq: number; jti: string });
    expect(claims.map((c) => c.seq)).toEqual([1, 2, 3]);
    expect(new Set(claims.map((c) => c.run)).size).toBe(1);
    expect(new Set(claims.map((c) => c.jti)).size).toBe(3);

    // The Studio restarted: told again, though nothing changed (it may have been down at a change).
    people.ready();
    await people.settled();
    expect(got).toHaveLength(4);
  });

  it('one at a time: changes made while a list is on its way go out in one more, with the users as they are then', async () => {
    const { port, got } = await overlay(() => ({ status: 200, delayMs: 60 }));
    const { people, users } = setup({ port, users: [JUAN, SAM, ALEX] });
    people.changed();
    users.pop();
    people.changed();
    users.pop();
    people.changed();
    await people.settled();
    expect(got.map((g) => (JSON.parse(g.body.toString()) as { users: unknown[] }).users.length)).toEqual([3, 1]);
  });

  it('a failure is logged once and never thrown; the list goes out again by itself, and the header is never in the log', async () => {
    let fail = true;
    const { port, got } = await overlay(() => (fail ? { status: 401, body: { detail: 'Only Relay Pro itself tells the Studio who its users are, in a request it signs.' } } : { status: 200, body: { users: 3, disabled: 1, enabled: 0, updated: 0 } }));
    const { people, lines } = setup({ port, intervalMs: 40 });
    expect(() => people.changed()).not.toThrow();
    await waitFor(() => got.length >= 3, 5000, 'the list to be sent again');
    const warnings = lines.filter((l) => l.level === 'warn');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.obj.error).toMatch(/Overlay answered 401: Only Relay Pro itself/);
    fail = false;
    await waitFor(() => lines.some((l) => l.level === 'info'), 5000, 'the list to be taken');
    expect(lines.find((l) => l.level === 'info')).toMatchObject({ msg: expect.stringMatching(/again/), obj: { changes: { disabled: 1 } } });
    people.stop();
    await people.settled();
    const text = JSON.stringify(lines);
    for (const g of got) expect(text).not.toContain(String(g.headers[PEOPLE_HEADER]).split('.')[2]);
    // Stopped: nothing more goes out.
    const sent = got.length;
    people.changed();
    await new Promise((r) => setTimeout(r, 120));
    expect(got).toHaveLength(sent);
  });

  it('nobody listening, no answer in time, users that can\'t be read: logged, never thrown', async () => {
    const closed = await overlay();
    const dead = closed.port;
    await cleanups.pop()!();
    const a = setup({ port: dead });
    expect(() => a.people.changed()).not.toThrow();
    await a.people.settled();
    expect(a.lines.filter((l) => l.level === 'warn')).toHaveLength(1);

    const slow = await overlay(() => ({ status: 200, delayMs: 2000 }));
    const b = setup({ port: slow.port, timeoutMs: 50 });
    b.people.changed();
    await b.people.settled();
    expect(b.lines.filter((l) => l.level === 'warn').map((l) => l.obj.error)).toEqual(['no answer in 50 ms']);

    const { log, lines } = memoryLog();
    const ok = await overlay();
    const people = createStudioPeople({
      users: () => {
        throw new Error('database is closed');
      },
      identity: a.identity,
      port: ok.port,
      running: () => true,
      log: log as never,
      intervalMs: 60_000,
    });
    cleanups.push(() => people.stop());
    expect(() => people.changed()).not.toThrow();
    expect(() => people.ready()).not.toThrow();
    await people.settled();
    expect(ok.got).toHaveLength(0);
    expect(lines.filter((l) => l.level === 'warn').length).toBeGreaterThan(0);
  });
});

describe('the secret', () => {
  it('signs lists with the identity secret, under another prefix', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-people-'));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const identity = identityIn(dir, () => [JUAN]);
    const secret = Buffer.from(fs.readFileSync(identity.file, 'utf8').trim(), 'hex');
    const body = Buffer.from(JSON.stringify({ users: peopleOf([JUAN]) }));
    const header = identity.headersForPeople!(body, { run: 'run-0001', seq: 7 })[PEOPLE_HEADER]!;
    const [prefix, payload, mac] = header.split('.');
    expect(prefix).toBe('p1');
    expect(mac).toBe(crypto.createHmac('sha256', secret).update(`p1.${payload}`).digest('base64url'));
    expect(mac).not.toBe(crypto.createHmac('sha256', secret).update(`v1.${payload}`).digest('base64url'));
    const claims = JSON.parse(Buffer.from(payload!, 'base64url').toString()) as Record<string, unknown>;
    expect(claims).toMatchObject({ v: 1, m: 'PUT', p: PEOPLE_PATH, run: 'run-0001', seq: 7, bh: crypto.createHash('sha256').update(body).digest('base64url') });
    expect(Number(claims.exp) - Number(claims.iat)).toBe(30_000);
  });
});
