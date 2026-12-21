// GET/PUT /api/system/ndi (Relay Max, Settings › Video › NDI): Relay as main() builds it, with the
// real stand-in CTD OBS (relay/tools/ctd-obs-stub) as its supervised child, which follows the
// engine's rules for /api/ndi. What is proved here: admins only and never cached; a change is made
// in the engine, comes back and is audited; what Relay does not know is refused before the engine
// is asked. Not on Windows (the launcher is a shell script).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CSRF_HEADER, SESSION_COOKIE } from '../../../../shared/api.js';
import type { NdiState } from '../../../../shared/ndi-settings.js';
import type { Role } from '../../../../shared/types.js';
import { loadConfig } from '../../config.js';
import { closeAppDatabase, createServices } from '../../main.js';
import type { AppServices } from '../../services.js';
import { obsOf, type Obs } from '../../studio/obs.js';
import { freePort, waitFor } from '../../studio/test-helpers.js';
import { buildApp } from '../app.js';

const STUB = fileURLToPath(new URL('../../../../tools/ctd-obs-stub/ctd-obs-stub.mjs', import.meta.url));

describe.skipIf(process.platform === 'win32')('GET and PUT /api/system/ndi', () => {
  let dir: string;
  let services: AppServices;
  let app: FastifyInstance;
  let obs: Obs;
  let stubPort: number;
  let n = 0;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-ndi-'));
    const launcher = path.join(dir, 'ctd-obs-server');
    fs.writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${STUB}" "$@"\n`, { mode: 0o755 });
    stubPort = await freePort();
    vi.stubEnv('STUDIO', 'off');
    // Not said: Relay Max runs video without anyone switching it on.
    vi.stubEnv('RELAY_PRO_OBS', '');
    vi.stubEnv('RELAY_PRO_OBS_CMD', launcher);
    vi.stubEnv('RELAY_PRO_OBS_WEB_PORT', String(stubPort));
    vi.stubEnv('RELAY_PRO_OBS_WS_PORT', String(await freePort()));
    services = await createServices(loadConfig({ DATA_DIR: path.join(dir, 'data'), TLS_MODE: 'off', LOG_LEVEL: 'fatal', RELAY_EDITION: 'max' }));
    app = await buildApp(services, null);
    await app.ready();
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
  const get = (headers: Record<string, string>) => app.inject({ method: 'GET', url: '/api/system/ndi', headers });
  const put = (headers: Record<string, string>, payload: unknown) => app.inject({ method: 'PUT', url: '/api/system/ndi', headers, payload: payload as object });

  it('admins only, never cached; NDI as the engine has it', async () => {
    expect((await get({})).statusCode).toBe(401);
    expect((await get(login('operator'))).statusCode).toBe(403);
    const res = await get(login('admin'));
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toContain('no-store');
    const body = res.json<NdiState>();
    expect(body.available).toBe(true);
    expect(body.status?.configured).toBe('off');
    expect(body.status?.maxSenders).toBe(8);
  });

  it('a change is made in the engine, comes back, and is audited', async () => {
    const admin = login('admin');
    const res = await put(admin, { mode: 'send', vertical: true });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.json<NdiState>().status).toMatchObject({ configured: 'send', sendVertical: true, senders: 2 });
    const again = (await get(admin)).json<NdiState>();
    expect(again.status).toMatchObject({ configured: 'send', sendVertical: true, senders: 2 });
    const entry = services.repos.audit.list({ limit: 5 }).find((e) => e.action === 'obs.ndi');
    expect(entry?.detail).toContain('"mode":"send"');
    expect(entry?.detail).toContain('"vertical":true');
    const back = await put(admin, { mode: 'off', vertical: false });
    expect(back.statusCode).toBe(200);
    expect(back.json<NdiState>().status).toMatchObject({ configured: 'off', sendVertical: false, senders: 0 });
  });

  it('what Relay does not know is refused before the engine is asked', async () => {
    const admin = login('admin');
    for (const body of [{ mode: 'on' }, {}, { extra: 1 }]) {
      const res = await put(admin, body);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
      expect(res.json<{ code: string }>().code).toBe('invalid');
    }
  });
});