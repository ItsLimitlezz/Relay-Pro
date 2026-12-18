// The Recordings page's routes (Relay Max, item V): Relay as main() builds it, listening on a real
// port, with the real stand-in CTD OBS (relay/tools/ctd-obs-stub) as its supervised child. The
// stand-in keeps real files in its recordings folder and follows the engine's rules for them.
// What is proved here:
// - signed-in people list and download; only an admin deletes; every delete is audited;
// - a recording is a plain file name: anything else is 404 before the engine is asked;
// - a download is the file's own bytes, whole or one byte range, and is NOT read into memory:
//   a file of gigabytes goes through with Relay's memory flat, and a reader that goes away ends it;
// - a file still being recorded can be neither downloaded nor deleted.
// Not on Windows (the launcher is a shell script).

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CSRF_HEADER, SESSION_COOKIE } from '../../../../shared/api.js';
import { isRecordingName, readRecordings, RECORDINGS_LOW_FREE_BYTES, recordingsLowSpace, type RecordingsResponse } from '../../../../shared/recordings.js';
import type { Role } from '../../../../shared/types.js';
import { loadConfig } from '../../config.js';
import { closeAppDatabase, createServices } from '../../main.js';
import type { AppServices } from '../../services.js';
import { obsOf, type Obs } from '../../studio/obs.js';
import { freePort, waitFor } from '../../studio/test-helpers.js';
import { buildApp } from '../app.js';
import { attachmentHeader, enginePath } from './system-recordings.js';

const STUB = fileURLToPath(new URL('../../../../tools/ctd-obs-stub/ctd-obs-stub.mjs', import.meta.url));
const GIB = 1024 ** 3;

describe('a recording is a plain file name', () => {
  it('takes names with spaces, dots and other alphabets; refuses paths, parents and control characters', () => {
    for (const ok of ['show.mkv', '2026-12-18 04-00-00.mkv', 'Señal principal #1 (final).mp4', '..mkv', 'a..b.mkv', '%2e%2e.mkv']) expect(isRecordingName(ok), ok).toBe(true);
    for (const bad of ['', '.', '..', '../x.mkv', 'a/b.mkv', 'a\\b.mkv', '/etc/passwd', 'x\u0000.mkv', 'x\n.mkv', 'x'.repeat(256), null, 5, undefined]) expect(isRecordingName(bad), String(bad)).toBe(false);
    // The engine's path for it is the name as ONE path segment, so a name can never climb out of it.
    expect(enginePath('Señal #1 50%.mkv')).toBe('/api/recordings/Se%C3%B1al%20%231%2050%25.mkv');
    expect(enginePath('..mkv')).toBe('/api/recordings/..mkv');
  });

  it('the saved file\'s name is one a browser takes: plain ASCII, and the real name with \' ( ) * encoded', () => {
    expect(attachmentHeader('show.mkv')).toBe('attachment; filename="show.mkv"; filename*=UTF-8\'\'show.mkv');
    expect(attachmentHeader('Señal principal #1 (final).mkv')).toBe('attachment; filename="Se_al principal #1 (final).mkv"; filename*=UTF-8\'\'Se%C3%B1al%20principal%20%231%20%28final%29.mkv');
    expect(attachmentHeader('it\'s "live" 100% *new*.mp4')).toBe('attachment; filename="it\'s _live_ 100_ *new*.mp4"; filename*=UTF-8\'\'it%27s%20%22live%22%20100%25%20%2Anew%2A.mp4');
    // Nothing in a name can end the header or start another one.
    expect(attachmentHeader('a\r\nSet-Cookie: x=1.mkv')).not.toMatch(/[\r\n]/);
  });

  it('the engine\'s list is read field by field: only named files with a size get through', () => {
    const read = readRecordings({
      recordings: [
        { name: 'a.mkv', size: 10, duration: 1.5, created: '2026-12-18T04:00:00.000Z', recording: false, path: '/data/obs/recordings/a.mkv' },
        { name: '../b.mkv', size: 10 },
        { name: 'c.mkv' },
        { name: 'd.mkv', size: 0, duration: -1, created: 'yesterday', recording: 'yes' },
        'e.mkv',
      ],
      freeBytes: 5 * GIB,
      totalBytes: 'lots',
      dir: '/data/obs/recordings',
    });
    expect(read).toEqual({
      recordings: [
        { name: 'a.mkv', size: 10, duration: 1.5, created: '2026-12-18T04:00:00.000Z', recording: false },
        { name: 'd.mkv', size: 0, duration: null, created: '', recording: false },
      ],
      freeBytes: 5 * GIB,
      totalBytes: null,
    });
    expect(readRecordings({ recordings: 'none' })).toBeNull();
    expect(readRecordings(null)).toBeNull();
  });

  it('low space: under 8 GiB free; unknown free space is no warning', () => {
    expect(RECORDINGS_LOW_FREE_BYTES).toBe(8 * GIB);
    expect(recordingsLowSpace(8 * GIB - 1)).toBe(true);
    expect(recordingsLowSpace(8 * GIB)).toBe(false);
    expect(recordingsLowSpace(0)).toBe(true);
    expect(recordingsLowSpace(null)).toBe(false);
  });
});

describe.skipIf(process.platform === 'win32')('the Recordings page\'s routes', () => {
  let dir: string;
  let services: AppServices;
  let app: FastifyInstance;
  let obs: Obs;
  let base: string;
  let port: number;
  let stubPort: number;
  let n = 0;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-recordings-'));
    const launcher = path.join(dir, 'ctd-obs-server');
    fs.writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${STUB}" "$@"\n`, { mode: 0o755 });
    stubPort = await freePort();
    vi.stubEnv('STUDIO', 'off');
    vi.stubEnv('RELAY_PRO_OBS', '');
    vi.stubEnv('RELAY_PRO_OBS_CMD', launcher);
    vi.stubEnv('RELAY_PRO_OBS_WEB_PORT', String(stubPort));
    vi.stubEnv('RELAY_PRO_OBS_WS_PORT', String(await freePort()));
    services = await createServices(loadConfig({ DATA_DIR: path.join(dir, 'data'), TLS_MODE: 'off', LOG_LEVEL: 'fatal', RELAY_EDITION: 'max' }));
    app = await buildApp(services, null);
    base = await app.listen({ host: '127.0.0.1', port: 0 });
    port = Number(new URL(base).port);
    obs = obsOf(services)!;
    obs.start();
    await waitFor(() => obs.status().state === 'running' && obs.status().health?.ok === true, 30_000, 'the stand-in CTD OBS to run and answer');
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await obs?.stop();
    await app?.close();
    await services?.orchestrators.shutdown();
    if (services) closeAppDatabase(services);
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  function login(role: Role) {
    const user = services.repos.users.create({ username: `${role}-${n++}`, passwordHash: 'x', role });
    const { record, token } = services.repos.authSessions.create(user.id, { ip: null, userAgent: null });
    return { cookie: `${SESSION_COOKIE}=${token}`, [CSRF_HEADER]: record.csrfToken };
  }
  const stub = (p: string, body: unknown) => fetch(`http://127.0.0.1:${stubPort}/__stub/${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const file = (name: string) => `/api/system/recordings/${encodeURIComponent(name)}`;
  const list = async (headers: Record<string, string>) => (await app.inject({ method: 'GET', url: '/api/system/recordings', headers })).json<RecordingsResponse>();
  /** A real request over the socket, so the answer arrives as a stream. */
  const get = (url: string, headers: Record<string, string>) =>
    new Promise<http.IncomingMessage>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: url, headers, agent: false }, resolve).on('error', reject);
    });
  const read = async (res: http.IncomingMessage): Promise<Buffer> => {
    const chunks: Buffer[] = [];
    for await (const c of res as AsyncIterable<Buffer>) chunks.push(c);
    return Buffer.concat(chunks);
  };
  /** What the stand-in writes with `pattern: true`: every 4 bytes say their own offset. */
  const pattern = (start: number, length: number) => {
    const whole = Buffer.alloc(start + length + 4);
    for (let i = 0; i + 4 <= whole.length; i += 4) whole.writeUInt32BE(i, i);
    return whole.subarray(start, start + length);
  };

  it('signed-in people list them, newest first, with the disk\'s free space; nobody signed out does', async () => {
    await stub('recording', { name: 'older.mkv', size: 4096, duration: 12.5, ageMs: 3_600_000 });
    await stub('recording', { name: 'Señal principal #1 (final).mp4', size: 8192, duration: 3600, ageMs: 120_000 });
    expect((await app.inject({ method: 'GET', url: '/api/system/recordings' })).statusCode).toBe(401);
    const res = await app.inject({ method: 'GET', url: '/api/system/recordings', headers: login('operator') });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.json<RecordingsResponse>();
    expect(body.recordings.map((r) => [r.name, r.size, r.duration, r.recording])).toEqual([
      ['Señal principal #1 (final).mp4', 8192, 3600, false],
      ['older.mkv', 4096, 12.5, false],
    ]);
    for (const r of body.recordings) expect(r.created).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(body.freeBytes).toBeGreaterThan(0);
    expect(body.totalBytes).toBeGreaterThanOrEqual(body.freeBytes ?? 0);
    // Nothing of where the files are: names only.
    expect(JSON.stringify(body)).not.toContain(dir);
    expect(JSON.stringify(body)).not.toMatch(/recordings\//);
    await stub('recording', { freeBytes: 2 * GIB });
    expect((await list(login('admin'))).freeBytes).toBe(2 * GIB);
    await stub('recording', { freeBytes: null });
  });

  it('a download is the file\'s own bytes, with its name and size; a name with spaces and other alphabets works', async () => {
    await stub('recording', { name: 'bytes ñ 50%.mkv', size: 100_000, pattern: true });
    expect((await get(file('bytes ñ 50%.mkv'), {})).statusCode).toBe(401);
    const res = await get(file('bytes ñ 50%.mkv'), login('operator'));
    expect(res.statusCode).toBe(200);
    expect(res.headers).toMatchObject({
      'content-type': 'video/x-matroska',
      'content-length': '100000',
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-disposition': 'attachment; filename="bytes _ 50_.mkv"; filename*=UTF-8\'\'bytes%20%C3%B1%2050%25.mkv',
    });
    expect((await read(res)).equals(pattern(0, 100_000))).toBe(true);
  });

  it('one byte range resumes a download; a range past the end is 416; several ranges get the whole file', async () => {
    const admin = login('admin');
    const part = await get(file('bytes ñ 50%.mkv'), { ...admin, range: 'bytes=1000-1999' });
    expect(part.statusCode).toBe(206);
    expect(part.headers['content-range']).toBe('bytes 1000-1999/100000');
    expect(part.headers['content-length']).toBe('1000');
    expect((await read(part)).equals(pattern(1000, 1000))).toBe(true);
    const rest = await get(file('bytes ñ 50%.mkv'), { ...admin, range: 'bytes=99000-' });
    expect(rest.headers['content-range']).toBe('bytes 99000-99999/100000');
    expect((await read(rest)).equals(pattern(99_000, 1000))).toBe(true);
    const tail = await get(file('bytes ñ 50%.mkv'), { ...admin, range: 'bytes=-400' });
    expect((await read(tail)).equals(pattern(99_600, 400))).toBe(true);
    const past = await get(file('bytes ñ 50%.mkv'), { ...admin, range: 'bytes=100000-' });
    expect(past.statusCode).toBe(416);
    expect(JSON.parse((await read(past)).toString())).toEqual({ error: 'That part of the file does not exist.', code: 'range' });
    for (const odd of ['bytes=0-1,5-6', 'pages=1-2', 'bytes=abc']) {
      const whole = await get(file('bytes ñ 50%.mkv'), { ...admin, range: odd });
      expect([odd, whole.statusCode, whole.headers['content-length']]).toEqual([odd, 200, '100000']);
      whole.destroy();
    }
  });

  it('a download is not read into memory: gigabytes go through with Relay\'s memory flat, and a reader that leaves ends it', async () => {
    // 3 GiB that cost no disk (a sparse file). If Relay read the answer before sending it, this
    // would need 3 GiB of memory and more than the call's own time limit.
    await stub('recording', { name: 'long show.mkv', size: 3 * GIB });
    global.gc?.();
    const before = process.memoryUsage().rss;
    const res = await get(file('long show.mkv'), login('admin'));
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-length']).toBe(String(3 * GIB));
    // Read 512 MiB of it, slowly enough to be a real reader, then walk away.
    let got = 0;
    let peak = before;
    for await (const chunk of res as AsyncIterable<Buffer>) {
      got += chunk.length;
      if (got % (64 * 1024 * 1024) < chunk.length) peak = Math.max(peak, process.memoryUsage().rss);
      if (got >= 512 * 1024 * 1024) break;
    }
    res.destroy();
    expect(got).toBeGreaterThanOrEqual(512 * 1024 * 1024);
    // 512 MiB went through; Relay (and this test in the same process) grew by far less than that.
    expect(peak - before).toBeLessThan(200 * 1024 * 1024);
    // The reader left: Relay still answers at once (nothing is left reading the other 2.5 GiB for it).
    const again = await app.inject({ method: 'GET', url: '/api/system/recordings', headers: login('admin') });
    expect(again.statusCode).toBe(200);
  }, 120_000);

  it('what is not a recording\'s name is 404, and so is a file that is not there', async () => {
    const admin = login('admin');
    for (const url of ['/api/system/recordings/..', '/api/system/recordings/..%2Folder.mkv', '/api/system/recordings/a%5Cb.mkv', '/api/system/recordings/%00.mkv', '/api/system/recordings/a/older.mkv', `/api/system/recordings/${'x'.repeat(300)}.mkv`, file('nothing here.mkv'), file('notes.txt')]) {
      const res = await app.inject({ method: 'GET', url, headers: admin });
      expect([url.slice(0, 60), res.statusCode]).toEqual([url.slice(0, 60), 404]);
      const del = await app.inject({ method: 'DELETE', url, headers: admin });
      expect([url.slice(0, 60), del.statusCode]).toEqual([url.slice(0, 60), 404]);
    }
    // An address that is not even well-formed is refused before any of this (400), not passed on.
    expect((await app.inject({ method: 'GET', url: '/api/system/recordings/%E0%A4%A.mkv', headers: admin })).statusCode).toBe(400);
    // A file outside the folder stays where it is, whatever is asked.
    fs.writeFileSync(path.join(dir, 'data', 'obs', 'outside.mkv'), 'x');
    expect((await app.inject({ method: 'DELETE', url: '/api/system/recordings/..%2Foutside.mkv', headers: admin })).statusCode).toBe(404);
    expect(fs.existsSync(path.join(dir, 'data', 'obs', 'outside.mkv'))).toBe(true);
    // A long name is a name: 200 characters download as any other.
    const long = `${'long name '.repeat(19)}.mkv`;
    await stub('recording', { name: long, size: 10 });
    const res = await app.inject({ method: 'GET', url: file(long), headers: admin });
    expect([res.statusCode, res.headers['content-length']]).toEqual([200, '10']);
  });

  it('only an admin deletes; it is gone from the list and in the audit log by its name', async () => {
    expect((await app.inject({ method: 'DELETE', url: file('older.mkv') })).statusCode).toBe(401);
    const refused = await app.inject({ method: 'DELETE', url: file('older.mkv'), headers: login('operator') });
    expect(refused.statusCode).toBe(403);
    expect((await list(login('operator'))).recordings.map((r) => r.name)).toContain('older.mkv');
    const admin = login('admin');
    const res = await app.inject({ method: 'DELETE', url: file('older.mkv'), headers: admin });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ deleted: true });
    expect((await list(admin)).recordings.map((r) => r.name)).not.toContain('older.mkv');
    expect((await app.inject({ method: 'DELETE', url: file('older.mkv'), headers: admin })).statusCode).toBe(404);
    const entry = services.repos.audit.list({ limit: 5 }).find((e) => e.action === 'obs.recording.delete');
    expect(entry?.detail).toBe('older.mkv');
  });

  it('a file still being recorded is marked, and can be neither downloaded nor deleted until it is stopped', async () => {
    const admin = login('admin');
    await stub('recording', { name: 'in progress.mkv', size: 2048, ageMs: 0 }); // written just now
    const marked = (await list(admin)).recordings.find((r) => r.name === 'in progress.mkv');
    expect(marked).toMatchObject({ recording: true, duration: null });
    const down = await app.inject({ method: 'GET', url: file('in progress.mkv'), headers: admin });
    expect(down.statusCode).toBe(409);
    expect(down.json()).toEqual({ error: 'This recording is still being recorded. Stop it first.', code: 'obs_recording_busy' });
    const del = await app.inject({ method: 'DELETE', url: file('in progress.mkv'), headers: admin });
    expect(del.statusCode).toBe(409);
    expect(del.json()).toMatchObject({ code: 'obs_recording_busy' });
    expect((await list(admin)).recordings.map((r) => r.name)).toContain('in progress.mkv');
  });

  it('what Record records is in the list once it is stopped', async () => {
    const operator = login('operator');
    const record = (action: string) => app.inject({ method: 'POST', url: '/api/system/record', headers: operator, payload: { action } });
    expect((await record('start')).statusCode).toBe(200);
    const stopped = (await record('stop')).json<{ record: { lastFile?: string } }>();
    const name = stopped.record.lastFile!;
    expect(name).toMatch(/^stub-\d+\.mkv$/);
    expect((await list(operator)).recordings.map((r) => r.name)).toContain(name);
  });

  it('video not running: says so in words, for the list, a download and a delete', async () => {
    const admin = login('admin');
    await obs.stopNow();
    for (const [method, url] of [['GET', '/api/system/recordings'], ['GET', file('long show.mkv')], ['DELETE', file('long show.mkv')]] as const) {
      const res = await app.inject({ method, url, headers: admin });
      expect([method, url, res.statusCode, res.json()]).toEqual([method, url, 503, { error: 'Video is not running.', code: 'obs_unavailable' }]);
    }
  }, 60_000);
});

describe('Relay Pro', () => {
  it('has no recordings: the addresses answer 404', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-recordings-pro-'));
    vi.stubEnv('STUDIO', 'off');
    const services = await createServices(loadConfig({ DATA_DIR: dir, TLS_MODE: 'off', LOG_LEVEL: 'fatal' }));
    const app = await buildApp(services, null);
    try {
      const user = services.repos.users.create({ username: 'admin-pro', passwordHash: 'x', role: 'admin' });
      const { record, token } = services.repos.authSessions.create(user.id, { ip: null, userAgent: null });
      const headers = { cookie: `${SESSION_COOKIE}=${token}`, [CSRF_HEADER]: record.csrfToken };
      for (const [method, url] of [['GET', '/api/system/recordings'], ['GET', '/api/system/recordings/a.mkv'], ['DELETE', '/api/system/recordings/a.mkv']] as const) {
        expect([method, url, (await app.inject({ method, url, headers })).statusCode]).toEqual([method, url, 404]);
      }
    } finally {
      vi.unstubAllEnvs();
      await app.close();
      await services.orchestrators.shutdown();
      closeAppDatabase(services);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
