// The stub acting as the CTD OBS plugin does on the built-in connection (docs/relay-pro/
// MAX-INTEGRATION.md → "For Lucia: the built-in connection as built"). Used when Relay gave the
// child CTD_OBS_RELAY_URL and CTD_OBS_RELAY_TOKEN_FILE; without them the stub never calls Relay.
//
// - Relay's API is asked on loopback only: an address that is not http://<loopback>/… is refused
//   before anything is sent (the token would go wherever it points).
// - The token is read from its file and kept in memory; it is never printed and never in any
//   state the stub reports. When Relay answers 401 the file is read again, at 1, 2, 4, 8 and 16 s
//   and then every 30 s, as the plugin does (Relay replaces the file when it rotates the token).
// - It registers as `ctd-obs-server` (PUT /apps/ctd-obs-server), then keeps it alive.
// - GET /profiles/{id}/ingest gives its two outputs: `feeds[].srtUrl`, loopback SRT. Null leaves
//   that output off, with the reason for /healthz. An address that is not srt:// to loopback is
//   not used (never RTMP, never another machine).
// - GET /profiles/{id}/guest-feeds gives its input feeds: when asked to composite one
//   (--input-feed <name | slot | first>), that feed's `rtspReadUrl`, loopback RTSP.

import fs from 'node:fs';

export const LOCAL_OBS_APP_ID = 'ctd-obs-server';
/** How long after a 401 the token file is read again: 1, 2, 4, 8, 16 s, then every 30 s. */
export const TOKEN_REREAD_MS = [1000, 2000, 4000, 8000, 16000, 30000];
const LOOPBACK_HOST = /^(localhost|127(\.\d{1,3}){3}|\[::1\]|::1)$/i;

/** Why `url` can't be Relay's API for the child, or null when it can: plain http to a loopback host. The message never repeats the URL. */
export function relayUrlProblem(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return 'is not a URL';
  }
  if (u.protocol !== 'http:') return `must be http:// on loopback (Relay's internal link), not ${u.protocol}//`;
  if (!LOOPBACK_HOST.test(u.hostname)) return "must be a loopback address (127.0.0.1): CTD OBS only ever calls Relay on this machine";
  if (u.username || u.password) return 'must not carry credentials';
  return null;
}

/** Why `url` can't be an input feed, or null when it can: rtsp:// to a loopback host. The message never repeats the URL. */
export function inputUrlProblem(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return 'is not a URL';
  }
  if (u.protocol !== 'rtsp:') return `must be rtsp:// (CTD OBS reads its feeds from Relay over loopback RTSP), not ${u.protocol}//`;
  if (!LOOPBACK_HOST.test(u.hostname)) return 'must come from a loopback address (127.0.0.1)';
  return null;
}

/**
 * opts: { url, tokenFile, profile, inputFeed, pollMs, version, log, outputUrlProblem(url),
 *         onOutputs({ landscape, vertical }), onInput(url | null), fetch?, rereadMs? }
 * `onOutputs` gets, per output, the SRT address to publish to or null; `onInput` the RTSP address
 * of the feed to composite, or null. Both are called only when something changed.
 */
export class RelayLink {
  constructor(opts) {
    this.opts = opts;
    this.base = opts.url.replace(/\/+$/, '');
    this.profile = opts.profile || 'default';
    this.fetch = opts.fetch ?? fetch;
    this.rereadMs = opts.rereadMs ?? TOKEN_REREAD_MS;
    this.token = null;
    this.tokenReads = 0;
    this.unauthorized = 0; // 401s in a row
    this.registered = false;
    this.connected = false;
    this.lastError = null;
    this.outputs = { landscape: { url: null, reason: 'Relay has not been asked yet' }, vertical: { url: null, reason: 'Relay has not been asked yet' } };
    this.input = { asked: opts.inputFeed || '', feed: null, url: null, reason: opts.inputFeed ? 'Relay has not been asked yet' : null };
    this.timer = null;
    this.stopped = true;
    this.polls = 0;
  }

  /** Read the token file (again). True when it holds something other than what is in memory. */
  readToken() {
    this.tokenReads++;
    let text = null;
    try {
      text = fs.readFileSync(this.opts.tokenFile, 'utf8').trim() || null;
    } catch {
      text = null;
    }
    const changed = text !== this.token;
    this.token = text;
    return changed;
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.readToken();
    this._soon(0);
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  _soon(ms) {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this._cycle();
    }, ms);
    this.timer.unref?.();
  }

  /** One request to Relay's API. → { status, body } (body: parsed JSON or null). Never throws for an HTTP answer. */
  async request(method, route, body) {
    const res = await this.fetch(`${this.base}${route}`, {
      method,
      headers: { authorization: `Bearer ${this.token ?? ''}`, accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(5000),
      redirect: 'error',
    });
    let parsed = null;
    try {
      parsed = await res.json();
    } catch {
      parsed = null;
    }
    return { status: res.status, body: parsed };
  }

  async _cycle() {
    if (this.stopped) return;
    let next = this.opts.pollMs ?? 5000;
    try {
      if (!this.token) {
        // No token to send: wait for the file like after a 401.
        throw Object.assign(new Error('the token file is missing or empty'), { unauthorized: true });
      }
      await this._once();
      this.unauthorized = 0;
      this.connected = true;
      this.lastError = null;
    } catch (err) {
      this.connected = false;
      if (err.unauthorized) {
        // Relay rotated the token (or has not written it yet): read the file again, and wait
        // longer each time it did not help.
        next = this.rereadMs[Math.min(this.unauthorized, this.rereadMs.length - 1)];
        this.unauthorized++;
        this.registered = false;
        this.lastError = 'Relay answered 401: the token file is read again';
        const changed = this.readToken();
        if (changed && this.token) {
          this.unauthorized = 0;
          next = 0; // a new token: use it at once
        }
        this._lost('Relay does not accept the token');
      } else {
        this.lastError = String(err.message || err).replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<url>');
        this._lost('Relay cannot be reached');
      }
      if (this.polls === 0 || err.unauthorized) this.opts.log?.(`Relay link: ${this.lastError}`);
    }
    this.polls++;
    this._soon(next);
  }

  /** Relay is gone or refuses us: the addresses we hold stay as they are (a show goes on), only the state says so. */
  _lost(why) {
    this.linkProblem = why;
  }

  async _once() {
    const check = (res, what) => {
      if (res.status === 401) throw Object.assign(new Error(`${what}: 401`), { unauthorized: true });
      if (res.status < 200 || res.status >= 300) throw new Error(`${what}: Relay answered ${res.status}${res.body?.code ? ` (${res.body.code})` : ''}`);
      return res.body;
    };
    if (!this.registered) {
      check(await this.request('PUT', `/apps/${LOCAL_OBS_APP_ID}`, { name: 'CTD OBS (server)', kind: 'ctd-obs-plugin', version: this.opts.version ?? '0.1.0', capabilities: ['obs.ingest'], resources: [] }), 'registering');
      this.registered = true;
      this.opts.log?.(`Relay link: registered as ${LOCAL_OBS_APP_ID} (profile ${this.profile})`);
    } else {
      const beat = await this.request('POST', `/apps/${LOCAL_OBS_APP_ID}/heartbeat`);
      if (beat.status === 404) this.registered = false; // Relay forgot us: register again next time
      else check(beat, 'heartbeat');
    }
    this.linkProblem = null;

    // Where to send: the two outputs.
    const ingest = check(await this.request('GET', `/profiles/${encodeURIComponent(this.profile)}/ingest`), 'reading the outputs');
    const outputs = {};
    for (const name of ['landscape', 'vertical']) {
      const feed = Array.isArray(ingest?.feeds) ? ingest.feeds.find((f) => f?.feed === name) : null;
      const url = typeof feed?.srtUrl === 'string' && feed.srtUrl ? feed.srtUrl : null;
      if (url === null) {
        outputs[name] = { url: null, reason: typeof feed?.srtUrlReason === 'string' && feed.srtUrlReason ? feed.srtUrlReason : 'Relay gave no SRT address for this output (the input is not marked as fed by CTD OBS (server), or SRT is off)' };
        continue;
      }
      const problem = this.opts.outputUrlProblem?.(url) ?? null;
      outputs[name] = problem ? { url: null, reason: `the address Relay gave ${problem}` } : { url, reason: null };
    }
    const outputsChanged = ['landscape', 'vertical'].some((n) => outputs[n].url !== this.outputs[n].url);
    this.outputs = outputs;
    if (outputsChanged) this.opts.onOutputs?.({ landscape: outputs.landscape.url, vertical: outputs.vertical.url });

    // What to read: one extra feed, when asked.
    if (this.input.asked) {
      const list = check(await this.request('GET', `/profiles/${encodeURIComponent(this.profile)}/guest-feeds`), 'reading the feeds');
      const feeds = Array.isArray(list?.guestFeeds) ? list.guestFeeds : [];
      const want = this.input.asked;
      const feed = want === 'first' ? feeds[0] : feeds.find((f) => f?.slot === want || f?.name === want);
      let url = null;
      let reason = null;
      if (!feed) reason = feeds.length ? 'Relay has no feed of that name on this profile' : 'this profile has no extra feed';
      else if (typeof feed.rtspReadUrl !== 'string' || !feed.rtspReadUrl) reason = "the feed has no rtspReadUrl (Relay's loopback RTSP listener is off)";
      else if (inputUrlProblem(feed.rtspReadUrl)) reason = `the address Relay gave ${inputUrlProblem(feed.rtspReadUrl)}`;
      else if (feed.online !== true) reason = 'the feed is offline';
      else url = feed.rtspReadUrl;
      const changed = url !== this.input.url;
      this.input = { asked: want, feed: feed ? { slot: feed.slot ?? null, name: feed.name ?? null, online: feed.online === true } : null, url, reason };
      if (changed) this.opts.onInput?.(url);
    }
  }

  /** For /healthz and /__stub/state: what the link knows. Never a token, a key, a password or an address that holds one. */
  report() {
    const out = (o) => ({ address: o.url !== null, reason: o.reason });
    return {
      connected: this.connected,
      registered: this.registered,
      appId: LOCAL_OBS_APP_ID,
      profile: this.profile,
      problem: this.connected ? null : (this.linkProblem ?? this.lastError),
      tokenReads: this.tokenReads,
      outputs: { landscape: out(this.outputs.landscape), vertical: out(this.outputs.vertical) },
      input: this.input.asked ? { asked: this.input.asked, feed: this.input.feed, reading: this.input.url !== null, reason: this.input.reason } : null,
    };
  }
}
