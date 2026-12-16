import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const STUB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ctd-obs-stub.mjs');

export function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ctd-obs-stub-'));
}

/** Spawn the CLI. Resolves { child, lines, ready: Promise<{webPort, wsPort}>, exited: Promise<{code, signal}> }. */
export function spawnStub(args = [], env = {}) {
  const child = spawn(process.execPath, [STUB, '--web-port', '0', '--ws-port', '0', ...args], {
    env: { PATH: process.env.PATH, CTD_OBS_SUPERVISED: '1', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const lines = [];
  let buf = '';
  let onLine = () => {};
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      lines.push(line);
      onLine(line);
    }
  });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (c) => (stderr += c));
  const exited = new Promise((r) => child.on('exit', (code, signal) => r({ code, signal, stderr })));
  const ready = new Promise((resolve, reject) => {
    onLine = (line) => {
      if (line.startsWith('{')) {
        const m = JSON.parse(line);
        if (m.ctdObsStub === 'ready') resolve(m);
      }
      const w = /^\[ctd-obs-stub\] web on http:\/\/127\.0\.0\.1:(\d+)/.exec(line);
      if (w) webPortResolve(Number(w[1]));
    };
    exited.then((e) => reject(new Error(`stub exited ${e.code} before ready: ${e.stderr}`)));
  });
  let webPortResolve;
  const webPort = new Promise((r) => (webPortResolve = r));
  ready.catch(() => {});
  return { child, lines, ready, webPort, exited, kill: (s = 'SIGTERM') => child.exitCode === null && child.kill(s) };
}

export async function getJson(port, p, init) {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, init);
  return { status: res.status, body: await res.json() };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
