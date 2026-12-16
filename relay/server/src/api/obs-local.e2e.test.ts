// End to end: the Live apps' OBS socket (GET /api/v1/obs/socket, docs/API.md §12) to the REAL
// stand-in CTD OBS (relay/tools/ctd-obs-stub), started by R1's supervisor as its child the way the
// image starts CTD OBS (studio/obs.e2e.test.ts, obs-proxy.e2e.test.ts), with a phone-side client
// that holds a token with `obs:control` and nothing else.
//
// Proved here, in order: with CTD OBS off the socket behaves as it did (4100 with nothing set up,
// dial-in to a desktop OBS with the saved password) and nothing is dialled, listened on or written;
// switched on, the phone gets a Hello WITHOUT an authentication challenge although the child sends
// one, Identify works, GetVersion and SetCurrentProgramScene go there and back, and an event
// arrives; the local OBS comes before dial-in; a new password in the file applies to the next
// session; a password file that is no use, and one the child rejects, each give 4102 with their
// reason; the child crashing ends its sessions with 4103, a phone that connects while it restarts
// gets 4101 at once with nothing dialled, and it is reachable again after the restart; the child
// stopped by an admin is the same, and the order then goes on to dial-in; switched off again it is
// what it was; and the password was in no frame a phone got, no answer and no log line. About 8 s.

import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { bindObs, createObs, type Obs } from '../studio/obs.js';
import { createHttpListener, type HttpListener } from '../tls/http-listener.js';
import { freePort, waitFor } from '../studio/test-helpers.js';
import { createLanHandler } from './lan.js';
import { FakeObs, Peer, type Msg } from './obs-fake/test-helpers.js';
import { LOCAL_OBS_APP_ID } from './obs-local.js';
import { LOCAL_AUTH_FAILED_TEXT, LOCAL_NO_PASSWORD_TEXT, LOCAL_UNREACHABLE_TEXT, OBS_RELAY_CLOSE, OBS_SUBPROTOCOL, obsRelayFor } from './obs-relay.js';
import { createTestApi, silentLog, type TestApi } from './test-helpers.js';

const STUB = fileURLToPath(new URL('../../../tools/ctd-obs-stub/ctd-obs-stub.mjs', import.meta.url));
const DESKTOP_PASSWORD = 'desktop-obs-password';
const SCENES = 1 << 2; // obs-websocket's EventSubscription::Scenes
const OBS_CLOSED = 'OBS closed the connection (OBS quit or restarted).';

/** A phone: everything it was sent is kept as it came, to look for a secret in it afterwards. */
class Phone extends Peer {
  constructor(
    ws: WebSocket,
    readonly frames: string[],
  ) {
    super(ws);
    ws.on('message', (data) => frames.push(String(data)));
    ws.on('close', (_code, reason) => frames.push(String(reason)));
  }

  /** One request and its answer (events that arrive meanwhile are returned too). */
  async request(requestType: string, requestData?: Record<string, unknown>): Promise<{ response: Msg; events: Msg[] }> {
    const requestId = `r${Math.random().toString(36).slice(2)}`;
    this.send({ op: 6, d: { requestType, requestId, ...(requestData ? { requestData } : {}) } });
    const events: Msg[] = [];
    for (;;) {
      const m = await this.next();
      if (m.op === 7 && m.d.requestId === requestId) return { response: m, events };
      if (m.op === 5) events.push(m);
    }
  }

  /** The next event of this type. */
  async event(eventType: string): Promise<Msg> {
    for (;;) {
      const m = await this.next();
      if (m.op === 5 && m.d.eventType === eventType) return m;
    }
  }
}

describe.skipIf(process.platform === 'win32')('the OBS socket end to end: a phone, Relay, R1\'s supervisor and the real stand-in CTD OBS', () => {
  let tmp: string;
  let dataDir: string;
  let t: TestApi;
  let obs: Obs;
  let desktop: FakeObs; // a desktop OBS on the LAN, for dial-in
  let port: number; // Relay's
  let lan: HttpListener; // Relay's LAN plain-HTTP port
  let lanPort: number;
  let webPort: number; // the child's
  let wsPort: number; // the child's obs-websocket
  let phoneToken: string;
  const logLines: string[] = [];
  const frames: string[] = [];
  const passwords: string[] = []; // every password the child's file held
  const phones: Phone[] = [];

  const relay = () => obsRelayFor(t.services);
  const socket = (target: string, token: string | null = phoneToken, on: number = port): Phone => {
    const p = new Phone(new WebSocket(`ws://127.0.0.1:${on}/api/v1${target}`, OBS_SUBPROTOCOL, token ? { headers: { authorization: `Bearer ${token}` } } : {}), frames);
    phones.push(p);
    return p;
  };
  const phone = (token?: string | null) => socket('/obs/socket', token);
  const picking = (appId: string) => socket(`/apps/${appId}/obs/socket`);
  const api = async (target: string, token = phoneToken) => {
    const res = await t.app.inject({ method: 'GET', url: `/api/v1${target}`, headers: { authorization: `Bearer ${token}` } });
    frames.push(res.body);
    return { status: res.statusCode, body: res.json() as Record<string, unknown> };
  };
  /** Straight to the child's web port (never through Relay): its control API. */
  const stub = (what: string, body?: unknown): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: webPort, path: `/__stub/${what}`, method: body === undefined ? 'GET' : 'POST', agent: false, headers: body === undefined ? {} : { 'content-type': 'application/json' } }, (res) => {
        let text = '';
        res.on('data', (d) => (text += d));
        res.on('end', () => resolve(JSON.parse(text) as Record<string, unknown>));
      });
      req.on('error', reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  const listening = (p: number): Promise<boolean> =>
    new Promise((resolve) => {
      const s = net.connect({ host: '127.0.0.1', port: p });
      s.once('connect', () => {
        s.destroy();
        resolve(true);
      });
      s.once('error', () => resolve(false));
    });
  /** Every connection this process (Relay runs in it) starts to the child's obs-websocket port while `during` runs: where to. */
  const dialsToChild = async (during: () => Promise<void>): Promise<string[]> => {
    const hosts: string[] = [];
    const connect = net.Socket.prototype.connect as (...args: unknown[]) => net.Socket;
    const spy = vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(function (this: net.Socket, ...args: unknown[]) {
      // connect(options), connect(port, host) or, from net.createConnection, connect([options, callback]).
      const first = Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0];
      const to = typeof first === 'object' && first !== null ? (first as { port?: unknown; host?: unknown }) : { port: first, host: args[1] };
      if (Number(to.port) === wsPort) hosts.push(String(to.host));
      return connect.apply(this, args);
    } as never);
    try {
      await during();
    } finally {
      spy.mockRestore();
    }
    return hosts;
  };
  const password = (): string => {
    const p = obs.wsPassword();
    if (!p) throw new Error('no obs-websocket password');
    if (!passwords.includes(p)) passwords.push(p);
    return p;
  };
  const running = () => waitFor(() => obs.status().state === 'running', 20_000, 'CTD OBS to run');

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-obs-socket-e2e-'));
    dataDir = path.join(tmp, 'data');
    fs.mkdirSync(dataDir);
    // A launcher as the image has one at /opt/ctd-obs/bin/ctd-obs-server: a program with no arguments.
    const launcher = path.join(tmp, 'ctd-obs-server');
    fs.writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${STUB}" "$@"\n`, { mode: 0o755 });
    webPort = await freePort();
    wsPort = await freePort();

    // Everything Relay's API side logs (services.log.child(...): the OBS relay's lines among them)
    // and everything R1's supervisor logs, the child's own output included.
    const capture = pino({ level: 'trace' }, { write: (line: string) => void logLines.push(line) });
    vi.spyOn(silentLog, 'child').mockImplementation(() => capture as never);

    t = await createTestApi();
    // R1's service as main() makes it: off until an admin switches it on.
    obs = createObs({
      config: { dataDir, logLevel: 'debug' },
      log: capture,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, RELAY_PRO_OBS_CMD: launcher, RELAY_PRO_OBS_WEB_PORT: String(webPort), RELAY_PRO_OBS_WS_PORT: String(wsPort) },
      settings: t.repos.settings,
      users: () => t.repos.users.list(),
      healthIntervalMs: 60_000,
      // 3 s before a crashed child is started again: long enough to connect phones meanwhile.
      supervisor: { readyIntervalMs: 50, backoff: { initialMs: 3000, maxMs: 3000, resetAfterMs: 60_000 } },
    });
    bindObs(t.services, obs);
    await t.app.listen({ port: 0, host: '127.0.0.1' });
    port = (t.app.server.address() as AddressInfo).port;
    lan = createHttpListener({ port: 0, host: '127.0.0.1', publicPort: 8443, challenges: new Map(), log: pino({ level: 'silent' }), lanHandler: () => createLanHandler(t.app) });
    lanPort = await lan.listen();
    phoneToken = t.token(['obs:control'], 'CTD Live mobile');
    desktop = new FakeObs('desktop', DESKTOP_PASSWORD);
    await desktop.ready();
    obs.start();
  }, 60_000);

  afterAll(async () => {
    for (const p of phones) p.ws.terminate();
    await obs?.stop();
    await lan?.close();
    await t?.close();
    await desktop?.close();
    vi.restoreAllMocks();
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }, 90_000);

  it('off: the socket is what it was, and nothing is dialled, listened on or written for CTD OBS', async () => {
    expect(obs.status()).toMatchObject({ enabled: false, state: 'disabled', pid: null, wsPort });
    const dials = await dialsToChild(async () => {
      // Nothing set up: 4100 with the text it always had.
      const none = await phone().closed;
      expect(none.code).toBe(OBS_RELAY_CLOSE.notConfigured);
      expect(none.reason).toBe("CTD Relay doesn't know OBS's address yet: stream to Relay once, or set it in Settings → API.");
      // The admin's status and test have no `local` and no 'local'.
      const status = await relay().status();
      expect(Object.keys(status).sort()).toEqual(['detectedHost', 'hasPassword', 'host', 'port', 'reportedBy', 'serverEnabled', 'sessions', 'uplinks', 'via']);
      expect(status.via).toBeNull();
      expect(await relay().test()).toMatchObject({ ok: false, via: null, host: null });
      // The id of the server's OBS cannot be picked, and there is nothing to pick.
      expect(await picking(LOCAL_OBS_APP_ID).rejected).toBe(404);
      expect((await api('/obs/targets')).body).toEqual({ items: [] });

      // Dial-in to a desktop OBS with the password saved in Settings, as before Relay Pro Max.
      await relay().configure({ host: '127.0.0.1', port: desktop.port, password: DESKTOP_PASSWORD });
      const ph = phone();
      const hello = await ph.identify();
      expect(hello.d.authentication).toBeUndefined();
      expect(await ph.who()).toBe('desktop');
      expect((await relay().status()).via).toBe('dial');
      expect(await relay().test()).toMatchObject({ ok: true, via: 'dial', host: '127.0.0.1', port: desktop.port, obsVersion: '31.1.2' });
      ph.ws.close();
    });
    expect(dials).toEqual([]);
    expect(await listening(wsPort)).toBe(false);
    expect(await listening(webPort)).toBe(false);
    expect(fs.readdirSync(dataDir)).toEqual([]);
    expect(obs.wsPassword()).toBeNull();
    // Who may open the socket is what it was, too.
    expect(await phone(t.token(['status:read'], 'reader')).rejected).toBe(403);
    expect(await phone(null).rejected).toBe(401);
  });

  it('switched on: the phone gets a Hello without a challenge, though the child asks Relay for the password', async () => {
    await obs.setEnabled(true);
    await running();
    expect((await stub('state')).listening).toEqual({ host: '127.0.0.1', webPort, wsPort });
    expect(password()).toMatch(/^[A-Za-z0-9_-]{43}$/);

    // Straight to the child, as Relay reaches it: it does ask for the password.
    const straight = new Peer(new WebSocket(`ws://127.0.0.1:${wsPort}`, OBS_SUBPROTOCOL));
    const childHello = await straight.next();
    expect(childHello.d.authentication).toEqual({ challenge: expect.any(String), salt: expect.any(String) });
    straight.send({ op: 1, d: { rpcVersion: 1 } }); // and lets nobody in without it
    expect((await straight.closed).code).toBe(4009);

    // Through Relay, with a token that has obs:control and no password at all.
    let ph!: Phone;
    const dials = await dialsToChild(async () => {
      ph = phone();
      const hello = await ph.next();
      expect(hello).toEqual({ op: 0, d: { obsWebSocketVersion: childHello.d.obsWebSocketVersion, rpcVersion: 1 } });
      expect('authentication' in hello.d).toBe(false);
      ph.send({ op: 1, d: { rpcVersion: 1, eventSubscriptions: SCENES } });
      expect(await ph.next()).toEqual({ op: 2, d: { negotiatedRpcVersion: 1 } });
    });
    expect(dials).toEqual(['127.0.0.1']); // one connection, to loopback
    expect((await stub('state')).sessions).toBe(1);

    // The local OBS came before dial-in (the desktop's address from the first test is still saved).
    expect(desktop.open()).toHaveLength(0);
    const status = await relay().status();
    expect(status.via).toBe('local');
    expect(status.local).toEqual({ appId: LOCAL_OBS_APP_ID, name: 'CTD OBS (server)', enabled: true, running: true, port: wsPort, sessions: 1 });
    expect((await api('/obs/targets')).body).toEqual({ items: [{ appId: LOCAL_OBS_APP_ID, name: 'CTD OBS (server)', kind: 'server', profileId: null, obsVersion: null, default: true }] });
    ph.ws.close();

    // On the LAN plain-HTTP port a phone opens both sockets too, and the token is as needed there as anywhere.
    for (const target of ['/obs/socket', `/apps/${LOCAL_OBS_APP_ID}/obs/socket`]) {
      const onLan = socket(target, phoneToken, lanPort);
      expect((await onLan.identify()).d.authentication, target).toBeUndefined();
      onLan.ws.close();
      expect(await socket(target, null, lanPort).rejected, target).toBe(401);
      expect(await socket(target, t.token(['status:read'], 'reader'), lanPort).rejected, target).toBe(403);
    }
  });

  it('GetVersion and SetCurrentProgramScene go there and back, and an event arrives', async () => {
    const a = phone();
    const b = picking(LOCAL_OBS_APP_ID); // the same OBS, picked by its reserved id
    for (const p of [a, b]) {
      expect((await p.next()).d.authentication).toBeUndefined();
      p.send({ op: 1, d: { rpcVersion: 1, eventSubscriptions: SCENES } });
      expect((await p.next()).op).toBe(2);
    }

    const version = (await a.request('GetVersion')).response;
    expect(version.d).toMatchObject({ requestType: 'GetVersion', requestStatus: { result: true, code: 100 } });
    expect(version.d.responseData).toMatchObject({ obsVersion: '31.0.0', obsWebSocketVersion: '5.5.4', rpcVersion: 1, platformDescription: 'CTD OBS stub (relay/tools/ctd-obs-stub)' });

    expect(((await a.request('GetSceneList')).response.d.responseData as { currentProgramSceneName: string }).currentProgramSceneName).toBe('Main');
    const set = await a.request('SetCurrentProgramScene', { sceneName: 'BRB' });
    expect(set.response.d).toMatchObject({ requestType: 'SetCurrentProgramScene', requestStatus: { result: true, code: 100 } });
    // The other phone hears of it; so does the child itself.
    expect((await b.event('CurrentProgramSceneChanged')).d).toMatchObject({ eventType: 'CurrentProgramSceneChanged', eventIntent: SCENES, eventData: { sceneName: 'BRB' } });
    expect((await stub('state')).program).toBe('BRB');
    expect(((await b.request('GetSceneList')).response.d.responseData as { currentProgramSceneName: string }).currentProgramSceneName).toBe('BRB');
    // A request the child refuses comes back as the child's refusal, unchanged.
    expect((await a.request('SetCurrentProgramScene', { sceneName: 'No such scene' })).response.d.requestStatus).toMatchObject({ result: false, code: 600 });
    // An event that starts in OBS (not in a request) arrives too.
    await stub('scene', { sceneName: 'Ending' });
    expect((await a.event('CurrentProgramSceneChanged')).d.eventData).toMatchObject({ sceneName: 'Ending' });

    // Relay's own Test connection reaches the same OBS the same way.
    expect(await relay().test()).toEqual({ ok: true, via: 'local', host: '127.0.0.1', port: wsPort, uplink: null, obsVersion: '31.0.0', obsWebSocketVersion: '5.5.4' });
    a.ws.close();
    b.ws.close();
  });

  it('a new password in the file applies to the next session', async () => {
    const before = password();
    fs.rmSync(obs.config.passwordFile);
    await obs.restart(); // how a password is rotated (docs/relay-pro/OBS.md): R1 writes a new one at the child's start
    await running();
    expect(password()).not.toBe(before);
    const ph = phone();
    await ph.identify();
    expect((await ph.request('GetVersion')).response.d.requestStatus).toMatchObject({ result: true });
    ph.ws.close();
  });

  it('a wrong password file gives 4102 with its reason: no use at all (nothing dialled), or one the child rejects', async () => {
    const good = fs.readFileSync(obs.config.passwordFile, 'utf8');
    try {
      // Not a password Relay wrote: R1 reads none, and without one the child is not dialled.
      fs.writeFileSync(obs.config.passwordFile, 'wrong\n', { mode: 0o600 });
      const dials = await dialsToChild(async () => {
        expect(await phone().closed).toEqual({ code: OBS_RELAY_CLOSE.authFailed, reason: LOCAL_NO_PASSWORD_TEXT });
        expect(await relay().test()).toEqual({ ok: false, via: 'local', host: '127.0.0.1', port: wsPort, error: LOCAL_NO_PASSWORD_TEXT });
      });
      expect(dials).toEqual([]);

      // The child holds another password than Relay reads. The real CTD OBS gets there when the
      // file changes under it; the stand-in reads the file for every connection, so here the two
      // differ by a trailing space, which the stand-in keeps and R1's reader trims.
      const other = good.trim().split('').reverse().join('');
      passwords.push(other);
      fs.writeFileSync(obs.config.passwordFile, `${other} \n`, { mode: 0o600 });
      expect(obs.wsPassword()).toBe(other);
      const ph = phone();
      expect((await ph.next()).d.authentication).toBeUndefined(); // the Hello: the child was reached
      ph.send({ op: 1, d: { rpcVersion: 1 } });
      expect(await ph.closed).toEqual({ code: OBS_RELAY_CLOSE.authFailed, reason: LOCAL_AUTH_FAILED_TEXT });
      expect(await relay().test()).toEqual({ ok: false, via: 'local', host: '127.0.0.1', port: wsPort, error: LOCAL_AUTH_FAILED_TEXT });
      expect((await stub('state')).sessions).toBe(0); // nobody got in
    } finally {
      fs.writeFileSync(obs.config.passwordFile, good, { mode: 0o600 });
    }
    const ph = phone();
    await ph.identify();
    ph.ws.close();
  });

  it('the child crashes: its sessions end with 4103, a phone meanwhile gets 4101 at once and nothing is dialled, then it is back', async () => {
    const ph = phone();
    await ph.identify();
    const restarts = obs.status().restarts;
    await stub('crash', { code: 1 });
    expect(await ph.closed).toEqual({ code: OBS_RELAY_CLOSE.obsClosed, reason: OBS_CLOSED });

    await waitFor(() => obs.status().state === 'restarting', 5000, 'CTD OBS to be restarting');
    // Dial-in still has the desktop's address: the order goes on to it while the child is away.
    const meanwhile = phone();
    await meanwhile.identify();
    expect(await meanwhile.who()).toBe('desktop');
    meanwhile.ws.close();
    // With nothing else to reach, the phone is told the server's OBS is restarting, without a wait.
    await relay().configure({ host: null, port: 4455, password: null });
    const dials = await dialsToChild(async () => {
      const started = Date.now();
      expect(await phone().closed).toEqual({ code: OBS_RELAY_CLOSE.unreachable, reason: LOCAL_UNREACHABLE_TEXT });
      expect(await picking(LOCAL_OBS_APP_ID).closed).toEqual({ code: OBS_RELAY_CLOSE.unreachable, reason: LOCAL_UNREACHABLE_TEXT });
      expect(Date.now() - started).toBeLessThan(1000);
      expect(await relay().test()).toEqual({ ok: false, via: 'local', host: '127.0.0.1', port: wsPort, error: LOCAL_UNREACHABLE_TEXT });
      expect((await relay().status()).via).toBeNull();
      expect((await relay().status()).local).toMatchObject({ enabled: true, running: false });
    });
    expect(dials).toEqual([]);
    expect(obs.status().state).not.toBe('running'); // all of that happened while it was away

    await running();
    expect(obs.status().restarts).toBe(restarts + 1);
    const again = phone();
    await again.identify();
    expect((await again.request('GetVersion')).response.d.requestStatus).toMatchObject({ result: true });
    again.ws.close();
  });

  it('the child stopped by an admin: its sessions end with 4103, new ones get 4101 with nothing dialled; started again it is reachable', async () => {
    const ph = phone();
    await ph.identify();
    await obs.stopNow();
    expect(obs.status()).toMatchObject({ enabled: true, state: 'stopped' });
    expect(await ph.closed).toEqual({ code: OBS_RELAY_CLOSE.obsClosed, reason: OBS_CLOSED });
    expect(await listening(wsPort)).toBe(false);

    const dials = await dialsToChild(async () => {
      expect(await phone().closed).toEqual({ code: OBS_RELAY_CLOSE.unreachable, reason: LOCAL_UNREACHABLE_TEXT });
      expect(await picking(LOCAL_OBS_APP_ID).closed).toEqual({ code: OBS_RELAY_CLOSE.unreachable, reason: LOCAL_UNREACHABLE_TEXT });
      expect(await relay().test()).toMatchObject({ ok: false, via: 'local', error: LOCAL_UNREACHABLE_TEXT });
    });
    expect(dials).toEqual([]);
    // Still listed (it can be picked again once it runs), not the default.
    expect((await api('/obs/targets')).body).toEqual({ items: [expect.objectContaining({ appId: LOCAL_OBS_APP_ID, default: false })] });

    await obs.startNow();
    await running();
    const again = phone();
    await again.identify();
    again.ws.close();
  });

  it('switched off again: what it was', async () => {
    const ph = phone();
    await ph.identify();
    await obs.setEnabled(false);
    expect(obs.status()).toMatchObject({ enabled: false, state: 'disabled' });
    expect((await ph.closed).code).toBe(OBS_RELAY_CLOSE.obsClosed);
    const dials = await dialsToChild(async () => {
      const none = await phone().closed;
      expect(none.code).toBe(OBS_RELAY_CLOSE.notConfigured);
      expect(none.reason).toMatch(/doesn't know OBS's address yet/);
      expect(await picking(LOCAL_OBS_APP_ID).rejected).toBe(404);
      expect('local' in (await relay().status())).toBe(false);
      expect((await api('/obs/targets')).body).toEqual({ items: [] });
    });
    expect(dials).toEqual([]);
    expect(await listening(wsPort)).toBe(false);
  });

  it('the password was in no frame a phone got, no answer and no log line', () => {
    expect(passwords.length).toBeGreaterThanOrEqual(3); // the first, the rotated one and the one the child rejected
    expect(frames.length).toBeGreaterThan(20);
    // The capture works: the relay's own lines are in it, and the child's.
    expect(logLines.some((l) => l.includes('phone reaching OBS') && l.includes('"via":"local"'))).toBe(true);
    expect(logLines.some((l) => l.includes('obs-websocket on ws://127.0.0.1'))).toBe(true);
    for (const secret of [...passwords, DESKTOP_PASSWORD]) {
      expect(frames.some((f) => f.includes(secret))).toBe(false);
      expect(logLines.some((l) => l.includes(secret))).toBe(false);
    }
    // Nor where the file is.
    expect(frames.some((f) => f.includes('ws-password') || f.includes(dataDir))).toBe(false);
  });
});
