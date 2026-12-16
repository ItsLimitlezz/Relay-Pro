// RELAY PRO MAX, R3 (docs/API.md §12.4, API 1.23): phones reach the CTD OBS that runs inside Relay
// Pro (server mode) on loopback, with the password the supervisor writes to a file, and can still
// pick a desktop CTD OBS connected by uplink. Real sockets throughout: a fake obs-websocket for the
// local CTD OBS, another behind a fake CTD OBS plugin for the uplink path.

import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { DEFAULT_PROFILE_ID } from '../../../shared/types.js';
import { isLanUpgradePath } from '../tls/http-listener.js';
import { FakeObs, FakePlugin, Peer } from './obs-fake/test-helpers.js';
import { fixedSource, LOCAL_OBS_APP_ID, LOCAL_OBS_TOKEN_NAME, LocalObs, LocalObsPasswordError, mayRegisterLocalObs, supervisorSource } from './obs-local.js';
import { bindObs, type Obs, type ObsStatus } from '../studio/obs.js';
import { MAX_SOCKETS_PER_TOKEN, OBS_RELAY_CLOSE, OBS_SUBPROTOCOL, obsRelayFor } from './obs-relay.js';
import { OBS_UPLINK_SUBPROTOCOL } from './obs-uplink.js';
import { createTestApi, type TestApi } from './test-helpers.js';

const LOCAL_PASSWORD = 'server-obs-password';
const DESKTOP_PASSWORD = 'desktop-obs-password';
const DESKTOP_ID = 'ctd-obs-plugin-studio';

let t: TestApi;
let port: number;
let dir: string;
let passwordFile: string;
let local: FakeObs;
let desktop: FakeObs;
let pluginToken: string;
let phoneToken: string;
const plugins: FakePlugin[] = [];
const peers: Peer[] = [];

const register = (token: string, appId = DESKTOP_ID, name = 'Studio PC') =>
  t.app.inject({
    method: 'PUT',
    url: `/api/v1/apps/${appId}`,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    payload: JSON.stringify({ name, kind: 'ctd-obs-plugin' }),
  });

function plugin(token = pluginToken, appId = DESKTOP_ID): FakePlugin {
  const p = new FakePlugin(`ws://127.0.0.1:${port}/api/v1/apps/${appId}/obs/uplink`, token, desktop);
  plugins.push(p);
  return p;
}

function socket(path: string, token = phoneToken): Peer {
  const p = new Peer(new WebSocket(`ws://127.0.0.1:${port}/api/v1${path}`, OBS_SUBPROTOCOL, { headers: { authorization: `Bearer ${token}` } }));
  peers.push(p);
  return p;
}
const phone = (token?: string) => socket('/obs/socket', token);
const picking = (appId: string, token?: string) => socket(`/apps/${appId}/obs/socket`, token);

function writePassword(text: string, mode = 0o600): void {
  fs.writeFileSync(passwordFile, text, { mode });
  fs.chmodSync(passwordFile, mode);
}

/** Server mode on (and CTD OBS running unless `running` says otherwise), pointing at the fake local CTD OBS. */
function serverMode(on = true, running = on): LocalObs {
  const l = obsRelayFor(t.services).local;
  l.configure({ enabled: on, running, port: local.port, passwordFile });
  return l;
}

const targets = async (token = phoneToken) => {
  const res = await t.app.inject({ method: 'GET', url: '/api/v1/obs/targets', headers: { authorization: `Bearer ${token}` } });
  return { status: res.statusCode, items: (res.json() as { items: { appId: string; kind: string; default: boolean; profileId: string | null }[] }).items };
};

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctd-obs-local-'));
  passwordFile = path.join(dir, 'obs-websocket.password');
  writePassword(`${LOCAL_PASSWORD}\n`);
  local = new FakeObs('server', LOCAL_PASSWORD);
  desktop = new FakeObs('desktop', DESKTOP_PASSWORD);
  await Promise.all([local.ready(), desktop.ready()]);
  t = await createTestApi();
  await t.app.listen({ port: 0, host: '127.0.0.1' });
  port = (t.app.server.address() as AddressInfo).port;
  pluginToken = t.token(['apps:write', 'obs:write'], 'CTD OBS plugin');
  phoneToken = t.token(['status:read', 'obs:control'], 'CTD Live mobile');
  expect((await register(pluginToken)).statusCode).toBe(200);
  // Nothing to dial: only the local CTD OBS and the uplink can reach an OBS.
  await obsRelayFor(t.services).configure({ host: null, port: 4455, password: null });
});

afterEach(async () => {
  for (const p of peers.splice(0)) p.ws.terminate();
  for (const p of plugins.splice(0)) p.ws.terminate();
  await t.close();
  await local.close();
  await desktop.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('LocalObs settings', () => {
  it('follows R1’s supervisor (obsOf): on with its switch, the default only while running, its port and password file', async () => {
    let status: Pick<ObsStatus, 'enabled' | 'state'> = { enabled: false, state: 'disabled' };
    const fake = { status: () => status, config: { wsPort: local.port, passwordFile } } as unknown as Obs;
    const src = supervisorSource(() => fake);
    expect([src.enabled(), src.running(), src.port(), src.passwordFile()]).toEqual([false, false, local.port, passwordFile]);
    status = { enabled: true, state: 'starting' };
    expect([src.enabled(), src.running()]).toEqual([true, false]);
    status = { enabled: true, state: 'running' };
    expect([src.enabled(), src.running()]).toEqual([true, true]);
    expect(supervisorSource(() => null).enabled()).toBe(false); // no CTD OBS bound: server mode off

    // The app's relay reads the CTD OBS bound to its services (main.ts bindObs), as it is now.
    const t2 = await createTestApi();
    try {
      bindObs(t2.services, fake);
      const relay = obsRelayFor(t2.services);
      expect(relay.local.isDefault).toBe(true);
      expect(relay.local.target()).toEqual({ host: '127.0.0.1', port: local.port });
      expect(relay.local.password()).toBe(LOCAL_PASSWORD);
      expect(await relay.test()).toMatchObject({ ok: true, via: 'local', port: local.port });
      status = { enabled: false, state: 'disabled' };
      expect('local' in (await relay.status())).toBe(false);
    } finally {
      await t2.close();
    }
  });

  it('reads the password file on every call, and refuses a missing, empty or loose one', () => {
    const l = new LocalObs(fixedSource({ enabled: true, port: 4455, passwordFile }));
    expect(l.password()).toBe(LOCAL_PASSWORD);
    writePassword('rotated');
    expect(l.password()).toBe('rotated');
    writePassword('   \n');
    expect(() => l.password()).toThrow(LocalObsPasswordError);
    if (process.platform !== 'win32') {
      writePassword('readable', 0o644);
      expect(() => l.password()).toThrow(/0600/);
    }
    fs.rmSync(passwordFile);
    expect(() => l.password()).toThrow(/missing/);
    expect(new LocalObs(fixedSource({ enabled: true, port: 4455, passwordFile: null })).password()).toBeNull();
  });
});

describe('server mode: phones reach the local CTD OBS', () => {
  it('/obs/socket goes to the local CTD OBS on loopback, answering its challenge with the password file', async () => {
    serverMode();
    const ph = phone();
    const hello = await ph.identify();
    expect(hello.d.authentication).toBeUndefined(); // the phone never sees CTD OBS's challenge
    expect(await ph.who()).toBe('server');
    expect(local.identifies).toHaveLength(1);
    expect(local.identifies[0]).toMatchObject({ rpcVersion: 1, eventSubscriptions: 33 });
    expect(desktop.sockets).toHaveLength(0);

    const status = await obsRelayFor(t.services).status();
    expect(status.via).toBe('local');
    expect(status.local).toMatchObject({ appId: LOCAL_OBS_APP_ID, enabled: true, port: local.port, sessions: 1 });
    expect(await obsRelayFor(t.services).test()).toMatchObject({ ok: true, via: 'local', host: '127.0.0.1', port: local.port, obsVersion: '31.1.2' });
  });

  it('is the default even while a desktop CTD OBS is connected by uplink; picking the desktop one reaches it', async () => {
    serverMode();
    await plugin().welcomed();
    const byDefault = phone();
    const pickedDesktop = picking(DESKTOP_ID);
    const pickedServer = picking(LOCAL_OBS_APP_ID);
    await Promise.all([byDefault.identify(), pickedDesktop.identify(), pickedServer.identify()]);
    expect(await byDefault.who()).toBe('server');
    expect(await pickedDesktop.who()).toBe('desktop');
    expect(await pickedServer.who()).toBe('server');
    // The desktop's password stayed on the desktop: Relay only ever used the file's for the server.
    expect(local.open()).toHaveLength(2);
    expect(desktop.open()).toHaveLength(1);
  });

  it('a password the supervisor rotates applies to the next session', async () => {
    serverMode();
    const first = phone();
    await first.identify();
    local.password = 'rotated-password';
    writePassword('rotated-password');
    const second = phone();
    await second.identify();
    expect(await second.who()).toBe('server');
    expect(await first.who()).toBe('server'); // the session already open is untouched
  });

  it('gives the phone a reason when the password is wrong or unusable, or CTD OBS is down', async () => {
    serverMode();
    writePassword('not-it');
    const wrong = phone();
    await wrong.next();
    wrong.send({ op: 1, d: { rpcVersion: 1 } });
    const c1 = await wrong.closed;
    expect(c1.code).toBe(OBS_RELAY_CLOSE.authFailed);
    expect(c1.reason).toMatch(/CTD OBS on the server rejected/);

    fs.rmSync(passwordFile);
    const missing = await phone().closed;
    expect(missing.code).toBe(OBS_RELAY_CLOSE.authFailed);
    expect(missing.reason).toMatch(/password file is missing/);

    writePassword(LOCAL_PASSWORD);
    await local.close();
    const down = await phone().closed;
    expect(down.code).toBe(OBS_RELAY_CLOSE.unreachable);
    expect(down.reason).toMatch(/CTD OBS on the server isn't answering/);
    expect(down.reason).not.toMatch(/127\.0\.0\.1/);
  });

  it('a picked desktop OBS that is not connected is 4100, never the local one in its place', async () => {
    serverMode();
    const ph = picking(DESKTOP_ID); // registered, but no uplink
    const c = await ph.closed;
    expect(c.code).toBe(OBS_RELAY_CLOSE.notConfigured);
    expect(c.reason).toMatch(/isn't connected/);
    expect(local.sockets).toHaveLength(0);
  });
});

describe('server mode off', () => {
  it('off means inert: the admin\'s status (GET /api/obs-relay) has no `local`, with no CTD OBS bound and with it switched off', async () => {
    const keys = ['detectedHost', 'hasPassword', 'host', 'port', 'reportedBy', 'serverEnabled', 'sessions', 'uplinks', 'via'];
    // No CTD OBS bound to the services (a Relay that is not Relay Pro Max): the answer as it was.
    expect(Object.keys(await obsRelayFor(t.services).status()).sort()).toEqual(keys);
    serverMode(false);
    const off = await obsRelayFor(t.services).status();
    expect('local' in off).toBe(false);
    expect(Object.keys(off).sort()).toEqual(keys);
    // Switched on it is there.
    serverMode();
    expect((await obsRelayFor(t.services).status()).local).toMatchObject({ appId: LOCAL_OBS_APP_ID, enabled: true, running: true, sessions: 0 });
  });

  it('behaves as before (uplink), and the local CTD OBS cannot be picked', async () => {
    serverMode(false);
    await plugin().welcomed();
    const ph = phone();
    await ph.identify();
    expect(await ph.who()).toBe('desktop');
    expect((await obsRelayFor(t.services).status()).via).toBe('uplink');
    expect('local' in (await obsRelayFor(t.services).status())).toBe(false);
    expect(await picking(LOCAL_OBS_APP_ID).rejected).toBe(404);
    expect(local.sockets).toHaveLength(0);
  });

  it('server mode turned off mid-show: new phones go back to the uplink', async () => {
    const l = serverMode();
    await plugin().welcomed();
    const before = phone();
    await before.identify();
    expect(await before.who()).toBe('server');
    l.configure({ enabled: false, port: local.port, passwordFile });
    const after = phone();
    await after.identify();
    expect(await after.who()).toBe('desktop');
  });
});

describe('server mode on, CTD OBS not running yet', () => {
  it('phones keep the desktop uplink as the default until it runs; it can still be picked (4101 while it is down)', async () => {
    serverMode(true, false);
    await plugin().welcomed();
    const ph = phone();
    await ph.identify();
    expect(await ph.who()).toBe('desktop');
    expect((await obsRelayFor(t.services).status()).local).toMatchObject({ enabled: true, running: false });
    expect((await targets()).items.map((i) => [i.appId, i.default])).toEqual([
      [LOCAL_OBS_APP_ID, false],
      [DESKTOP_ID, true],
    ]);
    await local.close();
    const down = await picking(LOCAL_OBS_APP_ID).closed;
    expect(down.code).toBe(OBS_RELAY_CLOSE.unreachable);
    expect(down.reason).toMatch(/isn't answering/);
  });
});

describe('which OBS a phone may pick (profile rules from #49 kept)', () => {
  it('GET /obs/targets lists the server first as the default, then the desktop OBSes the phone may use', async () => {
    await plugin().welcomed();
    serverMode(false);
    expect((await targets()).items).toEqual([expect.objectContaining({ appId: DESKTOP_ID, kind: 'desktop', default: true })]);
    serverMode();
    const { status, items } = await targets();
    expect(status).toBe(200);
    expect(items.map((i) => [i.appId, i.kind, i.default])).toEqual([
      [LOCAL_OBS_APP_ID, 'server', true],
      [DESKTOP_ID, 'desktop', false],
    ]);
    const noScope = t.token(['status:read'], 'reader');
    expect((await t.app.inject({ method: 'GET', url: '/api/v1/obs/targets', headers: { authorization: `Bearer ${noScope}` } })).statusCode).toBe(403);
  });

  it('a profile’s phone may pick its profile’s or an every-profile plugin, never another profile’s', async () => {
    serverMode();
    const club = t.addProfile('Club');
    const studio = t.addProfile('Studio');
    const clubPlugin = t.token(['apps:write', 'obs:write'], 'Club plugin', club.id);
    expect((await register(clubPlugin, 'ctd-obs-plugin-club', 'Club PC')).statusCode).toBe(200);
    await plugin(clubPlugin, 'ctd-obs-plugin-club').welcomed();

    const clubPhone = t.token(['obs:control'], 'club phone', club.id);
    const studioPhone = t.token(['obs:control'], 'studio phone', studio.id);
    const ok = picking('ctd-obs-plugin-club', clubPhone);
    await ok.identify();
    expect(await ok.who()).toBe('desktop');

    expect(await picking('ctd-obs-plugin-club', studioPhone).rejected).toBe(403);
    expect(await picking('ctd-obs-plugin-club').rejected).toBe(403); // every-profile phone, profile-limited plugin
    expect((await targets(studioPhone)).items.map((i) => i.appId)).toEqual([LOCAL_OBS_APP_ID]);
    expect((await targets(clubPhone)).items.map((i) => i.appId)).toEqual([LOCAL_OBS_APP_ID, 'ctd-obs-plugin-club']);

    // The local CTD OBS serves every profile, like a dialled OBS.
    const viaServer = picking(LOCAL_OBS_APP_ID, studioPhone);
    await viaServer.identify();
    expect(await viaServer.who()).toBe('server');
  });

  it('an every-profile phone may pick the default profile’s plugin', async () => {
    serverMode();
    const mainPlugin = t.token(['apps:write', 'obs:write'], 'Main plugin', DEFAULT_PROFILE_ID);
    expect((await register(mainPlugin, 'ctd-obs-plugin-main', 'Main PC')).statusCode).toBe(200);
    await plugin(mainPlugin, 'ctd-obs-plugin-main').welcomed();
    const ph = picking('ctd-obs-plugin-main');
    await ph.identify();
    expect(await ph.who()).toBe('desktop');
  });

  it('refuses a malformed or unknown app id, and a token without obs:control', async () => {
    serverMode();
    expect(await picking('Not_An_Id').rejected).toBe(400);
    expect(await picking('ctd-obs-plugin-nowhere').rejected).toBe(404);
    expect(await picking(LOCAL_OBS_APP_ID, t.token(['status:read'], 'reader')).rejected).toBe(403);
  });

  it(`counts both routes towards the ${MAX_SOCKETS_PER_TOKEN} sockets a token may hold`, async () => {
    serverMode();
    const open: Peer[] = [];
    for (let i = 0; i < MAX_SOCKETS_PER_TOKEN; i++) {
      const p = i % 2 ? phone() : picking(LOCAL_OBS_APP_ID);
      await p.identify();
      open.push(p);
    }
    expect(await picking(LOCAL_OBS_APP_ID).rejected).toBe(429);
    expect(await phone().rejected).toBe(429);
  });
});

describe('the built-in app id', () => {
  it('no token can register ctd-obs-server (no app can pose as the server’s OBS)', async () => {
    const res = await register(pluginToken, LOCAL_OBS_APP_ID, 'Imposter');
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'app_owned' });
    expect(t.services.apps.get(LOCAL_OBS_APP_ID)).toBeNull();
  });

  it('the seam for the built-in token lets nobody in yet, and its name is the seams page\'s', () => {
    expect(LOCAL_OBS_APP_ID).toBe('ctd-obs-server');
    expect(LOCAL_OBS_TOKEN_NAME).toBe('Relay Pro Max OBS (built in)');
    for (const tk of t.repos.apiTokens.list()) expect(mayRegisterLocalObs(tk)).toBe(false);
    // No token of that name exists: this lane issues none.
    expect(t.repos.apiTokens.list().some((tk) => tk.name === LOCAL_OBS_TOKEN_NAME)).toBe(false);
  });

  it('no OBS uplink under the reserved id, also for an app that registered it before it was reserved', async () => {
    const token = t.token(['apps:write', 'obs:write'], 'old app');
    const tokenId = t.repos.apiTokens.list().find((x) => x.name === 'old app')!.id;
    // As a Relay before this revision stored it.
    t.repos.connectedApps.upsert({ id: LOCAL_OBS_APP_ID, name: 'Old app', kind: 'ctd-obs-plugin', version: null, tokenId, profileId: null, resources: [], capabilities: [] } as never);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/v1/apps/${LOCAL_OBS_APP_ID}/obs/uplink`, [OBS_UPLINK_SUBPROTOCOL], { headers: { authorization: `Bearer ${token}` } });
    const status = await new Promise<number>((resolve) => {
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      ws.on('open', () => resolve(101));
      ws.on('error', () => {});
    });
    ws.terminate();
    expect(status).toBe(409);
    expect(obsRelayFor(t.services).uplinks.list()).toHaveLength(0);
    await serverMode();
    expect((await targets()).items.map((i) => [i.appId, i.kind])).toEqual([[LOCAL_OBS_APP_ID, 'server']]); // one OBS under the id
  });

  it('LAN phones may open the picked socket over the plain-HTTP port', () => {
    expect(isLanUpgradePath(`/api/v1/apps/${LOCAL_OBS_APP_ID}/obs/socket`)).toBe(true);
    expect(isLanUpgradePath(`/api/v1/apps/${DESKTOP_ID}/obs/socket?x=1`)).toBe(true);
    expect(isLanUpgradePath('/api/v1/apps/x/obs/elsewhere')).toBe(false);
  });
});
