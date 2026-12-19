// Relay Max, the live-safety rule on Relay's real app (createServices + buildApp, as main()
// builds them; CTD OBS's child is never started here): for the profile this server's CTD OBS
// feeds, auto go-live is off unless someone turned it on for it, and no client turns it on by
// accident (docs/relay-pro/OBS.md → Auto go-live). The engine's side: orchestrator/server-obs.test.ts.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CSRF_HEADER, SESSION_COOKIE } from '../../../../shared/api.js';
import { AUTO_GO_LIVE_CONFIRM_CODE } from '../../../../shared/server-obs.js';
import { API_SCOPES, type Role, type SessionState } from '../../../../shared/types.js';
import { openApiDocument } from '../../api/openapi.js';
import { loadConfig } from '../../config.js';
import { closeAppDatabase, createServices } from '../../main.js';
import type { AppServices } from '../../services.js';
import { obsOf } from '../../studio/obs.js';
import { buildApp } from '../app.js';

interface Relay {
  services: AppServices;
  app: FastifyInstance;
  dir: string;
}
const open: Relay[] = [];
let n = 0;

/** Relay as main() builds it, on a new data folder, with this environment for CTD OBS. */
async function relay(env: Record<string, string> = {}): Promise<Relay> {
  // RELAY_PRO_OBS=0 unless the test says otherwise: video is off until the saved switch turns it on
  // (PUT /api/system/obs), which is what these tests work with. Relay Max runs it always otherwise.
  for (const [name, value] of Object.entries({ RELAY_PRO_OBS: '0', ...env })) vi.stubEnv(name, value);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-auto-'));
  const services = await createServices(loadConfig({ DATA_DIR: dir, TLS_MODE: 'off', LOG_LEVEL: 'fatal', RELAY_EDITION: 'max' }));
  const app = await buildApp(services, null);
  const r = { services, app, dir };
  open.push(r);
  return r;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const r of open.splice(0)) {
    await r.app.close();
    await r.services.orchestrators.shutdown();
    closeAppDatabase(r.services);
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

function login(r: Relay, role: Role) {
  const user = r.services.repos.users.create({ username: `${role}-${n++}`, passwordHash: 'x', role });
  const { record, token } = r.services.repos.authSessions.create(user.id, { ip: null, userAgent: null });
  return { cookie: `${SESSION_COOKIE}=${token}`, [CSRF_HEADER]: record.csrfToken };
}
type Session = ReturnType<typeof login>;

const session = async (r: Relay, s: Session, profile = '') => (await r.app.inject({ method: 'GET', url: `/api/session${profile}`, headers: s })).json<SessionState>();
const setAuto = (r: Relay, s: Session, payload: object, profile = '') => r.app.inject({ method: 'PUT', url: `/api/session/auto${profile}`, headers: s, payload });
const audits = (r: Relay, action: string) => r.services.repos.audit.list({ limit: 50 }).filter((a) => a.action === action).map((a) => a.detail);
const sessionSettings = (r: Relay) => ['session.autoGoLive', 'session.autoGoLiveObs'].map((k) => r.services.repos.settings.get<unknown>(k, null));

describe('a fresh instance started with RELAY_PRO_OBS=1', () => {
  it('auto go-live is off for the profile CTD OBS runs, on every answer, with nothing ever switched', async () => {
    const r = await relay({ RELAY_PRO_OBS: '1' });
    const op = login(r, 'operator');
    expect(obsOf(r.services)!.status()).toMatchObject({ enabled: true, forced: true, setting: false, profileId: 'default' });
    expect(await session(r, op)).toMatchObject({ profileId: 'default', status: 'offline', autoGoLive: false });
    await r.services.orchestrators.init(); // as main() does next
    expect((await session(r, op)).autoGoLive).toBe(false);

    const { secret } = r.services.repos.apiTokens.create({ name: 'it', scopes: ['status:read'], createdBy: null });
    const v1 = await r.app.inject({ method: 'GET', url: '/api/v1/status', headers: { authorization: `Bearer ${secret}` } });
    expect(v1.statusCode).toBe(200);
    expect(v1.json().session.autoGoLive).toBe(false);
    // Nothing was saved for it: the switch was never touched, the profile's own setting neither.
    expect(r.services.repos.settings.get('relayPro.obs', null)).toBeNull();
    expect(sessionSettings(r)).toEqual([null, null]);
    expect(audits(r, 'session.auto')).toEqual([]);
  });

  it('the same instance without CTD OBS: on, and turned on and off exactly as before', async () => {
    const r = await relay();
    const op = login(r, 'operator');
    expect((await session(r, op)).autoGoLive).toBe(true);
    const off = await setAuto(r, op, { autoGoLive: false });
    expect([off.statusCode, off.json<SessionState>().autoGoLive]).toEqual([200, false]);
    const on = await setAuto(r, op, { autoGoLive: true }); // no `confirm`: none is asked for
    expect([on.statusCode, on.json<SessionState>().autoGoLive]).toEqual([200, true]);
    expect(sessionSettings(r)).toEqual([true, null]);
    expect(audits(r, 'session.auto')).toEqual(['on', 'off']);
  });
});

describe('PUT /api/session/auto for the profile CTD OBS feeds', () => {
  it('turning it on needs `confirm: true`; without it nothing changes and the answer says what it means', async () => {
    const r = await relay({ RELAY_PRO_OBS: '1' });
    const op = login(r, 'operator');
    for (const payload of [{ autoGoLive: true }, { autoGoLive: true, confirm: false }]) {
      const res = await setAuto(r, op, payload);
      expect(res.statusCode).toBe(409);
      const body = res.json<{ error: string; code: string }>();
      expect(Object.keys(body).sort()).toEqual(['code', 'error']); // the API's usual problem shape
      expect(body.code).toBe(AUTO_GO_LIVE_CONFIRM_CODE);
      expect(body.error).toMatch(/goes live to every enabled destination the next time video starts being sent.*never starts a show by itself/);
      expect(body.error).toContain('"confirm": true');
    }
    expect((await session(r, op)).autoGoLive).toBe(false);
    expect(sessionSettings(r)).toEqual([null, null]);
    expect(audits(r, 'session.auto')).toEqual([]);
    // A `confirm` that is not a boolean is a bad body, not a yes.
    expect((await setAuto(r, op, { autoGoLive: true, confirm: 'yes' })).statusCode).toBe(400);
    expect((await setAuto(r, op, { autoGoLive: true, confirm: 1 })).statusCode).toBe(400);
    expect((await session(r, op)).autoGoLive).toBe(false);
  });

  it('with `confirm: true` it is on, saved as the choice for CTD OBS, and audited as confirmed; off needs no confirmation', async () => {
    const r = await relay({ RELAY_PRO_OBS: '1' });
    const op = login(r, 'operator');
    const on = await setAuto(r, op, { autoGoLive: true, confirm: true });
    expect([on.statusCode, on.json<SessionState>().autoGoLive]).toEqual([200, true]);
    expect(sessionSettings(r)).toEqual([null, true]);
    expect(audits(r, 'session.auto')).toEqual(['on (confirmed: the Switcher feeds this profile)']);
    // Saying it again is not a way round: it is asked every time it is turned on.
    expect((await setAuto(r, op, { autoGoLive: true })).statusCode).toBe(409);
    const off = await setAuto(r, op, { autoGoLive: false });
    expect([off.statusCode, off.json<SessionState>().autoGoLive]).toEqual([200, false]);
    expect(sessionSettings(r)).toEqual([null, null]);
  });

  it('the session and its CSRF token are needed as ever; an API token is not a way in', async () => {
    const r = await relay({ RELAY_PRO_OBS: '1' });
    const op = login(r, 'operator');
    const body = { autoGoLive: true, confirm: true };
    expect((await r.app.inject({ method: 'PUT', url: '/api/session/auto', payload: body })).statusCode).toBe(401);
    expect((await r.app.inject({ method: 'PUT', url: '/api/session/auto', headers: { cookie: op.cookie }, payload: body })).statusCode).toBe(403);
    const { secret } = r.services.repos.apiTokens.create({ name: 'every scope', scopes: [...API_SCOPES], createdBy: null });
    const token = { authorization: `Bearer ${secret}` };
    expect((await r.app.inject({ method: 'PUT', url: '/api/session/auto', headers: token, payload: body })).statusCode).toBe(401);
    for (const url of ['/api/v1/session/auto', '/api/v1/session', '/api/v1/status']) {
      for (const method of ['PUT', 'POST', 'PATCH'] as const) expect((await r.app.inject({ method, url, headers: token, payload: body })).statusCode, `${method} ${url}`).toBe(404);
    }
    expect((await session(r, op)).autoGoLive).toBe(false);
  });

  it('only that profile: another profile is turned on without it', async () => {
    const r = await relay({ RELAY_PRO_OBS: '1' });
    const admin = login(r, 'admin');
    const made = await r.app.inject({ method: 'POST', url: '/api/profiles', headers: admin, payload: { name: 'Club' } });
    expect(made.statusCode).toBe(201);
    const club = `?profile=${made.json<{ id: string }>().id}`;
    expect((await session(r, admin, club)).autoGoLive).toBe(true); // a profile made while CTD OBS is on: its own default
    expect((await setAuto(r, admin, { autoGoLive: false }, club)).statusCode).toBe(200);
    expect((await setAuto(r, admin, { autoGoLive: true }, club)).statusCode).toBe(200);
    expect((await session(r, admin)).autoGoLive).toBe(false);
  });
});

describe('PUT /api/system/obs and the profile it feeds', () => {
  const put = (r: Relay, s: Session, enabled: boolean) => r.app.inject({ method: 'PUT', url: '/api/system/obs', headers: s, payload: { enabled } });

  it('switched on: auto go-live is off for that profile, audited, and nothing is saved in its place', async () => {
    const r = await relay({ RELAY_PRO_OBS_CMD: path.join(os.tmpdir(), 'no-such-ctd-obs') });
    const admin = login(r, 'admin');
    expect((await session(r, admin)).autoGoLive).toBe(true);
    const events: SessionState[] = [];
    r.services.bus.on('session', (s) => events.push(s));

    expect((await put(r, admin, true)).json()).toMatchObject({ enabled: true, setting: true, profileId: 'default' });
    expect((await session(r, admin)).autoGoLive).toBe(false);
    // The dashboards are told at once: auto go-live is off, and both inputs are linked to CTD OBS.
    expect(events[0]).toMatchObject({ profileId: 'default', autoGoLive: false });
    expect(events.every((e) => e.profileId === 'default' && e.autoGoLive === false)).toBe(true);
    expect(events.at(-1)!.linkedToServerObs).toEqual(['landscape', 'vertical']);
    expect(events.length).toBeLessThanOrEqual(2);
    expect(audits(r, 'session.auto')).toEqual(['off: the Switcher feeds profile default']);
    expect(sessionSettings(r)).toEqual([null, null]);
    // Saved again while on: no second entry, nothing undone.
    await setAuto(r, admin, { autoGoLive: true, confirm: true });
    await put(r, admin, true);
    expect((await session(r, admin)).autoGoLive).toBe(true);

    expect((await put(r, admin, false)).json()).toMatchObject({ enabled: false, state: 'disabled' });
    expect((await session(r, admin)).autoGoLive).toBe(true); // the profile's own setting, as before CTD OBS
    expect(sessionSettings(r)).toEqual([null, null]); // the choice made for CTD OBS went with it
    await put(r, admin, true);
    expect((await session(r, admin)).autoGoLive).toBe(false); // and is not back
    expect(audits(r, 'session.auto')[0]).toBe('off: the Switcher feeds profile default');
  });

  it('a profile whose own setting is off stays off through the switch, with nothing to audit', async () => {
    const r = await relay();
    const admin = login(r, 'admin');
    await setAuto(r, admin, { autoGoLive: false });
    await put(r, admin, true);
    await put(r, admin, false);
    expect((await session(r, admin)).autoGoLive).toBe(false);
    expect(audits(r, 'session.auto')).toEqual(['off']);
  });
});

describe('every way auto go-live is written', () => {
  it('/api/v1 has no way to: no request of the API takes `autoGoLive`', () => {
    const doc = openApiDocument('0.0.0') as { paths: Record<string, Record<string, { requestBody?: unknown; parameters?: unknown }>> };
    let operations = 0;
    for (const [route, methods] of Object.entries(doc.paths)) {
      for (const [method, op] of Object.entries(methods)) {
        operations += 1;
        expect(JSON.stringify([op.requestBody ?? null, op.parameters ?? null]), `${method} ${route}`).not.toMatch(/autoGoLive/i);
      }
    }
    expect(operations).toBeGreaterThan(20);
  });

  it('one route calls setAutoGoLive: PUT /api/session/auto (a new caller has to keep the confirmation)', () => {
    const src = fileURLToPath(new URL('../../', import.meta.url));
    const callers: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(file);
        else if (/\.ts$/.test(entry.name) && !/(\.test|test-helpers|test-utils)\.ts$/.test(entry.name) && /\.setAutoGoLive\(/.test(fs.readFileSync(file, 'utf8'))) callers.push(path.relative(src, file).split(path.sep).join('/'));
      }
    };
    walk(src);
    expect(callers).toEqual(['http/routes/session.ts']);
  });
});
