// A Relay as main() builds it (createServices + buildApp + the loopback internal link), for the
// tests of the CTD OBS child's built-in connection (obs-link.test.ts, api/obs-builtin.test.ts).
// CTD OBS's child is never run here: R1's supervisor calls `childEnv` at each start of the child,
// and these tests call it the same way (`childStarts`). Everything else is the real thing: R1's
// service, the token repository, the hub, the routes, the internal listener.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { vi } from 'vitest';
import { CSRF_HEADER, SESSION_COOKIE } from '../../../shared/api.js';
import { srtStatusOn } from '../../../shared/srt.js';
import type { Role } from '../../../shared/types.js';
import { loadConfig } from '../config.js';
import { buildApp } from '../http/app.js';
import { closeAppDatabase, createServices } from '../main.js';
import { obsLocalOf, type ObsLocal } from '../media/obs-local.js';
import { srtEncryptionOf } from '../media/srt-encryption.js';
import type { AppServices } from '../services.js';
import { startInternalLink } from './internal-link.js';
import { obsLinkOf, type ObsLink } from './obs-link.js';
import { obsOf, type Obs, type ObsChildEnvVars } from './obs.js';

export interface LinkRelay {
  services: AppServices;
  app: FastifyInstance;
  dir: string;
  obs: Obs;
  link: ObsLink;
  obsLocal: ObsLocal;
  /** http://127.0.0.1:<port>/api/v1 of the loopback internal link. */
  internalUrl: string;
  /** What R1's supervisor does at each start of the child: asks for its environment. */
  childStarts(): ObsChildEnvVars;
  /** The built-in token's secret, as the child reads it from its file. */
  secret(): string;
  /** A request on the internal link (as the child makes them). */
  internal(method: string, route: string, bearer: string, body?: unknown): Promise<{ status: number; text: string; json: () => unknown }>;
  /** A request on Relay's own port (as any other client makes them). */
  outside(method: string, route: string, bearer: string, body?: unknown): Promise<{ status: number; text: string; json: () => unknown }>;
  login(role: Role): Record<string, string>;
  /** PUT /api/system/obs as an admin. */
  switchObs(enabled: boolean): Promise<number>;
  /** The loopback media as it is once MediaMTX runs (it is not started here): RTSP and SRT listening. */
  mediaUp(): Promise<void>;
}

const open: { relay: LinkRelay; close: () => Promise<void> }[] = [];
let n = 0;

export async function linkRelay(env: Record<string, string> = {}): Promise<LinkRelay> {
  // RELAY_PRO_OBS=0 unless the test says otherwise: video is off until the saved switch turns it on
  // (PUT /api/system/obs), which is what these tests work with. Relay Max runs it always otherwise.
  for (const [name, value] of Object.entries({ RELAY_PRO_OBS: '0', ...env })) vi.stubEnv(name, value);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-obs-link-'));
  const services = await createServices(loadConfig({ DATA_DIR: dir, TLS_MODE: 'off', LOG_LEVEL: env.LOG_LEVEL ?? 'fatal', RELAY_EDITION: 'max' }));
  const app = await buildApp(services, null);
  await app.ready();
  const internalLink = await startInternalLink(services, app, { port: 0 });
  const obs = obsOf(services)!;
  const link = obsLinkOf(services)!;
  const obsLocal = obsLocalOf(services)!;
  const answer = (status: number, text: string) => ({ status, text, json: () => JSON.parse(text) as unknown });
  const relay: LinkRelay = {
    services,
    app,
    dir,
    obs,
    link,
    obsLocal,
    internalUrl: internalLink.SKP_RELAY_INTERNAL_URL,
    // As obs.ts builds the child's environment: every function given with addChildEnv, in order.
    childStarts: () => link.childEnv(),
    secret: () => fs.readFileSync(path.join(dir, 'obs-config', 'relay-internal.token'), 'utf8').trim(),
    async internal(method, route, bearer, body) {
      const res = await fetch(`${internalLink.SKP_RELAY_INTERNAL_URL}${route}`, {
        method,
        headers: { authorization: `Bearer ${bearer}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return answer(res.status, await res.text());
    },
    async outside(method, route, bearer, body) {
      const res = await app.inject({
        method: method as 'GET',
        url: `/api/v1${route}`,
        remoteAddress: '127.0.0.1',
        headers: { host: 'overlay.example.com', authorization: `Bearer ${bearer}` },
        ...(body !== undefined ? { payload: body as object } : {}),
      });
      return answer(res.statusCode, res.body);
    },
    login(role) {
      const user = services.repos.users.create({ username: `${role}-${n++}`, passwordHash: 'x', role });
      const { record, token } = services.repos.authSessions.create(user.id, { ip: null, userAgent: null });
      return { cookie: `${SESSION_COOKIE}=${token}`, [CSRF_HEADER]: record.csrfToken };
    },
    async switchObs(enabled) {
      return (await app.inject({ method: 'PUT', url: '/api/system/obs', headers: relay.login('admin'), payload: { enabled } })).statusCode;
    },
    async mediaUp() {
      await obsLocal.load();
      obsLocal.setRtsp({ enabled: true, port: 8554, reason: null });
      await srtEncryptionOf(services)?.load();
      (services.media as unknown as { srtStatus: () => unknown }).srtStatus = () => srtStatusOn(8890, true);
    },
  };
  open.push({
    relay,
    close: async () => {
      link.close();
      await internalLink.close();
      await app.close();
      await services.orchestrators.shutdown();
      closeAppDatabase(services);
      fs.rmSync(dir, { recursive: true, force: true });
    },
  });
  return relay;
}

/** afterEach: close every Relay a test opened. */
export async function closeLinkRelays(): Promise<void> {
  vi.unstubAllEnvs();
  for (const r of open.splice(0)) await r.close();
}
