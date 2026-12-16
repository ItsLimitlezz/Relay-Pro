import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { offServerObsStatus, type ServerObsResponse, type ServerObsStatus } from '../../../shared/server-obs.js';
import type { User } from '../../../shared/types.js';
import type { AppServices, SettingsRepo } from '../services.js';
import serverObsRoutes from './routes.js';
import { bindServerObs, serverObsEnvForced, type ServerObsController } from './server-obs.js';

const admin: User = { id: 'u1', username: 'admin', role: 'admin', totpEnabled: false, createdAt: '', lastLoginAt: null };
const operator: User = { ...admin, id: 'u2', username: 'op', role: 'operator' };

let app: FastifyInstance | null = null;
afterEach(async () => {
  await app?.close();
  app = null;
});

function settings(): SettingsRepo {
  const data = new Map<string, unknown>();
  return { get: <T>(k: string, f: T) => (data.has(k) ? (data.get(k) as T) : f), set: (k, v) => void data.set(k, v), delete: (k) => void data.delete(k) };
}

const running: ServerObsStatus = {
  enabled: true,
  state: 'running',
  fps: 60,
  cpu: 12.5,
  skippedFrames: 3,
  outputs: { landscape: { active: true, profileId: 'default', feed: 'landscape' }, vertical: null },
  restarts: 1,
  lastError: null,
};

async function build(opts: { user?: User | null; env?: NodeJS.ProcessEnv; supervisor?: boolean } = {}) {
  const auditLog = vi.fn();
  const services = { repos: { audit: { log: auditLog }, settings: settings() } } as unknown as AppServices;
  const restart = vi.fn(async (): Promise<void> => undefined);
  const setEnabled = vi.fn((_enabled: boolean): void => undefined);
  const controller = { status: () => running, restart, setEnabled } satisfies ServerObsController;
  if (opts.supervisor) bindServerObs(services, controller);
  app = Fastify();
  app.decorateRequest('user', null);
  app.decorateRequest('authSession', null);
  app.addHook('onRequest', async (req) => {
    req.user = opts.user === undefined ? admin : opts.user;
  });
  await app.register(serverObsRoutes, { services, env: opts.env ?? {} });
  return { app, auditLog, controller };
}

describe('CTD OBS on this server routes', () => {
  it('GET: off by default, not available without a supervisor, no-store', async () => {
    const { app } = await build();
    const res = await app.inject({ method: 'GET', url: '/api/obs/server' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json<ServerObsResponse>()).toEqual({ setting: false, envForced: false, available: false, status: offServerObsStatus(false) });
  });

  it('GET: any signed-in user may read it; signed out is 401', async () => {
    expect((await (await build({ user: operator })).app.inject({ method: 'GET', url: '/api/obs/server' })).statusCode).toBe(200);
    await app?.close();
    expect((await (await build({ user: null })).app.inject({ method: 'GET', url: '/api/obs/server' })).statusCode).toBe(401);
  });

  it('GET: the supervisor’s status block when one is bound', async () => {
    const { app } = await build({ supervisor: true });
    const body = (await app.inject({ method: 'GET', url: '/api/obs/server' })).json<ServerObsResponse>();
    expect(body.available).toBe(true);
    expect(body.status).toEqual(running);
  });

  it('PUT: admin turns it on (audited, the supervisor told); operator 403; bad body 400', async () => {
    const { app, auditLog, controller } = await build({ supervisor: true });
    const res = await app.inject({ method: 'PUT', url: '/api/obs/server', payload: { enabled: true } });
    expect(res.statusCode).toBe(200);
    expect(res.json<ServerObsResponse>().setting).toBe(true);
    expect(auditLog).toHaveBeenCalledTimes(1);
    expect(controller.setEnabled).toHaveBeenCalledWith(true);
    // Same value again: nothing audited, nothing changed.
    await app.inject({ method: 'PUT', url: '/api/obs/server', payload: { enabled: true } });
    expect(auditLog).toHaveBeenCalledTimes(1);
    expect(controller.setEnabled).toHaveBeenCalledTimes(1);
    expect((await app.inject({ method: 'PUT', url: '/api/obs/server', payload: { enabled: 'yes' } })).statusCode).toBe(400);
    await app.close();
    const op = await build({ user: operator });
    expect((await op.app.inject({ method: 'PUT', url: '/api/obs/server', payload: { enabled: true } })).statusCode).toBe(403);
  });

  it('RELAY_PRO_OBS=1 forces it on: the switch going off does not stop CTD OBS', async () => {
    const { app, controller } = await build({ supervisor: true, env: { RELAY_PRO_OBS: '1' } });
    const body = (await app.inject({ method: 'GET', url: '/api/obs/server' })).json<ServerObsResponse>();
    expect(body.envForced).toBe(true);
    await app.inject({ method: 'PUT', url: '/api/obs/server', payload: { enabled: true } });
    await app.inject({ method: 'PUT', url: '/api/obs/server', payload: { enabled: false } });
    expect(controller.setEnabled).not.toHaveBeenCalled();
  });

  it('POST restart: 503 without a supervisor, 409 while off, restarts and audits when on', async () => {
    const none = await build();
    expect((await none.app.inject({ method: 'POST', url: '/api/obs/restart' })).statusCode).toBe(503);
    await none.app.close();
    const { app, controller, auditLog } = await build({ supervisor: true });
    const off = await app.inject({ method: 'POST', url: '/api/obs/restart' });
    expect(off.statusCode).toBe(409);
    expect(off.json()).toMatchObject({ code: 'off' });
    await app.inject({ method: 'PUT', url: '/api/obs/server', payload: { enabled: true } });
    const res = await app.inject({ method: 'POST', url: '/api/obs/restart' });
    expect(res.statusCode).toBe(200);
    expect(controller.restart).toHaveBeenCalledTimes(1);
    expect(auditLog).toHaveBeenCalledTimes(2);
  });

  it('POST restart is admin only', async () => {
    const { app } = await build({ user: operator, supervisor: true, env: { RELAY_PRO_OBS: '1' } });
    expect((await app.inject({ method: 'POST', url: '/api/obs/restart' })).statusCode).toBe(403);
  });
});

describe('serverObsEnvForced', () => {
  it('reads 1/true/on/yes as on, anything else as off', () => {
    for (const v of ['1', 'true', 'ON', ' yes ']) expect(serverObsEnvForced({ RELAY_PRO_OBS: v })).toBe(true);
    for (const v of [undefined, '', '0', 'false', 'off']) expect(serverObsEnvForced({ RELAY_PRO_OBS: v })).toBe(false);
  });
});
