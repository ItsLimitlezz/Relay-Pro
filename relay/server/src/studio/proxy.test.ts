// The Studio proxy and a connection Overlay closes just as Relay uses it again (Overlay ends one
// that has been idle for 5 s): a page's file or its data must not come back as "can't be reached".

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { createStudioProxy, type StudioProxy } from './proxy.js';
import type { StudioStatus } from './supervisor.js';

let app: FastifyInstance | undefined;
let child: http.Server | undefined;
let proxy: StudioProxy | undefined;
afterEach(async () => {
  proxy?.close();
  await app?.close();
  child?.closeAllConnections();
  await new Promise((done) => (child ? child.close(done) : done(undefined)));
});

/** A child that answers a connection's first request, and breaks the connection at its next one (or at every one). */
async function start(breaks: 'reused' | 'always'): Promise<{ seen: string[]; ask: (method: 'GET' | 'POST' | 'DELETE', body?: string) => Promise<number> }> {
  const seen: string[] = [];
  const used = new WeakSet<object>();
  child = http.createServer((req, res) => {
    const reused = used.has(req.socket);
    used.add(req.socket);
    seen.push(`${req.method}${reused ? ' reused' : ''}`);
    if (reused || breaks === 'always') {
      req.socket.destroy();
      return;
    }
    req.resume();
    req.on('end', () => res.end('ok'));
  });
  await new Promise<void>((done) => child!.listen(0, '127.0.0.1', done));
  proxy = createStudioProxy({
    target: { host: '127.0.0.1', port: (child.address() as AddressInfo).port },
    status: () => ({ state: 'running', restarts: 0 }) as StudioStatus,
    log: { warn: () => undefined, debug: () => undefined },
  });
  app = Fastify();
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', (_req, _payload, done) => done(null));
  app.all('/studio/*', (req, reply) => proxy!.forward(req, reply, req.url.slice('/studio'.length), '/studio'));
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  return {
    seen,
    ask: async (method, body) => {
      const res = await fetch(`${url}/studio/ui/x.js`, { method, ...(body === undefined ? {} : { body }) });
      await res.text();
      return res.status;
    },
  };
}

describe('the Studio proxy, when a kept connection breaks', () => {
  it('sends a read once more, on a new connection', async () => {
    const { seen, ask } = await start('reused');
    expect(await ask('GET')).toBe(200);
    expect(await ask('GET')).toBe(200);
    expect(seen).toEqual(['GET', 'GET reused', 'GET']);
  });

  it('sends a change on a connection of its own, so it neither fails on an old one nor is made twice', async () => {
    const { seen, ask } = await start('reused');
    expect(await ask('GET')).toBe(200);
    expect(await ask('POST', '{"a":1}')).toBe(200);
    expect(await ask('DELETE')).toBe(200);
    expect(seen).toEqual(['GET', 'POST', 'DELETE']);
  });

  it('says it can\'t be reached when a new connection breaks too: nothing is asked again', async () => {
    const { seen, ask } = await start('always');
    expect(await ask('GET')).toBe(502);
    expect(await ask('POST', 'x')).toBe(502);
    expect(seen).toEqual(['GET', 'POST']);
  });
});
