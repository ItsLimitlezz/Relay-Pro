// A tiny obs-websocket 5 client for tests (Node >= 22: global WebSocket). No npm packages.
//   const obs = await connectObs('ws://127.0.0.1:4455', { password });
//   const { responseData } = await obs.request('GetVersion');
//   const ev = await obs.nextEvent('CurrentProgramSceneChanged');
//   obs.close();

import crypto from 'node:crypto';

export function authString(password, salt, challenge) {
  const secret = crypto.createHash('sha256').update(password + salt).digest('base64');
  return crypto.createHash('sha256').update(secret + challenge).digest('base64');
}

/** Connect, Identify, resolve once Identified. Rejects with { code, reason } if the server closes first. */
export function connectObs(url, { password, eventSubscriptions, protocol = 'obswebsocket.json', timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, protocol ? [protocol] : undefined);
    const pending = new Map();
    const events = [];
    const waiters = [];
    let seq = 0;
    let identified = false;
    const closed = new Promise((r) => ws.addEventListener('close', (e) => r({ code: e.code, reason: e.reason })));
    const timer = setTimeout(() => {
      ws.close();
      reject(Object.assign(new Error('timed out identifying'), { code: 0 }));
    }, timeoutMs);
    ws.addEventListener('error', () => {});
    ws.addEventListener('close', (e) => {
      clearTimeout(timer);
      for (const p of pending.values()) p.reject(Object.assign(new Error(`closed ${e.code}`), { code: e.code, reason: e.reason }));
      pending.clear();
      if (!identified) reject(Object.assign(new Error(`closed ${e.code} ${e.reason}`), { code: e.code, reason: e.reason }));
    });
    ws.addEventListener('message', (e) => {
      const msg = JSON.parse(String(e.data));
      if (msg.op === 0) {
        const d = { rpcVersion: 1 };
        if (msg.d.authentication) d.authentication = authString(password ?? '', msg.d.authentication.salt, msg.d.authentication.challenge);
        if (eventSubscriptions !== undefined) d.eventSubscriptions = eventSubscriptions;
        ws.send(JSON.stringify({ op: 1, d }));
      } else if (msg.op === 2 && !identified) {
        identified = true;
        clearTimeout(timer);
        resolve(client);
      } else if (msg.op === 5) {
        const i = waiters.findIndex((w) => w.type === msg.d.eventType);
        if (i >= 0) waiters.splice(i, 1)[0].resolve(msg.d);
        else events.push(msg.d);
      } else if (msg.op === 7 || msg.op === 9) {
        const p = pending.get(msg.d.requestId);
        if (p) {
          pending.delete(msg.d.requestId);
          p.resolve(msg.d);
        }
      }
    });
    const client = {
      ws,
      events,
      closed,
      hello: null,
      /** Send a request; resolves with the RequestResponse's d. */
      request(requestType, requestData) {
        const requestId = `r${++seq}`;
        return new Promise((res, rej) => {
          pending.set(requestId, { resolve: res, reject: rej });
          ws.send(JSON.stringify({ op: 6, d: { requestType, requestId, requestData } }));
        });
      },
      batch(requests, { haltOnFailure } = {}) {
        const requestId = `b${++seq}`;
        return new Promise((res, rej) => {
          pending.set(requestId, { resolve: res, reject: rej });
          ws.send(JSON.stringify({ op: 8, d: { requestId, haltOnFailure, requests } }));
        });
      },
      /** The next event of this type (already received ones first). */
      nextEvent(type, ms = 5000) {
        const i = events.findIndex((e) => e.eventType === type);
        if (i >= 0) return Promise.resolve(events.splice(i, 1)[0]);
        return new Promise((res, rej) => {
          const w = { type, resolve: (d) => { clearTimeout(t); res(d); } };
          const t = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); rej(new Error(`no ${type} event in ${ms} ms`)); }, ms);
          waiters.push(w);
        });
      },
      send(obj) { ws.send(JSON.stringify(obj)); },
      close() { ws.close(); return closed; },
    };
  });
}
