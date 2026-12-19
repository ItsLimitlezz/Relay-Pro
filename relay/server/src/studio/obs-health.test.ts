// Reading CTD OBS's /healthz (obs-health.ts) against a real listener on loopback that misbehaves in
// every way a child can: the contract's two answers (200 and 503) are both reports; anything
// malformed is a report that says "unknown"; a hang, an answer that never ends, an answer that
// drips in and an oversized one all end within the time limit, with the socket closed and nothing
// thrown. Then the supervisor's side (obs.ts): one read at a time, and a 503 report on the status.

import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { silentLog } from '../api/test-helpers.js';
import { fetchObsHealth, MAX_BODY, parseObsHealth, probeObsHealth } from './obs-health.js';
import { createObs } from './obs.js';
import { freePort, waitFor } from './test-helpers.js';

const servers: http.Server[] = [];
const sockets = new Set<Socket>();
afterEach(async () => {
  for (const s of sockets) s.destroy();
  sockets.clear();
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

/** A loopback server with this handler; resolves with its port. Its open sockets are counted in `sockets`. */
async function serve(handler: http.RequestListener): Promise<number> {
  const server = http.createServer(handler);
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return (server.address() as AddressInfo).port;
}

const GOOD = { ok: true, obs: 'running', outputs: { landscape: 'live', vertical: 'off' }, fps: 30, cpu: 3.2, skippedFrames: 0 };
const timed = async <T>(p: Promise<T>): Promise<{ value: T; ms: number }> => {
  const t0 = Date.now();
  const value = await p;
  return { value, ms: Date.now() - t0 };
};

describe('CTD OBS /healthz: the read', () => {
  it('200 is a report', async () => {
    const port = await serve((_req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...GOOD, token: 'never kept' })));
    const probe = await probeObsHealth(port, { now: () => 0 });
    expect(probe).toEqual({ status: 200, health: { ...GOOD, at: '1970-01-01T00:00:00.000Z' } });
    expect(JSON.stringify(probe)).not.toContain('never kept');
  });

  it('503 is a report too: the one that says what is wrong', async () => {
    const bad = { ok: false, obs: 'crashed', outputs: { landscape: 'error', vertical: 'error' }, fps: 0, cpu: 0, skippedFrames: 12 };
    const port = await serve((_req, res) => res.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify(bad)));
    expect(await probeObsHealth(port, { now: () => 0 })).toEqual({ status: 503, health: { ...bad, at: '1970-01-01T00:00:00.000Z' } });
    expect(await fetchObsHealth(port)).toMatchObject({ ok: false, obs: 'crashed' });
  });

  it('a malformed answer is "unknown", never ok and never a throw', async () => {
    const unknown = { ok: false, obs: 'unknown', outputs: { landscape: null, vertical: null }, fps: null, cpu: null, skippedFrames: null, at: 'T' };
    for (const body of [null, undefined, 'ok', 42, [], [GOOD], { obs: 'exploded' }, { ok: 'true', obs: 7, outputs: 'live', fps: '30' }]) expect(parseObsHealth(body, 'T'), JSON.stringify(body)).toEqual(unknown);
    // Part of it malformed: what can be read is kept, the rest is unknown.
    expect(parseObsHealth({ ok: true, obs: 'paused', outputs: { landscape: 'live', vertical: { nested: 1 } }, fps: 30 }, 'T')).toEqual({ ...unknown, ok: true, outputs: { landscape: 'live', vertical: null }, fps: 30 });

    for (const text of ['ok', '', '{"ok": tru', '<html>busy</html>', '[]', 'null', '"running"']) {
      const port = await serve((_req, res) => res.writeHead(200).end(text));
      const probe = await probeObsHealth(port);
      expect(probe.status, text).toBe(200);
      expect(probe.health, text).toMatchObject({ ok: false, obs: 'unknown', outputs: { landscape: null, vertical: null }, fps: null });
    }
  });

  it('renderer: "software" or "gpu" and its name are taken only when CTD OBS reports them, and only in that form', () => {
    const base = { ok: true, obs: 'running', outputs: { landscape: 'live', vertical: 'live' }, fps: 30, cpu: 80, skippedFrames: 0 };
    expect(parseObsHealth({ ...base, renderer: 'software', rendererName: 'llvmpipe (LLVM 19.1.7, 256 bits)' }, 'T')).toMatchObject({ renderer: 'software', rendererName: 'llvmpipe (LLVM 19.1.7, 256 bits)' });
    expect(parseObsHealth({ ...base, renderer: 'gpu' }, 'T')).toMatchObject({ renderer: 'gpu' });
    // Not reported: not there at all (unknown, the card shows nothing).
    const plain = parseObsHealth(base, 'T');
    expect('renderer' in plain).toBe(false);
    expect('rendererName' in plain).toBe(false);
    for (const bad of [{ renderer: 'Software' }, { renderer: true }, { renderer: 'cpu' }, { rendererName: 'x'.repeat(121) }, { rendererName: 'two\nlines' }, { rendererName: 7 }, { rendererName: '' }]) {
      const got = parseObsHealth({ ...base, ...bad }, 'T');
      expect('renderer' in got || 'rendererName' in got, JSON.stringify(bad).slice(0, 40)).toBe(false);
    }
  });

  it('verticalCanvas: taken only as true or false; absent on an older build (which means on); "off" is a word an output may report', () => {
    const base = { ok: true, obs: 'running', outputs: { landscape: 'live', vertical: 'off' }, fps: 30, cpu: 40, skippedFrames: 0 };
    expect(parseObsHealth({ ...base, renderer: 'software', verticalCanvas: false }, 'T')).toMatchObject({ ok: true, verticalCanvas: false, outputs: { landscape: 'live', vertical: 'off' } });
    expect(parseObsHealth({ ...base, verticalCanvas: true }, 'T')).toMatchObject({ verticalCanvas: true });
    expect('verticalCanvas' in parseObsHealth(base, 'T')).toBe(false);
    for (const bad of ['false', 0, 1, null, 'off', {}]) expect('verticalCanvas' in parseObsHealth({ ...base, verticalCanvas: bad }, 'T'), String(bad)).toBe(false);
  });

  it('fpsTarget: the rate CTD OBS is set to send, taken only as a positive number; absent on an older build', () => {
    const base = { ok: true, obs: 'running', outputs: { landscape: 'live', vertical: 'off' }, fps: 26.31, cpu: 80, skippedFrames: 0 };
    expect(parseObsHealth({ ...base, fpsTarget: 30 }, 'T')).toMatchObject({ fps: 26.31, fpsTarget: 30 });
    expect(parseObsHealth({ ...base, fpsTarget: 29.97 }, 'T')).toMatchObject({ fpsTarget: 29.97 });
    expect('fpsTarget' in parseObsHealth(base, 'T')).toBe(false);
    for (const bad of ['30', 0, -30, 1001, null, Number.NaN, Number.POSITIVE_INFINITY, true]) expect('fpsTarget' in parseObsHealth({ ...base, fpsTarget: bad }, 'T'), String(bad)).toBe(false);
  });

  it('another status is no report', async () => {
    for (const status of [204, 301, 401, 404, 500]) {
      const port = await serve((_req, res) => res.writeHead(status, { location: 'http://192.0.2.1/' }).end(JSON.stringify(GOOD)));
      expect(await probeObsHealth(port)).toEqual({ status, health: null });
      expect(await fetchObsHealth(port)).toBeNull();
    }
  });

  it('nothing listening: no answer, no throw', async () => {
    expect(await probeObsHealth(await freePort(), { timeoutMs: 500 })).toEqual({ status: null, health: null });
  });

  it('a hang (the request is never answered) ends at the time limit, and the socket is closed', async () => {
    const port = await serve(() => {});
    const { value, ms } = await timed(probeObsHealth(port, { timeoutMs: 200 }));
    expect(value).toEqual({ status: null, health: null });
    expect(ms).toBeLessThan(1500);
    await waitFor(() => sockets.size === 0, 2000, 'the socket to close');
  });

  it('headers, then silence: ends at the time limit', async () => {
    const port = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"ok":');
    });
    const { value, ms } = await timed(probeObsHealth(port, { timeoutMs: 200 }));
    expect(value).toEqual({ status: null, health: null });
    expect(ms).toBeLessThan(1500);
    await waitFor(() => sockets.size === 0, 2000, 'the socket to close');
  });

  it('an answer that drips in without end never holds the read open (the limit is on the whole read, not its idle time)', async () => {
    const timers: NodeJS.Timeout[] = [];
    const port = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      timers.push(setInterval(() => res.write(' '), 20));
    });
    try {
      const { value, ms } = await timed(probeObsHealth(port, { timeoutMs: 300 }));
      expect(value).toEqual({ status: null, health: null });
      expect(ms).toBeLessThan(1500);
      await waitFor(() => sockets.size === 0, 2000, 'the socket to close');
    } finally {
      timers.forEach((t) => clearInterval(t));
    }
  });

  it('an endless answer is cut at 64 KiB: malformed, so "unknown"; no more of it is read', async () => {
    let written = 0;
    const timers: NodeJS.Timeout[] = [];
    const port = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      const chunk = Buffer.alloc(16 * 1024, 0x20);
      timers.push(
        setInterval(() => {
          if (res.destroyed) return;
          written += chunk.length;
          res.write(chunk);
        }, 1),
      );
    });
    try {
      const { value, ms } = await timed(probeObsHealth(port, { timeoutMs: 2000 }));
      expect(value.status).toBe(200);
      expect(value.health).toMatchObject({ ok: false, obs: 'unknown' });
      expect(ms).toBeLessThan(1900); // cut by size, not by the time limit
      await waitFor(() => sockets.size === 0, 2000, 'the socket to close');
      const afterClose = written;
      await new Promise((r) => setTimeout(r, 100));
      expect(written).toBe(afterClose); // the child's side is closed: nothing more is sent, nothing more is kept
      expect(afterClose).toBeLessThan(MAX_BODY * 64);
    } finally {
      timers.forEach((t) => clearInterval(t));
    }
  });

  it('a non-report status with an endless body: answered at once, the socket closed', async () => {
    const timers: NodeJS.Timeout[] = [];
    const port = await serve((_req, res) => {
      res.writeHead(500);
      timers.push(setInterval(() => !res.destroyed && res.write('x'.repeat(1024)), 5));
    });
    try {
      const { value, ms } = await timed(probeObsHealth(port, { timeoutMs: 2000 }));
      expect(value).toEqual({ status: 500, health: null });
      expect(ms).toBeLessThan(1000);
      await waitFor(() => sockets.size === 0, 2000, 'the socket to close');
    } finally {
      timers.forEach((t) => clearInterval(t));
    }
  });

  it('a connection reset mid-answer: no answer, no throw', async () => {
    const port = await serve((req, res) => {
      res.writeHead(200, { 'content-length': '100' });
      res.write('{"ok":true');
      setTimeout(() => req.socket.destroy(), 20);
    });
    expect(await probeObsHealth(port, { timeoutMs: 1000 })).toEqual({ status: null, health: null });
  });
});

describe('CTD OBS /healthz: on the status (obs.ts)', () => {
  /** CTD OBS switched on with a child process that does nothing; its /healthz is the test's own server. */
  async function supervised(handler: http.RequestListener) {
    const port = await serve(handler);
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-obs-health-'));
    const obs = createObs({
      config: { dataDir, logLevel: 'info' },
      log: silentLog,
      env: { RELAY_PRO_OBS: '1', RELAY_PRO_OBS_WEB_PORT: String(port) },
      healthIntervalMs: 20,
      supervisor: {
        command: process.execPath,
        readyIntervalMs: 10,
        spawn: () => {
          const child = Object.assign(new EventEmitter(), { pid: 81_000, stdout: new PassThrough(), stderr: new PassThrough() });
          Object.assign(child, { kill: () => (setImmediate(() => child.emit('exit', 0, null)), true) });
          return child as unknown as ChildProcess;
        },
      },
    });
    return {
      obs,
      async close() {
        await obs.stop();
        fs.rmSync(dataDir, { recursive: true, force: true });
      },
    };
  }

  it('a 503 report is on the status while it starts; it is running only once /healthz answers 200; a later 503 stays a report', async () => {
    let answer: { status: number; body: unknown } = { status: 503, body: { ok: false, obs: 'starting', outputs: { landscape: 'off', vertical: 'off' }, fps: 0, cpu: 0, skippedFrames: 0 } };
    const t = await supervised((_req, res) => res.writeHead(answer.status, { 'content-type': 'application/json' }).end(JSON.stringify(answer.body)));
    try {
      t.obs.start();
      await waitFor(() => t.obs.status().health !== null, 5000, 'the first report');
      expect(t.obs.status()).toMatchObject({ state: 'starting', health: { ok: false, obs: 'starting', outputs: { landscape: 'off', vertical: 'off' } } });
      await new Promise((r) => setTimeout(r, 100));
      expect(t.obs.status().state).toBe('starting'); // a 503 is not "up"

      answer = { status: 200, body: GOOD };
      await waitFor(() => t.obs.status().state === 'running', 5000, 'running');
      await waitFor(() => t.obs.status().health?.ok === true, 2000, 'the ok report');

      // Unhealthy while it runs: the process is still there, and the status says what is wrong.
      answer = { status: 503, body: { ok: false, obs: 'running', outputs: { landscape: 'error', vertical: 'live' }, fps: 9, cpu: 98.5, skippedFrames: 70 } };
      await waitFor(() => t.obs.status().health?.ok === false, 2000, 'the 503 report');
      expect(t.obs.status()).toMatchObject({ state: 'running', problem: null, health: { ok: false, obs: 'running', outputs: { landscape: 'error', vertical: 'live' }, fps: 9, cpu: 98.5, skippedFrames: 70 } });
      expect(t.obs.apiStatus().health).toMatchObject({ ok: false, outputs: { landscape: 'error' } });

      // Rubbish with a 200: a report that says "unknown", never ok.
      answer = { status: 200, body: 'ok' };
      await waitFor(() => t.obs.status().health?.obs === 'unknown', 2000, 'the unknown report');
      expect(t.obs.status()).toMatchObject({ state: 'running', health: { ok: false, obs: 'unknown', fps: null } });
    } finally {
      await t.close();
    }
  });

  it('a child that stops answering is asked by one request at a time, and its health goes away', async () => {
    let hang = false;
    let open = 0;
    let most = 0;
    let asked = 0;
    const t = await supervised((_req, res) => {
      asked++;
      if (!hang) {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(GOOD));
        return;
      }
      open++;
      most = Math.max(most, open);
      res.on('close', () => open--);
    });
    try {
      t.obs.start();
      await waitFor(() => t.obs.status().state === 'running' && t.obs.status().health?.ok === true, 5000, 'running');
      hang = true;
      const before = asked;
      // 25 reads are due in this time (every 20 ms); the first is still unanswered, so none follows it.
      await new Promise((r) => setTimeout(r, 500));
      expect(most).toBe(1);
      expect(asked - before).toBe(1);
      // The read gives up at its time limit: no health to show, and the process still counts as running.
      await waitFor(() => t.obs.status().health === null, 4000, 'health to go away');
      expect(t.obs.status()).toMatchObject({ state: 'running', problem: null });
      expect(most).toBe(1);
    } finally {
      await t.close();
    }
  });
});
