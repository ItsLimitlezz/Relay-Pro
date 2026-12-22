// Fakes for OBS routing tests (excluded from the build): a fake obs-websocket 5 server (CTD OBS on
// the server, or OBS on a desktop), a fake CTD OBS plugin that keeps an OBS uplink open
// (docs/API.md §12.3), and a phone-side socket whose messages can be awaited in order.
// Written from the contracts, not from Relay's code.

import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import WebSocket, { WebSocketServer, type RawData } from 'ws';
import { OBS_SUBPROTOCOL, obsAuthString } from '../obs-relay.js';
import { frame, OBS_UPLINK_SUBPROTOCOL, splitFrame } from '../obs-uplink.js';

export type Msg = { op: number; d: Record<string, unknown> };

export async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** A socket whose messages and close can be awaited in order. */
export class Peer {
  private readonly queue: Msg[] = [];
  private readonly waiting: ((m: Msg) => void)[] = [];
  readonly closed: Promise<{ code: number; reason: string }>;
  readonly rejected: Promise<number>;

  constructor(readonly ws: WebSocket) {
    ws.on('message', (data: RawData) => {
      const m = JSON.parse(data.toString()) as Msg;
      const w = this.waiting.shift();
      if (w) w(m);
      else this.queue.push(m);
    });
    this.closed = new Promise((resolve) => ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() })));
    this.rejected = new Promise((resolve) => ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0)));
    ws.on('error', () => {});
  }

  next(): Promise<Msg> {
    const m = this.queue.shift();
    return m ? Promise.resolve(m) : new Promise((resolve) => this.waiting.push(resolve));
  }

  send(m: Msg): void {
    this.ws.send(JSON.stringify(m));
  }

  /** Hello → Identify (no authentication: the token signed the phone in) → Identified. Returns the Hello. */
  async identify(): Promise<Msg> {
    const hello = await this.next();
    this.send({ op: 1, d: { rpcVersion: 1, eventSubscriptions: 33 } });
    const identified = await this.next();
    if (identified.op !== 2) throw new Error(`expected Identified, got op ${identified.op}`);
    return hello;
  }

  /** Which fake OBS answers: sends a request and returns its `who`. */
  async who(): Promise<string> {
    const id = crypto.randomUUID();
    this.send({ op: 6, d: { requestType: 'GetVersion', requestId: id } });
    for (;;) {
      const m = await this.next();
      if (m.op === 7 && m.d.requestId === id) return (m.d.responseData as { who: string }).who;
    }
  }
}

/** A fake obs-websocket 5 server: Hello with a challenge when it has a password, Identify, requests. */
export class FakeObs {
  readonly server: WebSocketServer;
  readonly identifies: Record<string, unknown>[] = [];
  readonly sockets: WebSocket[] = [];
  /** Every request type that reached this OBS (single requests and each one of a batch), and the raw frames. */
  readonly requests: string[] = [];
  readonly frames: string[] = [];
  /**
   * A test's own answer to a single request: `{ data }` answers it with that, `{ code }` refuses
   * it with that status code. Not set, or it returns nothing: answered as ever (`{ who }`).
   */
  respond: ((requestType: string, requestData: Record<string, unknown>) => { code?: number; data?: Record<string, unknown> } | undefined) | null = null;
  private readonly salt = crypto.randomBytes(16).toString('base64');

  constructor(
    readonly label: string,
    public password: string | null,
  ) {
    this.server = new WebSocketServer({ port: 0, host: '127.0.0.1', handleProtocols: (p) => (p.has(OBS_SUBPROTOCOL) ? OBS_SUBPROTOCOL : false) });
    this.server.on('connection', (ws) => {
      this.sockets.push(ws);
      ws.on('error', () => {});
      const challenge = crypto.randomBytes(16).toString('base64');
      const password = this.password; // as it was when this session started
      const send = (m: Msg) => ws.send(JSON.stringify(m));
      send({ op: 0, d: { obsWebSocketVersion: '5.6.2', rpcVersion: 1, ...(password ? { authentication: { challenge, salt: this.salt } } : {}) } });
      ws.on('message', (data) => {
        const m = JSON.parse(data.toString()) as Msg;
        if (m.op === 1) {
          this.identifies.push(m.d);
          if (password && m.d.authentication !== obsAuthString(password, this.salt, challenge)) {
            ws.close(4009, 'Authentication failed.');
            return;
          }
          send({ op: 2, d: { negotiatedRpcVersion: 1 } });
        } else if (m.op === 8) {
          this.frames.push(data.toString());
          const list = (m.d.requests as { requestType: string }[]) ?? [];
          for (const r of list) this.requests.push(r.requestType);
          send({ op: 9, d: { requestId: m.d.requestId, results: list.map((r) => ({ requestType: r.requestType, requestStatus: { result: true, code: 100 } })) } });
        } else if (m.op === 6) {
          this.frames.push(data.toString());
          this.requests.push(String(m.d.requestType));
          const own = this.respond?.(String(m.d.requestType), (m.d.requestData as Record<string, unknown> | undefined) ?? {});
          if (own) {
            const code = own.code ?? 100;
            send({ op: 7, d: { requestType: m.d.requestType, requestId: m.d.requestId, requestStatus: { result: code === 100, code }, ...(own.data ? { responseData: own.data } : {}) } });
            return;
          }
          const responseData = m.d.requestType === 'GetVersion' ? { obsVersion: '31.1.2', obsWebSocketVersion: '5.6.2', who: this.label } : { who: this.label };
          send({ op: 7, d: { requestType: m.d.requestType, requestId: m.d.requestId, requestStatus: { result: true, code: 100 }, responseData } });
        }
      });
    });
  }

  get port(): number {
    return (this.server.address() as AddressInfo).port;
  }

  open(): WebSocket[] {
    return this.sockets.filter((s) => s.readyState === WebSocket.OPEN);
  }

  async ready(): Promise<void> {
    if (!this.server.address()) await new Promise((resolve) => this.server.once('listening', resolve));
  }

  close(): Promise<void> {
    for (const s of this.sockets) s.terminate();
    return new Promise((resolve) => this.server.close(() => resolve()));
  }
}

/**
 * A fake CTD OBS plugin on a desktop (docs/API.md §12.3): one uplink, a local obs-websocket
 * connection per channel, OBS's challenge answered here with the password read on that computer.
 */
export class FakePlugin {
  readonly ws: WebSocket;
  readonly control: Record<string, unknown>[] = [];
  private readonly local = new Map<number, WebSocket>();
  private readonly auth = new Map<number, { challenge: string; salt: string } | null>();
  private readonly identified = new Set<number>();
  readonly opened: Promise<void>;

  constructor(
    url: string,
    token: string,
    private readonly obs: { readonly port: number; readonly password: string | null },
  ) {
    this.ws = new WebSocket(url, [OBS_UPLINK_SUBPROTOCOL], { headers: { authorization: `Bearer ${token}` } });
    this.ws.on('error', () => {});
    this.opened = new Promise((resolve) => this.ws.once('open', () => resolve()));
    this.ws.on('open', () => this.sendControl({ op: 'hello', v: 1, plugin: '9.9.0', obs: '31.1.2' }));
    this.ws.on('close', () => {
      for (const s of this.local.values()) s.close(1000);
      this.local.clear();
    });
    this.ws.on('message', (data: Buffer) => {
      const split = splitFrame(data);
      if (!split) throw new Error('bad frame from Relay');
      const [ch, payload] = split;
      if (ch === 0) this.onControl(JSON.parse(payload.toString()) as Record<string, unknown>);
      else this.toObs(ch, payload);
    });
  }

  private sendControl(msg: Record<string, unknown>): void {
    this.ws.send(frame(0, JSON.stringify(msg)), { binary: false });
  }

  private onControl(msg: Record<string, unknown>): void {
    this.control.push(msg);
    if (msg.op === 'ping') this.sendControl({ op: 'pong', t: msg.t });
    else if (msg.op === 'open') {
      const ch = msg.ch as number;
      const local = new WebSocket(`ws://127.0.0.1:${this.obs.port}`, OBS_SUBPROTOCOL);
      local.on('error', () => {});
      this.local.set(ch, local);
      local.on('message', (data: Buffer) => {
        const m = JSON.parse(data.toString()) as Msg;
        if (m.op === 0 && !this.auth.has(ch)) {
          this.auth.set(ch, (m.d.authentication as { challenge: string; salt: string } | undefined) ?? null);
          delete m.d.authentication;
          this.ws.send(frame(ch, JSON.stringify(m)), { binary: false });
          return;
        }
        this.ws.send(frame(ch, data), { binary: false });
      });
      local.on('close', (code, reason) => {
        if (this.local.get(ch) !== local) return;
        this.local.delete(ch);
        if (this.ws.readyState === WebSocket.OPEN) this.sendControl({ op: 'close', ch, code, reason: reason.toString() });
      });
    } else if (msg.op === 'close') {
      const local = this.local.get(msg.ch as number);
      this.local.delete(msg.ch as number);
      local?.close(1000);
    }
  }

  private toObs(ch: number, payload: Buffer): void {
    const local = this.local.get(ch);
    if (!local || local.readyState !== WebSocket.OPEN) return;
    if (!this.identified.has(ch)) {
      this.identified.add(ch);
      const m = JSON.parse(payload.toString()) as Msg;
      const auth = this.auth.get(ch);
      if (m.op === 1 && auth && this.obs.password) m.d.authentication = obsAuthString(this.obs.password, auth.salt, auth.challenge);
      local.send(JSON.stringify(m));
      return;
    }
    local.send(payload.toString());
  }

  async welcomed(): Promise<void> {
    await this.opened;
    await until(() => this.control.some((m) => m.op === 'welcome'));
  }
}
