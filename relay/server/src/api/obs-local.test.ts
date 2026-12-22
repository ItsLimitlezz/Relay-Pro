// RELAY MAX, R3 (docs/API.md §12.4, API 1.23): phones reach the CTD OBS that runs inside Relay
// Pro (server mode) on loopback, with the password R1's supervisor writes to its file, and can still
// pick a desktop CTD OBS connected by uplink.
//
// Everything Relay knows of the child here is R1's own service (createObs through startTestObs:
// its switch, its state, its port and its password file), as in production; there is no second
// implementation of any of it. Real sockets throughout: a fake obs-websocket where the child's
// would listen, another behind a fake CTD OBS plugin for the uplink path. The real stand-in CTD OBS
// under the real supervisor is obs-local.e2e.test.ts.

import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import { DEFAULT_PROFILE_ID } from '../../../shared/types.js';
import { bindObs } from '../studio/obs.js';
import { startTestObs, type TestObs } from '../studio/obs-test-helpers.js';
import { freePort, waitFor } from '../studio/test-helpers.js';
import { isLanUpgradePath } from '../tls/http-listener.js';
import { FakeObs, FakePlugin, Peer } from './obs-fake/test-helpers.js';
import {
  assertLoopback,
  chooseObs,
  dialIsLocalChild,
  isLoopbackHost,
  LOCAL_OBS_APP_ID,
  LOCAL_OBS_HOST,
  LOCAL_OBS_TOKEN_NAME,
  LocalObs,
  LocalObsNotLoopbackError,
  mayRegisterLocalObs,
  type ObsChoice,
  type ObsReach,
} from './obs-local.js';
import { LOCAL_ALLOWED_VENDOR_REQUESTS, vendorRequestAllowed } from './obs-local-requests.js';
import { LOCAL_AUTH_FAILED_TEXT, LOCAL_NO_PASSWORD_TEXT, LOCAL_UNREACHABLE_TEXT, MAX_SOCKETS_PER_TOKEN, OBS_RELAY_CLOSE, OBS_RELAY_SETTINGS_KEY, OBS_SUBPROTOCOL, ObsRelay, obsRelayFor } from './obs-relay.js';
import { OBS_UPLINK_SUBPROTOCOL } from './obs-uplink.js';
import { createTestApi, silentLog, type TestApi } from './test-helpers.js';

const DESKTOP_PASSWORD = 'desktop-obs-password';
const DESKTOP_ID = 'ctd-obs-plugin-studio';
/** A password as R1 writes one: 32 random bytes, base64url. */
const newPassword = () => crypto.randomBytes(32).toString('base64url');

let t: TestApi;
let port: number;
let dir: string;
/** Where the child's obs-websocket would listen. Its password is whatever R1's file holds. */
let local: FakeObs;
let desktop: FakeObs;
let child: TestObs | null;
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
const relay = () => obsRelayFor(t.services);
/** How a socket ended, or null if it is still open after `ms`. */
const closedWithin = (p: Peer, ms = 400) => Promise.race([p.closed, new Promise<null>((r) => setTimeout(() => r(null), ms))]);

/**
 * Server mode: R1's CTD OBS service bound to the app's services, as main() binds it, with the fake
 * obs-websocket on its port. `toggle`: switched on with the Settings toggle (so it can be switched
 * off again) instead of RELAY_PRO_OBS=1. `on: false`: bound, and off.
 */
async function serverMode(opts: { on?: boolean; toggle?: boolean } = {}): Promise<TestObs> {
  child = await startTestObs({
    dataDir: dir,
    webPort: await freePort(),
    wsPort: local.port,
    users: () => [],
    ...(opts.on === false ? { on: false } : {}),
    ...(opts.toggle ? { settings: t.repos.settings } : {}),
  });
  bindObs(t.services, child.obs);
  // The child reads the password from the file R1 wrote; so does this stand-in for it.
  local.password = child.obs.wsPassword();
  return child;
}

/** Another password in R1's file (0600, as R1 writes it). */
function writePasswordFile(text: string): void {
  fs.writeFileSync(child!.obs.config.passwordFile, text, { mode: 0o600 });
}

const targets = async (token = phoneToken) => {
  const res = await t.app.inject({ method: 'GET', url: '/api/v1/obs/targets', headers: { authorization: `Bearer ${token}` } });
  return { status: res.statusCode, items: (res.json() as { items: { appId: string; kind: string; default: boolean; profileId: string | null }[] }).items };
};

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctd-obs-local-'));
  local = new FakeObs('server', null);
  desktop = new FakeObs('desktop', DESKTOP_PASSWORD);
  await Promise.all([local.ready(), desktop.ready()]);
  child = null;
  t = await createTestApi();
  await t.app.listen({ port: 0, host: '127.0.0.1' });
  port = (t.app.server.address() as AddressInfo).port;
  pluginToken = t.token(['apps:write', 'obs:write'], 'CTD OBS plugin');
  phoneToken = t.token(['status:read', 'obs:control'], 'CTD Live mobile');
  expect((await register(pluginToken)).statusCode).toBe(200);
  // Nothing to dial: only the local CTD OBS and the uplink can reach an OBS.
  await relay().configure({ host: null, port: 4455, password: null });
});

afterEach(async () => {
  for (const p of peers.splice(0)) p.ws.terminate();
  for (const p of plugins.splice(0)) p.ws.terminate();
  await t.close();
  await child?.obs.stop();
  await local.close();
  await desktop.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// The one function that decides
// ---------------------------------------------------------------------------

describe('chooseObs: which OBS a session reaches, for every combination', () => {
  const CHILD_PORT = 4455;
  const LOCAL = {
    off: { enabled: false, running: false, port: CHILD_PORT },
    down: { enabled: true, running: false, port: CHILD_PORT },
    running: { enabled: true, running: true, port: CHILD_PORT },
  } as const;
  const DIAL = {
    none: null,
    lan: { host: '192.0.2.42', port: 4455 },
    // Where "OBS streams from" once the child sends its feeds over loopback, at the child's own port.
    child: { host: '127.0.0.1', port: CHILD_PORT },
    // A desktop OBS on the same machine as Relay (a development machine), on another port.
    sameMachine: { host: '127.0.0.1', port: 4456 },
  } as const;
  type LocalKey = keyof typeof LOCAL;
  type DialKey = keyof typeof DIAL;
  const reach = (l: LocalKey, uplink: boolean, d: DialKey, pick: ObsReach['pick'] = null): ObsReach => ({ local: LOCAL[l], uplink, dial: DIAL[d], pick });
  const answer = (c: ObsChoice): string => c.via ?? c.why;

  // Every combination of the three things that can be reached, with no pick: 3 × 2 × 4 = 24.
  const TABLE: [LocalKey, boolean, DialKey, string][] = [
    // Server mode off: what it was before Relay Max (uplink, else dial-in, else nothing).
    ['off', false, 'none', 'none'],
    ['off', false, 'lan', 'dial'],
    ['off', false, 'child', 'dial'], // with server mode off there is no child: loopback is dialled as before
    ['off', false, 'sameMachine', 'dial'],
    ['off', true, 'none', 'uplink'],
    ['off', true, 'lan', 'uplink'],
    ['off', true, 'child', 'uplink'],
    ['off', true, 'sameMachine', 'uplink'],
    // Server mode on, the child not running: the uplink, then dial-in, but never dial-in to the child.
    ['down', false, 'none', 'local-down'],
    ['down', false, 'lan', 'dial'],
    ['down', false, 'child', 'local-down'],
    ['down', false, 'sameMachine', 'dial'],
    ['down', true, 'none', 'uplink'],
    ['down', true, 'lan', 'uplink'],
    ['down', true, 'child', 'uplink'],
    ['down', true, 'sameMachine', 'uplink'],
    // Server mode on and the child running: the local one first, whatever else is there.
    ['running', false, 'none', 'local'],
    ['running', false, 'lan', 'local'],
    ['running', false, 'child', 'local'],
    ['running', false, 'sameMachine', 'local'],
    ['running', true, 'none', 'local'],
    ['running', true, 'lan', 'local'],
    ['running', true, 'child', 'local'],
    ['running', true, 'sameMachine', 'local'],
  ];

  it.each(TABLE)('server mode %s, uplink %s, dial-in %s, no pick → %s', (l, uplink, d, expected) => {
    expect(answer(chooseObs(reach(l, uplink, d)))).toBe(expected);
  });

  it('the table has every combination once', () => {
    const keys = TABLE.map(([l, u, d]) => `${l}/${u}/${d}`);
    expect(new Set(keys).size).toBe(Object.keys(LOCAL).length * 2 * Object.keys(DIAL).length);
    expect(keys).toHaveLength(24);
  });

  it('a picked OBS is that one or nothing, in every one of those combinations (48 more)', () => {
    for (const [l, uplink, d] of TABLE) {
      // The server's: only while it runs; 4101 while it is down, 4100 with server mode off. Never an uplink or dial-in in its place.
      expect(answer(chooseObs(reach(l, uplink, d, 'local'))), `pick local: ${l}/${uplink}/${d}`).toBe(l === 'running' ? 'local' : l === 'down' ? 'local-down' : 'local-off');
      // A desktop's uplink: only while it is connected. Never the server's or dial-in in its place.
      expect(answer(chooseObs(reach(l, uplink, d, 'uplink'))), `pick uplink: ${l}/${uplink}/${d}`).toBe(uplink ? 'uplink' : 'picked-gone');
    }
  });

  it('an impossible input (running while server mode is off) is still off', () => {
    expect(answer(chooseObs({ local: { enabled: false, running: true, port: CHILD_PORT }, uplink: false, dial: null, pick: null }))).toBe('none');
    expect(answer(chooseObs({ local: { enabled: false, running: true, port: CHILD_PORT }, uplink: false, dial: null, pick: 'local' }))).toBe('local-off');
  });

  it('dial-in to the child is told from dial-in to another OBS by loopback and the child\'s port', () => {
    expect(dialIsLocalChild({ local: LOCAL.down, dial: { host: '::1', port: CHILD_PORT } })).toBe(true);
    expect(dialIsLocalChild({ local: LOCAL.down, dial: { host: 'localhost', port: CHILD_PORT } })).toBe(true);
    expect(dialIsLocalChild({ local: LOCAL.down, dial: { host: '192.0.2.42', port: CHILD_PORT } })).toBe(false);
    expect(dialIsLocalChild({ local: LOCAL.down, dial: { host: '127.0.0.1', port: CHILD_PORT + 1 } })).toBe(false);
    expect(dialIsLocalChild({ local: LOCAL.off, dial: { host: '127.0.0.1', port: CHILD_PORT } })).toBe(false);
    expect(dialIsLocalChild({ local: LOCAL.down, dial: null })).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Loopback only
// ---------------------------------------------------------------------------

describe('the local dial connects to loopback and nowhere else', () => {
  it('isLoopbackHost: 127.0.0.0/8, ::1 in any spelling, localhost; nothing else', () => {
    for (const h of ['127.0.0.1', '127.9.9.9', '::1', '[::1]', '0:0:0:0:0:0:0:1', '::ffff:127.0.0.1', '::ffff:7f00:1', 'localhost', 'LOCALHOST']) expect(isLoopbackHost(h), h).toBe(true);
    for (const h of ['192.0.2.10', '198.51.100.7', '203.0.113.7', '0.0.0.0', '::', '2001:db8::1', '::ffff:192.0.2.10', 'overlay.example.com', 'localhost.overlay.example.com', '127.0.0.1.overlay.example.com', '', '1270.0.0.1']) {
      expect(isLoopbackHost(h), h).toBe(false);
    }
  });

  it('assertLoopback refuses any other host, and a port that is not one', () => {
    expect(() => assertLoopback({ host: LOCAL_OBS_HOST, port: 4455 })).not.toThrow();
    for (const host of ['192.0.2.10', 'overlay.example.com', '0.0.0.0', '']) expect(() => assertLoopback({ host, port: 4455 }), host).toThrow(LocalObsNotLoopbackError);
    for (const p of [0, -1, 65536, 4455.5, Number.NaN]) expect(() => assertLoopback({ host: LOCAL_OBS_HOST, port: p }), String(p)).toThrow(LocalObsNotLoopbackError);
    // The refusal names no address: it is logged.
    expect(new LocalObsNotLoopbackError().message).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
  });

  it('LocalObs only ever names 127.0.0.1, with R1\'s port', async () => {
    const c = await serverMode();
    const l = new LocalObs(() => c.obs);
    expect(l.target()).toEqual({ host: '127.0.0.1', port: local.port });
    expect(relay().local.target()).toEqual({ host: '127.0.0.1', port: c.obs.config.wsPort });
  });

  it('the relay makes no socket for a local target that is not loopback, whatever handed it that target', async () => {
    const c = await serverMode();
    const made: string[] = [];
    // A local link gone wrong: R1's service for everything, but a target somewhere else.
    const elsewhere = new (class extends LocalObs {
      override target() {
        return { host: '192.0.2.10', port: 4455 };
      }
    })(() => c.obs);
    const errors: unknown[] = [];
    const log = { ...silentLog, child: () => log, info: () => {}, warn: () => {}, error: (o: unknown) => errors.push(o) } as unknown as typeof silentLog;
    const r = new ObsRelay(
      { repos: t.repos, media: t.services.media, log },
      {
        local: elsewhere,
        createSocket: (url) => {
          made.push(url);
          return new WebSocket(`ws://127.0.0.1:${local.port}`, OBS_SUBPROTOCOL);
        },
      },
    );
    const result = await r.test();
    expect(made).toEqual([]);
    expect(result).toMatchObject({ ok: false, via: 'local' });
    expect(local.sockets).toHaveLength(0);

    // A phone's session the same: closed, nothing connected, and the log line holds no password.
    const front = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise((resolve) => front.once('listening', resolve));
    front.on('connection', (ws) => r.accept(ws, { id: 'tok', name: 'phone', scopes: ['obs:control'], profileId: null } as never, null));
    try {
      const ph = new Peer(new WebSocket(`ws://127.0.0.1:${(front.address() as AddressInfo).port}`));
      peers.push(ph);
      expect((await ph.closed).code).toBe(1011);
      expect(made).toEqual([]);
      expect(local.sockets).toHaveLength(0);
      expect(errors).toHaveLength(1);
      const logged = JSON.stringify(errors, (_k, v: unknown) => (v instanceof Error ? { name: v.name, message: v.message } : v));
      expect(logged).toContain('LocalObsNotLoopbackError');
      expect(logged).not.toContain(c.obs.wsPassword()!);
    } finally {
      r.closeAll();
      await new Promise((resolve) => front.close(resolve));
    }
  });
});

// ---------------------------------------------------------------------------
// R1 is the single source of truth
// ---------------------------------------------------------------------------

describe('LocalObs reads R1\'s service and keeps nothing', () => {
  it('server mode, the running state, the port and the password are R1\'s, read at every call', async () => {
    // No CTD OBS bound (tests, tools): server mode off.
    expect(relay().local.reach()).toEqual({ enabled: false, running: false, port: 0 });
    expect(relay().local.password()).toBeNull();

    const c = await serverMode({ toggle: true });
    const l = relay().local;
    expect(l.reach()).toEqual({ enabled: true, running: true, port: local.port });
    expect(l.port).toBe(c.obs.config.wsPort);
    expect(l.password()).toBe(c.obs.wsPassword());
    expect(l.password()).toBe(fs.readFileSync(c.obs.config.passwordFile, 'utf8').trim());

    // The child exits: restarting is not running.
    await c.crash();
    expect(c.obs.status().state).toBe('restarting');
    expect(l.reach()).toEqual({ enabled: true, running: false, port: local.port });
    // An admin's stop: on, and stopped.
    await c.obs.stopNow();
    expect(l.reach()).toMatchObject({ enabled: true, running: false });
    await c.obs.restart();
    await waitFor(() => c.obs.status().state === 'running', 5000, 'CTD OBS to run again');
    expect(l.running).toBe(true);
    // Switched off.
    await c.obs.setEnabled(false);
    expect(l.reach()).toEqual({ enabled: false, running: false, port: local.port });
    expect(l.enabled).toBe(false);
  });

  it('`starting` is not `running`: nothing is the default before the child answered /healthz', () => {
    let state = 'starting';
    const l = new LocalObs(() => ({ status: () => ({ enabled: true, state }), config: { wsPort: 4455 }, wsPassword: () => null }) as never);
    expect(l.reach()).toEqual({ enabled: true, running: false, port: 4455 });
    for (const s of ['restarting', 'stopped', 'disabled']) {
      state = s;
      expect(l.running, s).toBe(false);
    }
    state = 'running';
    expect(l.running).toBe(true);
  });

  it('the password is read from R1\'s file for each call, and is null when the file is not one Relay wrote', async () => {
    const c = await serverMode();
    const l = relay().local;
    const read = vi.spyOn(c.obs, 'wsPassword');
    const first = l.password();
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const next = newPassword();
    writePasswordFile(`${next}\n`);
    expect(l.password()).toBe(next);
    expect(read).toHaveBeenCalledTimes(2); // not remembered
    for (const bad of ['', '   \n', 'short', 'two words that are long enough to pass for one otherwise']) {
      writePasswordFile(bad);
      expect(l.password(), JSON.stringify(bad)).toBeNull();
    }
    fs.rmSync(c.obs.config.passwordFile);
    expect(l.password()).toBeNull();
  });

  it('the status of the local OBS holds no password and no path', async () => {
    const c = await serverMode();
    const ph = phone();
    await ph.identify();
    const text = JSON.stringify([await relay().status(), await relay().test(), (await targets()).items]);
    expect(text).not.toContain(c.obs.wsPassword()!);
    expect(text).not.toContain(c.obs.config.passwordFile);
    expect(text).not.toContain(dir);
  });
});

// ---------------------------------------------------------------------------
// Server mode on
// ---------------------------------------------------------------------------

describe('server mode: phones reach the local CTD OBS', () => {
  it('/obs/socket goes to the local CTD OBS on loopback, answering its challenge with R1\'s password', async () => {
    await serverMode();
    const ph = phone();
    const hello = await ph.identify();
    expect(hello.d.authentication).toBeUndefined(); // the phone never sees CTD OBS's challenge
    expect(await ph.who()).toBe('server');
    expect(local.identifies).toHaveLength(1);
    expect(local.identifies[0]).toMatchObject({ rpcVersion: 1, eventSubscriptions: 33 });
    expect(typeof local.identifies[0]!.authentication).toBe('string'); // Relay answered the challenge
    expect(desktop.sockets).toHaveLength(0);

    const status = await relay().status();
    expect(status.via).toBe('local');
    expect(status.local).toEqual({ appId: LOCAL_OBS_APP_ID, name: 'Switcher', enabled: true, running: true, port: local.port, sessions: 1 });
    expect(await relay().test()).toMatchObject({ ok: true, via: 'local', host: '127.0.0.1', port: local.port, uplink: null, obsVersion: '31.1.2' });
  });

  it('is the default even while a desktop CTD OBS is connected by uplink; picking the desktop one reaches it', async () => {
    await serverMode();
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

  it('hybrid: the desktop keeps its uplink while the server\'s is chosen, takes over while the child is down, and gives way again', async () => {
    const c = await serverMode();
    const p = plugin();
    await p.welcomed();
    const first = phone();
    await first.identify();
    expect(await first.who()).toBe('server');
    // Not disconnected, just not the one chosen.
    expect(p.ws.readyState).toBe(WebSocket.OPEN);
    expect((await relay().status()).uplinks.map((u) => u.appId)).toEqual([DESKTOP_ID]);
    expect((await relay().status()).via).toBe('local');

    await c.crash(); // the child is restarting
    const during = phone();
    await during.identify();
    expect(await during.who()).toBe('desktop');
    expect((await relay().status()).via).toBe('uplink');
    expect((await relay().status()).local).toMatchObject({ enabled: true, running: false });

    await c.obs.restart();
    await waitFor(() => c.obs.status().state === 'running', 5000, 'CTD OBS to run again');
    const after = phone();
    await after.identify();
    expect(await after.who()).toBe('server');
    expect(p.ws.readyState).toBe(WebSocket.OPEN);
    expect(await during.who()).toBe('desktop'); // a session already open stays where it is
  });

  it('a new password in R1\'s file applies to the next session', async () => {
    await serverMode();
    const first = phone();
    await first.identify();
    const rotated = newPassword();
    local.password = rotated;
    writePasswordFile(`${rotated}\n`);
    const second = phone();
    await second.identify();
    expect(await second.who()).toBe('server');
    expect(await first.who()).toBe('server'); // the session already open is untouched
  });

  it('gives the phone a reason when the child rejects the password, when there is no usable password file, and when the child does not answer', async () => {
    const c = await serverMode();
    // The child holds another password than the file (it read the file before it changed).
    local.password = newPassword();
    const wrong = phone();
    await wrong.next(); // the Hello, without a challenge
    wrong.send({ op: 1, d: { rpcVersion: 1 } });
    const c1 = await wrong.closed;
    expect(c1).toEqual({ code: OBS_RELAY_CLOSE.authFailed, reason: LOCAL_AUTH_FAILED_TEXT });
    expect(await relay().test()).toMatchObject({ ok: false, via: 'local', host: '127.0.0.1', port: local.port, error: LOCAL_AUTH_FAILED_TEXT });

    // No usable password file: closed before anything is dialled.
    const dialled = local.sockets.length;
    writePasswordFile('not one Relay wrote\n');
    expect(await phone().closed).toEqual({ code: OBS_RELAY_CLOSE.authFailed, reason: LOCAL_NO_PASSWORD_TEXT });
    fs.rmSync(c.obs.config.passwordFile);
    expect(await phone().closed).toEqual({ code: OBS_RELAY_CLOSE.authFailed, reason: LOCAL_NO_PASSWORD_TEXT });
    expect(local.sockets).toHaveLength(dialled);

    // The child's state says running, its obs-websocket does not answer.
    const again = newPassword();
    writePasswordFile(`${again}\n`);
    await local.close();
    const down = await phone().closed;
    expect(down).toEqual({ code: OBS_RELAY_CLOSE.unreachable, reason: LOCAL_UNREACHABLE_TEXT });
    expect(down.reason).not.toMatch(/127\.0\.0\.1/);
    // No reason ever holds the password.
    for (const r of [c1.reason, down.reason]) expect(r).not.toContain(again);
  });

  it('a picked desktop OBS that is not connected is 4100, never the local one in its place', async () => {
    await serverMode();
    const ph = picking(DESKTOP_ID); // registered, but no uplink
    const c = await ph.closed;
    expect(c.code).toBe(OBS_RELAY_CLOSE.notConfigured);
    expect(c.reason).toMatch(/isn't connected/);
    expect(local.sockets).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Server mode on, the child not running
// ---------------------------------------------------------------------------

describe('what a phone may ask of the CTD OBS on this server', () => {
  const ask = async (ph: Peer, requestType: string, extra: Record<string, unknown> = {}) => {
    const requestId = crypto.randomUUID();
    ph.send({ op: 6, d: { requestType, requestId, ...extra } });
    for (;;) {
      const m = await ph.next();
      if (m.op === 7 && m.d.requestId === requestId) return m.d as { requestType: string; requestStatus: { result: boolean; code: number; comment?: string } };
    }
  };

  it('running a show passes; settings, files, outputs, hotkeys and vendor requests never reach the child', async () => {
    await serverMode();
    const ph = phone();
    await ph.identify();
    expect((await ask(ph, 'SetCurrentProgramScene', { requestData: { sceneName: 'Main' } })).requestStatus).toEqual({ result: true, code: 100 });
    expect((await ask(ph, 'GetSceneList')).requestStatus.result).toBe(true);
    expect(local.requests).toEqual(['SetCurrentProgramScene', 'GetSceneList']);

    const refused = [
      'SetStreamServiceSettings',
      'GetStreamServiceSettings',
      'SetRecordDirectory',
      'SaveSourceScreenshot',
      'CreateInput',
      'SetInputSettings',
      'GetInputSettings',
      'SetSourceFilterSettings',
      'SetCurrentSceneTransitionSettings',
      'SetOutputSettings',
      'StartOutput',
      'StartRecord',
      'StartStream',
      'StopStream',
      'TriggerHotkeyByName',
      'TriggerHotkeyByKeySequence',
      'CallVendorRequest',
      'BroadcastCustomEvent',
      'SetPersistentData',
      'SetProfileParameter',
      'OpenSourceProjector',
      'getversion', // exact names only
      'Echo',
    ];
    for (const type of refused) {
      const res = await ask(ph, type, { requestData: { anything: '/data/app.db' } });
      expect(res.requestStatus, type).toMatchObject({ result: false, code: 703 });
      expect(res.requestStatus.comment, type).toContain(type);
      expect(res.requestType).toBe(type);
    }
    expect(local.requests).toEqual(['SetCurrentProgramScene', 'GetSceneList']); // none of them arrived
    expect((await ask(ph, 'GetStreamStatus')).requestStatus.result).toBe(true); // the session goes on
  });

  it('a batch runs whole or not at all, and a missing or non-string request type is refused', async () => {
    await serverMode();
    const ph = phone();
    await ph.identify();
    const batch = async (requests: unknown[]) => {
      const requestId = crypto.randomUUID();
      ph.send({ op: 8, d: { requestId, haltOnFailure: false, requests } } as never);
      for (;;) {
        const m = await ph.next();
        if (m.op === 9 && m.d.requestId === requestId) return m.d.results as { requestType: string; requestStatus: { result: boolean; code: number } }[];
      }
    };
    const ok = await batch([{ requestType: 'SetCurrentPreviewScene' }, { requestType: 'Sleep', requestData: { sleepMillis: 50 } }, { requestType: 'TriggerStudioModeTransition' }]);
    expect(ok.map((r) => r.requestStatus.result)).toEqual([true, true, true]);
    expect(local.requests).toEqual(['SetCurrentPreviewScene', 'Sleep', 'TriggerStudioModeTransition']);

    const mixed = await batch([{ requestType: 'GetSceneList', requestId: 'a' }, { requestType: 'SetRecordDirectory', requestId: 'b' }, { requestId: 'c' }, 7]);
    expect(mixed.map((r) => r.requestStatus)).toEqual(Array(4).fill(expect.objectContaining({ result: false, code: 703 })));
    expect(local.requests).toHaveLength(3); // nothing of the second batch arrived

    expect((await ask(ph, 'Sleep')).requestStatus.code).toBe(703); // outside a batch it is not a request
    ph.send({ op: 6, d: { requestId: 'x' } });
    expect((await ph.next()).d.requestStatus).toMatchObject({ result: false, code: 703 });
    expect(local.requests).toHaveLength(3);
  });

  it('the child gets the frame as Relay read it, so it cannot read another request in it than the one checked', async () => {
    await serverMode();
    const ph = phone();
    await ph.identify();
    // Two requestType keys: a parser that takes the first would run SetRecordDirectory.
    ph.ws.send('{"op":6,"d":{"requestType":"SetRecordDirectory","requestId":"dup","requestType":"GetVersion"}}');
    expect((await ph.next()).d).toMatchObject({ requestId: 'dup', requestType: 'GetVersion' });
    expect(local.frames).toEqual(['{"op":6,"d":{"requestType":"GetVersion","requestId":"dup"}}']);
  });

  it('a frame Relay cannot read ends the session: binary, not JSON, not a client op', async () => {
    await serverMode();
    for (const frame of [Buffer.from([0x82, 0xa2]), 'not json', '[6]', '{"op":"6","d":{}}', '{"op":6}', '{"op":1,"d":{"rpcVersion":1}}', '{"op":7,"d":{}}', `{"op":8,"d":{"requests":[${Array(101).fill('{"requestType":"GetVersion"}').join(',')}]}}`]) {
      const ph = phone();
      await ph.identify();
      ph.ws.send(frame, { binary: Buffer.isBuffer(frame) });
      expect((await ph.closed).code, String(frame).slice(0, 30)).toBe(4002);
    }
    expect(local.requests).toEqual([]);
    // Reidentify (event subscriptions) is a client op and passes.
    const ph = phone();
    await ph.identify();
    ph.send({ op: 3, d: { eventSubscriptions: 1 } });
    expect(await ph.who()).toBe('server');
  });

  it('a desktop OBS still gets obs-websocket unchanged', async () => {
    await serverMode();
    await plugin().welcomed();
    const ph = picking(DESKTOP_ID);
    await ph.identify();
    expect((await ask(ph, 'SetRecordDirectory')).requestStatus).toEqual({ result: true, code: 100 });
    expect(desktop.requests).toEqual(['SetRecordDirectory']);
  });
});

describe('vendor requests to the CTD OBS on this server', () => {
  it('the list is the documented vertical-preview contract, read-only plus the multiview lease, and nothing else', () => {
    expect(Object.fromEntries([...LOCAL_ALLOWED_VENDOR_REQUESTS].map(([vendor, types]) => [vendor, [...types].sort()]))).toEqual({
      ctd: ['GetKeepScenesLive', 'GetProgramScenes', 'KeepScenesLive', 'ReleaseScenesLive'],
      'aitum-vertical-canvas': ['current_scene', 'get_scenes', 'status', 'version'],
    });
    for (const requestType of ['switch_scene', 'start_streaming', 'stop_streaming', 'toggle_streaming', 'start_recording', 'stop_recording', 'start_backtrack', 'save_backtrack', 'start_virtual_camera', 'update_stream_key', 'update_stream_server', 'add_chapter', 'pause', 'unpause']) {
      expect(vendorRequestAllowed({ vendorName: 'aitum-vertical-canvas', requestType }), requestType).toBe(false);
    }
    expect(vendorRequestAllowed({ vendorName: 'ctd', requestType: 'SetAnything' })).toBe(false);
    expect(vendorRequestAllowed({ vendorName: 'obs-browser', requestType: 'emit_event' })).toBe(false);
  });

  it('through the relay: a listed vendor request reaches the child as Relay read it, an unlisted one is answered 703', async () => {
    await serverMode();
    const ph = phone();
    await ph.identify();
    const call = async (requestData: Record<string, unknown>) => {
      const requestId = crypto.randomUUID();
      ph.send({ op: 6, d: { requestType: 'CallVendorRequest', requestId, requestData } });
      for (;;) {
        const m = await ph.next();
        if (m.op === 7 && m.d.requestId === requestId) return m.d.requestStatus as { result: boolean; code: number };
      }
    };
    expect(await call({ vendorName: 'ctd', requestType: 'GetProgramScenes' })).toMatchObject({ result: true });
    expect(await call({ vendorName: 'aitum-vertical-canvas', requestType: 'current_scene' })).toMatchObject({ result: true });
    expect(local.requests).toEqual(['CallVendorRequest', 'CallVendorRequest']);
    expect(await call({ vendorName: 'aitum-vertical-canvas', requestType: 'update_stream_key', requestData: { stream_key: 'placeholder' } })).toMatchObject({ result: false, code: 703 });
    expect(await call({ vendorName: 'aitum-vertical-canvas', requestType: 'switch_scene', requestData: { scene: 'x' } })).toMatchObject({ result: false, code: 703 });
    expect(await call({ vendorName: 'ctd' })).toMatchObject({ result: false, code: 703 });
    expect(local.requests).toHaveLength(2); // none of the three arrived
  });

  it('only an exact, listed vendorName and requestType pair is allowed', () => {
    const allowed = new Map([['ctd', new Set(['GetProgramScenes'])]]);
    expect(vendorRequestAllowed({ vendorName: 'ctd', requestType: 'GetProgramScenes' }, allowed)).toBe(true);
    expect(vendorRequestAllowed({ vendorName: 'ctd', requestType: 'GetProgramScenes', requestData: { any: 1 } }, allowed)).toBe(true);
    for (const data of [{ vendorName: 'ctd', requestType: 'switch_scene' }, { vendorName: 'other', requestType: 'GetProgramScenes' }, { vendorName: 'CTD', requestType: 'GetProgramScenes' }, { vendorName: 'ctd' }, { requestType: 'GetProgramScenes' }, { vendorName: ['ctd'], requestType: 'GetProgramScenes' }, { vendorName: 'toString', requestType: 'GetProgramScenes' }, null, 'ctd', []]) {
      expect(vendorRequestAllowed(data, allowed), JSON.stringify(data)).toBe(false);
    }
  });
});

describe('server mode on, CTD OBS not running', () => {
  it('the local OBS is not dialled: not by default, not when picked, though something listens on its port', async () => {
    const c = await serverMode();
    await c.crash();
    // The fake obs-websocket still listens on the child's port: only R1's state keeps Relay away.
    const byDefault = await phone().closed;
    expect(byDefault).toEqual({ code: OBS_RELAY_CLOSE.unreachable, reason: LOCAL_UNREACHABLE_TEXT });
    const picked = await picking(LOCAL_OBS_APP_ID).closed;
    expect(picked).toEqual({ code: OBS_RELAY_CLOSE.unreachable, reason: LOCAL_UNREACHABLE_TEXT });
    expect(local.sockets).toHaveLength(0);

    // Says so where Relay reports how it reaches OBS: no way right now, the server's is the one that is down.
    expect((await relay().status()).via).toBeNull();
    expect((await relay().status()).local).toMatchObject({ enabled: true, running: false, sessions: 0 });
    expect(await relay().test()).toEqual({ ok: false, via: 'local', host: '127.0.0.1', port: local.port, error: LOCAL_UNREACHABLE_TEXT });
    expect(local.sockets).toHaveLength(0);

    // An admin's stop is the same; so is the state changing between the choice and the dial.
    await c.obs.stopNow();
    expect((await picking(LOCAL_OBS_APP_ID).closed).code).toBe(OBS_RELAY_CLOSE.unreachable);
    expect(local.sockets).toHaveLength(0);
  });

  it('the state is checked again where the dial is made (it can change after the choice)', async () => {
    const c = await serverMode();
    const r = relay();
    const route = await r.route(null);
    expect(route?.via).toBe('local');
    await c.crash();
    // The route chosen a moment ago is not dialled now.
    await expect((r as unknown as { open(route: unknown): Promise<unknown> }).open(route)).rejects.toMatchObject({ closeCode: OBS_RELAY_CLOSE.unreachable, message: LOCAL_UNREACHABLE_TEXT });
    expect(local.sockets).toHaveLength(0);
  });

  it('phones keep the desktop uplink as the default until it runs; picking the server\'s is 4101', async () => {
    const c = await serverMode();
    await c.crash();
    await plugin().welcomed();
    const ph = phone();
    await ph.identify();
    expect(await ph.who()).toBe('desktop');
    expect((await relay().status()).local).toMatchObject({ enabled: true, running: false });
    expect((await targets()).items.map((i) => [i.appId, i.default])).toEqual([
      [LOCAL_OBS_APP_ID, false],
      [DESKTOP_ID, true],
    ]);
    const down = await picking(LOCAL_OBS_APP_ID).closed;
    expect(down).toEqual({ code: OBS_RELAY_CLOSE.unreachable, reason: LOCAL_UNREACHABLE_TEXT });
    expect(local.sockets).toHaveLength(0);
  });

  it('dial-in comes after the uplink, and never reaches the child: its port on loopback is the local link\'s only', async () => {
    const c = await serverMode();
    await c.crash();
    // Where "OBS last streamed from" once the child sends its feeds over loopback, and the child's own port.
    t.repos.settings.set(OBS_RELAY_SETTINGS_KEY, { host: null, port: local.port, lastSeenHost: '127.0.0.1' });
    const ph = phone();
    expect(await closedWithin(ph)).toEqual({ code: OBS_RELAY_CLOSE.unreachable, reason: LOCAL_UNREACHABLE_TEXT });
    expect(local.sockets).toHaveLength(0);
    expect(await relay().test()).toMatchObject({ ok: false, via: 'local', error: LOCAL_UNREACHABLE_TEXT });
    expect(local.sockets).toHaveLength(0);

    // Another OBS is dialled as before while the child is down (dial-in is last in the order): here a
    // desktop OBS on Relay's own machine, on another port than the child's.
    const other = new FakeObs('same machine', null);
    await other.ready();
    try {
      t.repos.settings.set(OBS_RELAY_SETTINGS_KEY, { host: '127.0.0.1', port: other.port, lastSeenHost: null });
      expect((await relay().status()).via).toBe('dial');
      const ph2 = phone();
      await ph2.identify();
      expect(await ph2.who()).toBe('same machine');
      expect(local.sockets).toHaveLength(0);
    } finally {
      await other.close();
    }
  });

  it('a desktop that says sharing is off does not hide that the server\'s OBS is the one that is down', async () => {
    const c = await serverMode();
    await c.crash();
    const tokenId = t.repos.apiTokens.list().find((x) => x.name === 'CTD OBS plugin')!.id;
    await relay().reportFromPlugin({ appId: DESKTOP_ID, tokenId, appName: 'Studio PC', enabled: false, port: 4455, authRequired: false, host: null });
    expect(await phone().closed).toEqual({ code: OBS_RELAY_CLOSE.unreachable, reason: LOCAL_UNREACHABLE_TEXT });
  });
});

// ---------------------------------------------------------------------------
// Server mode off: what it was
// ---------------------------------------------------------------------------

describe('server mode off', () => {
  it('no CTD OBS bound: the status has no `local`, nothing is dialled, and the id cannot be picked', async () => {
    const status = await relay().status();
    expect('local' in status).toBe(false);
    expect(Object.keys(status).sort()).toEqual(['detectedHost', 'hasPassword', 'host', 'port', 'reportedBy', 'serverEnabled', 'sessions', 'uplinks', 'via']);
    expect(status.via).toBeNull();
    expect(await relay().test()).toMatchObject({ ok: false, via: null, host: null });
    const none = await phone().closed;
    expect(none.code).toBe(OBS_RELAY_CLOSE.notConfigured);
    expect(none.reason).toMatch(/doesn't know OBS's address yet/); // the text it always had
    expect(await picking(LOCAL_OBS_APP_ID).rejected).toBe(404);
    expect((await targets()).items).toEqual([]);
    expect(local.sockets).toHaveLength(0);
  });

  it('CTD OBS bound and switched off: the same, and R1 wrote no password to read', async () => {
    const c = await serverMode({ on: false });
    expect(c.obs.status()).toMatchObject({ enabled: false, state: 'disabled' });
    const status = await relay().status();
    expect('local' in status).toBe(false);
    expect(relay().local.password()).toBeNull();
    expect(fs.readdirSync(dir)).toEqual([]); // off means inert: R1 wrote nothing, and neither did the local link
    expect((await phone().closed).code).toBe(OBS_RELAY_CLOSE.notConfigured);
    expect(await picking(LOCAL_OBS_APP_ID).rejected).toBe(404);
    expect(local.sockets).toHaveLength(0);
  });

  it('behaves as before (uplink), and the local CTD OBS cannot be picked', async () => {
    await serverMode({ on: false });
    await plugin().welcomed();
    const ph = phone();
    await ph.identify();
    expect(await ph.who()).toBe('desktop');
    expect((await relay().status()).via).toBe('uplink');
    expect('local' in (await relay().status())).toBe(false);
    expect(await picking(LOCAL_OBS_APP_ID).rejected).toBe(404);
    expect(local.sockets).toHaveLength(0);
  });

  it('dial-in to loopback is what it was (a desktop OBS on Relay\'s own machine)', async () => {
    await serverMode({ on: false });
    // Same address and port as the child would have: with server mode off it is just an OBS to dial.
    t.repos.settings.set(OBS_RELAY_SETTINGS_KEY, { host: null, port: local.port, lastSeenHost: '127.0.0.1' });
    const ph = phone();
    await ph.identify();
    expect(await ph.who()).toBe('server');
    expect(await relay().test()).toMatchObject({ ok: true, via: 'dial', host: '127.0.0.1', port: local.port });
  });

  it('server mode turned off mid-show: new phones go back to the uplink', async () => {
    const c = await serverMode({ toggle: true });
    await plugin().welcomed();
    const before = phone();
    await before.identify();
    expect(await before.who()).toBe('server');
    await c.obs.setEnabled(false);
    const after = phone();
    await after.identify();
    expect(await after.who()).toBe('desktop');
    expect('local' in (await relay().status())).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Picking
// ---------------------------------------------------------------------------

describe('which OBS a phone may pick (profile rules from #49 kept)', () => {
  it('GET /obs/targets lists the server first as the default, then the desktop OBSes the phone may use', async () => {
    await plugin().welcomed();
    expect((await targets()).items).toEqual([expect.objectContaining({ appId: DESKTOP_ID, kind: 'desktop', default: true })]);
    await serverMode();
    const { status, items } = await targets();
    expect(status).toBe(200);
    expect(items.map((i) => [i.appId, i.kind, i.default])).toEqual([
      [LOCAL_OBS_APP_ID, 'server', true],
      [DESKTOP_ID, 'desktop', false],
    ]);
    const noScope = t.token(['status:read'], 'reader');
    expect((await t.app.inject({ method: 'GET', url: '/api/v1/obs/targets', headers: { authorization: `Bearer ${noScope}` } })).statusCode).toBe(403);
    expect((await t.app.inject({ method: 'GET', url: '/api/v1/obs/targets' })).statusCode).toBe(401);
  });

  it('a profile’s phone may pick its profile’s or an every-profile plugin, never another profile’s', async () => {
    await serverMode();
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
    // The server's CTD OBS runs the default profile's show: a phone limited to another profile
    // neither sees it nor can pick it.
    expect((await targets(studioPhone)).items.map((i) => i.appId)).toEqual([]);
    expect((await targets(clubPhone)).items.map((i) => i.appId)).toEqual(['ctd-obs-plugin-club']);
    expect(await picking(LOCAL_OBS_APP_ID, studioPhone).rejected).toBe(403);
  });

  it('the server’s CTD OBS is its own profile’s and every-profile phones’ only; another profile’s phone gets what it had with server mode off', async () => {
    await serverMode(); // runs the default profile
    const club = t.addProfile('Club');
    const clubPhone = t.token(['obs:control'], 'club phone', club.id);
    const mainPhone = t.token(['obs:control'], 'main phone', DEFAULT_PROFILE_ID);

    // Its own profile's phone, and an every-profile phone: the server's OBS, by default and when picked.
    for (const token of [mainPhone, phoneToken]) {
      expect((await targets(token)).items.map((i) => [i.appId, i.default])).toEqual([[LOCAL_OBS_APP_ID, true]]);
      const ph = phone(token);
      await ph.identify();
      expect(await ph.who()).toBe('server');
    }
    const before = local.sockets.length;

    // Another profile's phone: not listed, not the default (4100: no OBS is set up for it), not pickable.
    expect((await targets(clubPhone)).items).toEqual([]);
    expect((await phone(clubPhone).closed).code).toBe(OBS_RELAY_CLOSE.notConfigured);
    expect(await picking(LOCAL_OBS_APP_ID, clubPhone).rejected).toBe(403);
    // Nor by dial-in to the child's own port, with whatever password is saved in Settings.
    await relay().configure({ host: '127.0.0.1', port: local.port, password: local.password });
    expect((await phone(clubPhone).closed).code).toBe(OBS_RELAY_CLOSE.notConfigured);
    expect(local.sockets).toHaveLength(before);

    // With its own profile's desktop plugin connected, that is what it reaches, as before Relay Max.
    const clubPlugin = t.token(['apps:write', 'obs:write'], 'Club plugin', club.id);
    expect((await register(clubPlugin, 'ctd-obs-plugin-club', 'Club PC')).statusCode).toBe(200);
    await plugin(clubPlugin, 'ctd-obs-plugin-club').welcomed();
    const viaDesktop = phone(clubPhone);
    await viaDesktop.identify();
    expect(await viaDesktop.who()).toBe('desktop');
    expect((await targets(clubPhone)).items.map((i) => [i.appId, i.default])).toEqual([['ctd-obs-plugin-club', true]]);
  });

  it('an every-profile phone may pick the default profile’s plugin', async () => {
    await serverMode();
    const mainPlugin = t.token(['apps:write', 'obs:write'], 'Main plugin', DEFAULT_PROFILE_ID);
    expect((await register(mainPlugin, 'ctd-obs-plugin-main', 'Main PC')).statusCode).toBe(200);
    await plugin(mainPlugin, 'ctd-obs-plugin-main').welcomed();
    const ph = picking('ctd-obs-plugin-main');
    await ph.identify();
    expect(await ph.who()).toBe('desktop');
  });

  it('refuses a malformed or unknown app id, and a token without obs:control or no token at all', async () => {
    await serverMode();
    expect(await picking('Not_An_Id').rejected).toBe(400);
    expect(await picking('ctd-obs-plugin-nowhere').rejected).toBe(404);
    expect(await picking(LOCAL_OBS_APP_ID, t.token(['status:read'], 'reader')).rejected).toBe(403);
    expect(await picking(LOCAL_OBS_APP_ID, 'ctd_pat_not-a-token').rejected).toBe(401);
    expect(local.sockets).toHaveLength(0);
  });

  it(`counts both routes towards the ${MAX_SOCKETS_PER_TOKEN} sockets a token may hold`, async () => {
    await serverMode();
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

// ---------------------------------------------------------------------------
// The reserved app id
// ---------------------------------------------------------------------------

describe('the built-in app id', () => {
  it('no token can register ctd-obs-server (no app can pose as the server’s OBS), with server mode on or off', async () => {
    const res = await register(pluginToken, LOCAL_OBS_APP_ID, 'Imposter');
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'app_owned' });
    expect(res.json<{ detail: string }>().detail).toContain('reserved for the CTD OBS built into Relay Max'); // the engine is Relay Max's, whichever edition answers
    expect(t.services.apps.get(LOCAL_OBS_APP_ID)).toBeNull();
    await serverMode();
    expect((await register(pluginToken, LOCAL_OBS_APP_ID, 'Imposter')).statusCode).toBe(409);
    expect(t.services.apps.get(LOCAL_OBS_APP_ID)).toBeNull();
  });

  it('the seam for the built-in token lets nobody in yet, and its name is the seams page\'s', () => {
    expect(LOCAL_OBS_APP_ID).toBe('ctd-obs-server');
    expect(LOCAL_OBS_TOKEN_NAME).toBe('Relay Max video (built in)');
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
    let said = '';
    const status = await new Promise<number>((resolve) => {
      ws.on('unexpected-response', (_req, res) => {
        res.on('data', (d: Buffer) => (said += d.toString()));
        res.on('end', () => resolve(res.statusCode ?? 0));
      });
      ws.on('open', () => resolve(101));
      ws.on('error', () => {});
    });
    ws.terminate();
    expect(status).toBe(409);
    expect(said).toContain('reserved for the CTD OBS built into Relay Max');
    expect(relay().uplinks.list()).toHaveLength(0);
    await serverMode();
    expect((await targets()).items.map((i) => [i.appId, i.kind])).toEqual([[LOCAL_OBS_APP_ID, 'server']]); // one OBS under the id
  });

  it('LAN phones may open the picked socket over the plain-HTTP port', () => {
    expect(isLanUpgradePath(`/api/v1/apps/${LOCAL_OBS_APP_ID}/obs/socket`)).toBe(true);
    expect(isLanUpgradePath(`/api/v1/apps/${DESKTOP_ID}/obs/socket?x=1`)).toBe(true);
    expect(isLanUpgradePath('/api/v1/apps/x/obs/elsewhere')).toBe(false);
  });
});
