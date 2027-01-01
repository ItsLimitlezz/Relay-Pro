// Helpers for the Studio's tests.

import net from 'node:net';

/**
 * Ports for servers a test starts later, by number. Below the ranges systems hand out themselves for
 * `listen(0)` and outgoing connections (Linux from 32768, macOS and Windows from 49152): a port from
 * there can be somebody else's by the time the test's server opens it. Each Vitest worker running at
 * the same time has its own part, so two test files never pick the same one.
 */
const PORTS_FROM = 20_000;
const PORTS_PER_WORKER = 200;
const WORKER_PARTS = 60;
const given = new Set<number>();

function canListen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen(port, '127.0.0.1', () => srv.close(() => resolve(true)));
  });
}

/** A port nothing listens on, never the same one twice in a test file. */
export async function freePort(): Promise<number> {
  const part = (Number(process.env.VITEST_POOL_ID) || 0) % WORKER_PARTS;
  const start = Math.floor(Math.random() * PORTS_PER_WORKER);
  for (let i = 0; i < PORTS_PER_WORKER; i++) {
    const port = PORTS_FROM + part * PORTS_PER_WORKER + ((start + i) % PORTS_PER_WORKER);
    if (given.has(port)) continue;
    given.add(port);
    if (await canListen(port)) return port;
  }
  throw new Error('no free port left for this test worker');
}

/** Polls `check` every 20 ms until it is true; throws after `ms`. */
export async function waitFor(check: () => boolean, ms = 10_000, what = 'condition'): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
