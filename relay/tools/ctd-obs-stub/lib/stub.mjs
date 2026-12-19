// The stub itself: CTD OBS's supervised mode, as Relay Pro sees it from outside.
// - web (CTD_OBS_WEB_PORT, loopback): GET /healthz; a page at / that shows the x-relaypro-identity
//   it received; /whoami, /echo. Paths are as Relay's proxy forwards them: the /obs prefix is
//   stripped, and CTD_OBS_WEB_BASE_PATH is only what the page puts in front of its own links.
// - obs-websocket 5 (CTD_OBS_WS_PORT, loopback), with the password in CTD_OBS_WS_PASSWORD_FILE.
// - optional test-pattern outputs (landscape, vertical) through FFmpeg.
// - simulated faults: slow start, crash, unhealthy states; a control API under /__stub/.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { acceptUpgrade } from './ws.mjs';
import { ObsModel, EventSub } from './obs.mjs';
import { IDENTITY_HEADER, IdentitySecretError, createIdentityVerifier, isForwarded, isLoopback, readIdentitySecret, unverifiedClaims } from './identity.mjs';
import { Publisher, outputUrlProblem } from './publisher.mjs';
import { RelayLink, relayUrlProblem } from './relay-link.mjs';

export const UNHEALTHY_MODES = ['crashed', 'no-outputs', 'low-fps', 'high-cpu', 'hang', 'starting'];
const STATE_FILE = 'ctd-obs-stub-state.json';
/** The exit code for a configuration error (EX_CONFIG): Relay's supervisor does not restart on it. */
export const EXIT_CONFIG = 78;

/** Options from the environment (the build contract) and argv (the stub's own flags). */
export function parseConfig(env = process.env, argv = []) {
  const num = (v, dflt) => (v === undefined || v === '' ? dflt : Number(v));
  const cfg = {
    supervised: env.CTD_OBS_SUPERVISED === '1',
    dataDir: env.CTD_OBS_DATA_DIR || '',
    host: env.CTD_OBS_BIND || '127.0.0.1',
    webPort: num(env.CTD_OBS_WEB_PORT, 4860),
    basePath: normBase(env.CTD_OBS_WEB_BASE_PATH ?? '/obs'),
    wsPort: num(env.CTD_OBS_WS_PORT, 4455),
    passwordFile: env.CTD_OBS_WS_PASSWORD_FILE || '',
    identityFile: env.CTD_OBS_IDENTITY_FILE || '',
    outputs: { landscape: env.CTD_OBS_OUTPUT_LANDSCAPE || '', vertical: env.CTD_OBS_OUTPUT_VERTICAL || '' },
    // The three agreed on 2026-12-16 (MAX-INTEGRATION.md): Relay's API on the internal link, the
    // built-in token's file, the profile. With the first two the stub acts as the CTD OBS plugin
    // does (lib/relay-link.mjs): it registers as ctd-obs-server and asks Relay where to send and
    // what to read. Without them it never calls Relay.
    relay: { url: env.CTD_OBS_RELAY_URL || '', tokenFile: env.CTD_OBS_RELAY_TOKEN_FILE || '', profile: env.CTD_OBS_RELAY_PROFILE || '' },
    // A feed to composite into both outputs (its name, its slot, or "first"); empty: the test pattern.
    inputFeed: env.CTD_OBS_STUB_INPUT_FEED || '',
    relayPollMs: num(env.CTD_OBS_STUB_RELAY_POLL_MS, 5000),
    envNames: Object.keys(env).sort(),
    ffmpeg: env.FFMPEG_PATH || 'ffmpeg',
    startDelayMs: num(env.CTD_OBS_STUB_START_DELAY_MS, 0),
    listenDelayMs: num(env.CTD_OBS_STUB_LISTEN_DELAY_MS, 0),
    crashAfterMs: num(env.CTD_OBS_STUB_CRASH_AFTER_MS, 0),
    crashCode: num(env.CTD_OBS_STUB_CRASH_CODE, 1),
    unhealthy: splitList(env.CTD_OBS_STUB_UNHEALTHY),
    control: env.CTD_OBS_STUB_CONTROL !== '0',
    ignoreSigterm: env.CTD_OBS_STUB_IGNORE_SIGTERM === '1',
    publishOnStream: env.CTD_OBS_STUB_PUBLISH_ON_STREAM === '1',
    noGpu: env.CTD_OBS_STUB_NO_GPU === '1',
    requireSupervised: false,
    scenes: splitList(env.CTD_OBS_STUB_SCENES),
    quiet: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const [flag, inline] = a.includes('=') ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : [a, undefined];
    const val = () => (inline !== undefined ? inline : argv[++i]);
    switch (flag) {
      case '--web-port': cfg.webPort = Number(val()); break;
      case '--ws-port': cfg.wsPort = Number(val()); break;
      case '--base-path': cfg.basePath = normBase(val()); break;
      case '--data-dir': cfg.dataDir = val(); break;
      case '--password-file': cfg.passwordFile = val(); break;
      case '--identity-file': cfg.identityFile = val(); break;
      case '--landscape-url': cfg.outputs.landscape = val(); break;
      case '--vertical-url': cfg.outputs.vertical = val(); break;
      case '--ffmpeg': cfg.ffmpeg = val(); break;
      case '--start-delay': cfg.startDelayMs = Number(val()); break;
      case '--listen-delay': cfg.listenDelayMs = Number(val()); break;
      case '--crash-after': cfg.crashAfterMs = Number(val()); break;
      case '--crash-code': cfg.crashCode = Number(val()); break;
      case '--unhealthy': cfg.unhealthy.push(...splitList(val())); break;
      case '--scenes': cfg.scenes = splitList(val()); break;
      case '--no-control': cfg.control = false; break;
      case '--ignore-sigterm': cfg.ignoreSigterm = true; break;
      case '--publish-on-stream': cfg.publishOnStream = true; break;
      case '--no-gpu': cfg.noGpu = true; break;
      case '--input-feed': cfg.inputFeed = val(); break;
      case '--relay-poll': cfg.relayPollMs = Number(val()); break;
      case '--require-supervised': cfg.requireSupervised = true; break;
      case '--quiet': cfg.quiet = true; break;
      case '--help': case '-h': cfg.help = true; break;
      default: throw new ConfigError(`Unknown option: ${a}`);
    }
  }
  for (const m of cfg.unhealthy) if (!UNHEALTHY_MODES.includes(m)) throw new ConfigError(`Unknown --unhealthy mode "${m}" (one of ${UNHEALTHY_MODES.join(', ')})`);
  for (const [k, v] of Object.entries({ webPort: cfg.webPort, wsPort: cfg.wsPort, startDelayMs: cfg.startDelayMs, listenDelayMs: cfg.listenDelayMs, crashAfterMs: cfg.crashAfterMs, crashCode: cfg.crashCode })) {
    if (!Number.isInteger(v) || v < 0) throw new ConfigError(`${k} must be a whole number ≥ 0`);
  }
  for (const [k, v] of Object.entries({ webPort: cfg.webPort, wsPort: cfg.wsPort })) if (v > 65535) throw new ConfigError(`${k} must be a port from 0 to 65535`);
  for (const name of ['landscape', 'vertical']) {
    const problem = cfg.outputs[name] ? outputUrlProblem(cfg.outputs[name]) : null;
    if (problem) throw new ConfigError(`CTD_OBS_OUTPUT_${name.toUpperCase()} ${problem}`);
  }
  // Relay's API is only ever called on this machine: the built-in token would be sent wherever
  // the address points.
  if (cfg.relay.url) {
    const problem = relayUrlProblem(cfg.relay.url);
    if (problem) throw new ConfigError(`CTD_OBS_RELAY_URL ${problem}`);
  }
  if (!Number.isInteger(cfg.relayPollMs) || cfg.relayPollMs < 100) throw new ConfigError('relayPollMs must be a whole number ≥ 100');
  // obs-websocket and CTD OBS Web are loopback only, whatever the container's environment says.
  if (!isLoopback(cfg.host)) throw new ConfigError(`CTD_OBS_BIND must be a loopback address (127.0.0.1 or ::1), not "${cfg.host}": CTD OBS's ports are never on the network`);
  return cfg;
}

export class ConfigError extends Error {}

function normBase(b) {
  let s = String(b || '').trim();
  if (!s || s === '/') return '';
  if (!s.startsWith('/')) s = `/${s}`;
  return s.replace(/\/+$/, '');
}

function splitList(v) {
  return String(v || '').split(',').map((s) => s.trim()).filter(Boolean);
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// The page's own script (GET /app.js, the browser's /obs/app.js): opens the page WebSocket under
// the base path and shows how that went in #ws-status[data-state] (connecting, open, closed, failed).
const PAGE_SCRIPT = `(() => {
  const el = document.getElementById('ws-status');
  const set = (s) => { el.dataset.state = s; el.textContent = s; };
  try {
    const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + (document.body.dataset.basePath || '') + '/ws');
    ws.onmessage = (e) => { try { if (JSON.parse(e.data).type === 'hello') set('open'); } catch {} };
    ws.onclose = () => set(el.dataset.state === 'open' ? 'closed' : 'failed');
  } catch { set('failed'); }
})();
`;

/**
 * Start the stub. Resolves once the web server listens (the WebSocket server follows after the start
 * delay). Returns { webPort, wsPort (0 until listening), ready: Promise, health(), obs, stop(), crash() }.
 * opts.onExit(code): called instead of process.exit for a simulated crash (tests in-process).
 */
export async function startStub(cfg, opts = {}) {
  const log = opts.log ?? ((msg) => cfg.quiet || process.stdout.write(`[ctd-obs-stub] ${msg}\n`));
  const exit = opts.onExit ?? ((code) => process.exit(code));

  if (cfg.requireSupervised && !cfg.supervised) throw new ConfigError('CTD_OBS_SUPERVISED=1 is required (--require-supervised)');
  if (cfg.supervised) {
    // Under Relay Pro the contract's variables are all there. One that is missing is Relay's
    // mistake, and a restart can't fix it: a configuration error (exit 78), not a quiet default.
    for (const [name, value] of [['CTD_OBS_DATA_DIR', cfg.dataDir], ['CTD_OBS_WS_PASSWORD_FILE', cfg.passwordFile], ['CTD_OBS_IDENTITY_FILE', cfg.identityFile]]) {
      if (!value) throw new ConfigError(`${name} is not set: Relay Pro sets it when CTD_OBS_SUPERVISED=1`);
    }
    try {
      readIdentitySecret(cfg.identityFile);
    } catch (err) {
      if (err instanceof IdentitySecretError) throw new ConfigError(`CTD_OBS_IDENTITY_FILE: ${err.message}`);
      throw err;
    }
  } else log('warning: CTD_OBS_SUPERVISED is not 1; running as if supervised anyway');

  // Data directory: made if missing (0700, as Relay makes it), must be writable; keeps the scene state across restarts.
  let saved = {};
  if (cfg.dataDir) {
    try {
      fs.mkdirSync(cfg.dataDir, { recursive: true, mode: 0o700 });
      fs.accessSync(cfg.dataDir, fs.constants.W_OK);
    } catch (err) {
      throw new ConfigError(`CTD_OBS_DATA_DIR ${cfg.dataDir} can't be made or written (${err.code || err.message})`);
    }
    try {
      saved = JSON.parse(fs.readFileSync(path.join(cfg.dataDir, STATE_FILE), 'utf8'));
    } catch {
      /* first start */
    }
  }
  const save = () => {
    if (!cfg.dataDir) return;
    const data = { scenes: obs.scenes.map((s) => s.name), program: obs.program, savedAt: new Date().toISOString() };
    try {
      fs.writeFileSync(path.join(cfg.dataDir, STATE_FILE), JSON.stringify(data, null, 2));
    } catch (err) {
      log(`could not save state (${err.code || err.message})`);
    }
  };

  // The obs-websocket password: read once to check it is there, then again for each new session
  // (Relay may write a new one while CTD OBS runs). → the password; null when no file is configured
  // (by hand only: authentication off); undefined when the file can't be read or is empty. An
  // unusable file never means "no authentication": the session is refused.
  const readPassword = () => {
    if (!cfg.passwordFile) return null;
    let p;
    try {
      p = fs.readFileSync(cfg.passwordFile, 'utf8').replace(/\r?\n$/, '');
    } catch (err) {
      log(`websocket password file unreadable (${err.code || err.message}); refusing sessions`);
      return undefined;
    }
    if (p === '') {
      log('websocket password file is empty; refusing sessions');
      return undefined;
    }
    return p;
  };
  if (cfg.passwordFile) {
    if (readPassword() === undefined) throw new ConfigError('CTD_OBS_WS_PASSWORD_FILE is set but cannot be read, or is empty');
  } else log('warning: CTD_OBS_WS_PASSWORD_FILE is not set; obs-websocket authentication is off');

  const unhealthy = new Set(cfg.unhealthy);
  const state = {
    phase: 'starting', // starting | running | crashed
    fps: null,
    cpu: null,
    skippedFrames: 0,
    outputs: { landscape: 'off', vertical: 'off' },
    outputsOverride: null,
    // What /healthz says of the renderer and the vertical canvas, when a test set it (POST /__stub/health).
    reported: {},
    // What GET /api/logs answers (the real one sends CTD OBS's own log, masked); a test sets its own (POST /__stub/log).
    logLines: ['00:00:00.000: stand-in CTD OBS: started', '00:00:00.100: stand-in CTD OBS: outputs ready'],
  };

  const health = () => {
    const obsState = unhealthy.has('crashed') ? 'crashed' : unhealthy.has('starting') && state.phase !== 'crashed' ? 'starting' : state.phase;
    const running = obsState === 'running';
    let outputs = { ...state.outputs, ...(state.outputsOverride || {}) };
    if (unhealthy.has('no-outputs')) outputs = { landscape: 'error', vertical: 'error' };
    const fps = state.fps ?? (unhealthy.has('low-fps') ? 9 : running ? 30 : 0);
    const cpu = state.cpu ?? (unhealthy.has('high-cpu') ? 98.5 : running ? 3.2 : 0);
    if (unhealthy.has('low-fps') && running) state.skippedFrames += 7;
    const ok = running && outputs.landscape !== 'error' && outputs.vertical !== 'error' && fps >= 20 && cpu < 95;
    // With the built-in connection: what Relay said, and why an output is off (never an address).
    // A server without a graphics card, as a fresh CTD OBS is there: drawn on the CPU, landscape only.
    const noGpu = cfg.noGpu ? { renderer: 'software', rendererName: 'llvmpipe (stub)', verticalCanvas: false } : {};
    return { ok, obs: obsState, outputs, fps, cpu, skippedFrames: state.skippedFrames, ...noGpu, ...state.reported, ...(link ? { relay: link.report() } : {}) };
  };

  const obs = new ObsModel({
    scenes: cfg.scenes.length ? cfg.scenes : saved.scenes,
    currentScene: saved.program,
    hooks: {
      ready: () => health().obs === 'running',
      health,
      log,
      onSceneChange: (sceneName) => {
        save();
        toPage({ type: 'scene', sceneName });
      },
      onStreamChange: (active) => {
        if (!cfg.publishOnStream) return;
        for (const p of publishers) active ? p.start() : p.stop();
      },
    },
    vendors: {
      'ctd-obs': {
        GetHealth: () => health(),
        Ping: (d) => ({ pong: true, at: Date.now(), requestData: d }),
      },
    },
  });

  // The built-in connection: with Relay's address and the token's file, act as the plugin does.
  const linked = !!(cfg.relay?.url && cfg.relay?.tokenFile);
  let inputUrl = null; // the feed to composite, as Relay gave it (never logged)

  // Outputs. An address set by hand (CTD_OBS_OUTPUT_*) is used as it is; with the link, the others
  // are wherever Relay says (GET /profiles/{id}/ingest), and off until it has said.
  const publishers = [];
  const byName = {};
  for (const name of ['landscape', 'vertical']) {
    const url = cfg.outputs[name];
    if (!url && !linked) continue;
    // --no-gpu: the vertical canvas is off. Nothing is ever sent to the vertical input (Relay makes it).
    if (cfg.noGpu && name === 'vertical') continue;
    const p = new Publisher({
      name,
      url: url || null,
      ffmpeg: cfg.ffmpeg,
      log,
      input: () => inputUrl,
      onState: (s) => {
        state.outputs[name] = s;
        log(`${name} output: ${s}`);
      },
    });
    p.fromRelay = !url;
    publishers.push(p);
    byName[name] = p;
  }

  const link = linked
    ? new RelayLink({
        url: cfg.relay.url,
        tokenFile: cfg.relay.tokenFile,
        profile: cfg.relay.profile,
        inputFeed: cfg.inputFeed,
        pollMs: cfg.relayPollMs,
        log,
        outputUrlProblem,
        onOutputs: (urls) => {
          for (const name of ['landscape', 'vertical']) if (byName[name]?.fromRelay) byName[name].setUrl(urls[name]);
        },
        onInput: (url) => {
          inputUrl = url;
          log(`input feed: ${url ? 'reading' : 'none'}`);
          for (const p of publishers) p.refresh();
        },
      })
    : null;

  // The built-in token's file: whether it is there to read. Its contents are never read into the stub.
  const relayToken = () => {
    if (!cfg.relay?.tokenFile) return 'unset';
    try {
      fs.accessSync(cfg.relay.tokenFile, fs.constants.R_OK);
      return 'readable';
    } catch {
      return 'unreadable';
    }
  };
  if (cfg.relay?.url || cfg.relay?.tokenFile || cfg.relay?.profile) {
    log(`Relay link given: API ${cfg.relay.url ? 'set' : 'not set'}, token file ${relayToken()}, profile ${cfg.relay.profile ? 'set' : 'not set'} (${linked ? 'the stub registers as ctd-obs-server and asks Relay for its outputs and feeds' : 'the address and the token file are both needed: the stub does not call Relay'})`);
  }

  // However the stub ends (a simulated crash, an uncaught error), FFmpeg does not outlive it.
  // Only SIGKILL of the stub itself leaves it behind: see the README's limits.
  const killPublishers = () => publishers.forEach((p) => p.kill());
  if (publishers.length) process.on('exit', killPublishers);

  // ---------- web ----------
  const identity = createIdentityVerifier({ file: cfg.identityFile, log });
  const json = (res, status, body) => {
    const text = JSON.stringify(body, null, 2);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(text) });
    res.end(text);
  };
  const readBody = (req) =>
    new Promise((resolve) => {
      let data = '';
      req.setEncoding('utf8');
      req.on('data', (c) => {
        if (data.length < 65536) data += c;
      });
      req.on('end', () => {
        try {
          resolve(data ? JSON.parse(data) : {});
        } catch {
          resolve(null);
        }
      });
    });

  const base = cfg.basePath;
  const web = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://stub.invalid');
    const p = url.pathname;

    if (p === '/healthz') {
      if (unhealthy.has('hang')) return; // never answers: the supervisor's probe times out
      const h = health();
      return json(res, h.ok ? 200 : 503, h);
    }

    if (p.startsWith('/__stub/')) {
      // For tests, straight to the port: never through Relay's proxy, where any signed-in person
      // could crash the child with it. A forwarded request does not find it.
      if (!cfg.control || isForwarded(req) || req.headers[IDENTITY_HEADER] !== undefined || req.headers['x-forwarded-prefix'] !== undefined) return json(res, 404, { error: 'not_found' });
      return control(req, res, p.slice('/__stub/'.length));
    }

    // Relay's proxy strips the prefix (docs/relay-pro/MAX-INTEGRATION.md): /obs/x arrives as /x with
    // X-Forwarded-Prefix: /obs. A path that still carries it was forwarded the wrong way: say so.
    if (base && (p === base || p.startsWith(`${base}/`))) return json(res, 404, { error: 'not_found', code: 'prefix_not_stripped', path: p });

    const forwardedPrefix = typeof req.headers['x-forwarded-prefix'] === 'string' ? req.headers['x-forwarded-prefix'] : null;
    // What the proxy forwarded, for proxy tests: never refused, the identity only reported. The one
    // route that answers without a valid identity (with /healthz and the control API).
    if (p === '/echo') {
      const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await readBody(req);
      const id = identity.of(req);
      const report = { present: id.present, verified: id.verified === true, reason: id.reason ?? null, claims: id.present ? unverifiedClaims(req.headers[IDENTITY_HEADER]) : null };
      return json(res, 200, { method: req.method, path: req.url, basePath: base, forwardedPrefix, headers: req.headers, body, identity: report });
    }

    // Everything else is CTD OBS Web: it trusts only Relay's signed identity (its own login is off
    // in supervised mode), so a request without a valid one is refused, as Overlay refuses it.
    const id = identity.of(req);
    if (!id.verified) return json(res, 401, unauthorized(id));

    if (p === '/') {
      const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>CTD OBS (stub)</title>
<style>body{font:15px system-ui,sans-serif;margin:24px;background:#111;color:#eee}a{color:#8cf}code,pre{background:#222;padding:2px 4px;border-radius:4px}pre{padding:12px;overflow:auto}.ok{color:#6c6}.bad{color:#e66}</style>
</head><body data-base-path="${esc(base)}" data-forwarded-prefix="${esc(forwardedPrefix ?? '')}">
<h1>CTD OBS <small>(stub)</small></h1>
<p>OBS: <b id="obs">${esc(health().obs)}</b></p>
<h2>Identity</h2>
<p id="identity-status" data-present="true" data-verified="true" class="ok">Signed in by Relay Pro</p>
<p>User: <b id="identity-name">${esc(id.user.name)}</b> (<span id="identity-role">${esc(id.user.role)}</span>${id.user.owner ? ', owner' : ''})</p>
<pre id="identity-json">${esc(JSON.stringify(id.user, null, 2))}</pre>
<p>Request: <code>${esc(req.method)} ${esc(req.url)}</code></p>
<p>Links carry the base path: <a id="link-whoami" href="${esc(base)}/whoami">${esc(base)}/whoami</a></p>
<p>Page WebSocket (<code>${esc(base)}/ws</code>): <b id="ws-status" data-state="connecting">connecting</b></p>
<script src="${esc(base)}/app.js" defer></script>
</body></html>`;
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(html);
    }
    if (p === '/app.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(PAGE_SCRIPT);
    }
    // The seam Relay Max's own UI calls (never the browser): the engine's log, as text, one line each.
    // The real server masks it with the Logs panel's rules; the stand-in sends its lines as they are.
    if (p === '/api/logs') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'method_not_allowed' });
      if (health().obs !== 'running') return json(res, 503, { error: "Video isn't running." });
      const m = /[?&]tail=(\d{1,6})(?:&|$)/.exec(url.search);
      const tail = Math.max(1, Math.min(5000, m ? Number(m[1]) : 500));
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(`${state.logLines.slice(-tail).join('\n')}\n`);
    }
    if (p === '/whoami') return json(res, 200, { method: req.method, path: req.url, basePath: base, forwardedPrefix, identity: { present: true, verified: true, reason: null, claims: id.claims } });
    return json(res, 404, { error: 'not_found', path: p });
  });

  // The page's WebSocket: the browser opens /obs/ws, the stub gets GET /ws. The upgrade request
  // carries the identity header too, and it is checked the same way before the socket is taken.
  const pageSockets = new Set();
  const refuseUpgrade = (socket, status, body) => {
    const text = JSON.stringify(body);
    socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nConnection: close\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
  };
  web.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    const p = new URL(req.url, 'http://stub.invalid').pathname;
    if (base && (p === base || p.startsWith(`${base}/`))) return refuseUpgrade(socket, 404, { error: 'not_found', code: 'prefix_not_stripped', path: p });
    if (p !== '/ws') return refuseUpgrade(socket, 404, { error: 'not_found', path: p });
    if (health().obs === 'crashed') return socket.destroy();
    const id = identity.of(req);
    if (!id.verified) return refuseUpgrade(socket, 401, unauthorized(id));
    const conn = acceptUpgrade(req, socket, head);
    if (!conn) return;
    pageSockets.add(conn);
    conn.on('close', () => pageSockets.delete(conn));
    conn.on('message', (text, binary) => {
      if (binary) return conn.close(1003, 'Text messages only');
      conn.send(JSON.stringify({ type: 'echo', data: text }));
    });
    conn.send(JSON.stringify({ type: 'hello', path: req.url, user: id.user, obs: health().obs, program: obs.program }));
  });
  const toPage = (msg) => {
    for (const c of pageSockets) c.send(JSON.stringify(msg));
  };

  function unauthorized(id) {
    return { error: 'unauthorized', code: id.present ? 'identity_invalid' : 'identity_required', reason: id.reason ?? null };
  }

  async function control(req, res, what) {
    if (req.method === 'GET' && what === 'state') {
      return json(res, 200, {
        health: health(),
        program: obs.program,
        scenes: obs.scenes.map((s) => s.name),
        stream: obs.stream.active,
        record: obs.record.active,
        sessions: [...obs.sessions].filter((s) => s.identified).length,
        pageSockets: pageSockets.size,
        unhealthy: [...unhealthy],
        wsPort: wsPort(),
        // What Relay gave the child, for the supervisor's tests: names and paths, never a secret's value.
        contract: { supervised: cfg.supervised, dataDir: cfg.dataDir, basePath: cfg.basePath, passwordFile: cfg.passwordFile, identityFile: cfg.identityFile },
        relay: { url: cfg.relay.url, tokenFile: cfg.relay.tokenFile, token: relayToken(), profile: cfg.relay.profile },
        // The built-in connection, when the stub uses it: what it asked and got, never a secret.
        ...(link ? { link: link.report() } : {}),
        envNames: cfg.envNames ?? [],
        publishers: publishers.map((p) => ({ name: p.opts.name, state: p.state, pid: p.pid, restarts: p.restarts })),
        listening: { host: web.address()?.address ?? null, webPort: web.address()?.port ?? 0, wsPort: wsPort() },
      });
    }
    if (req.method === 'GET' && what === 'vendor-log') return json(res, 200, { requests: obs.vendorLog });
    if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' });
    const body = await readBody(req);
    if (body === null || typeof body !== 'object') return json(res, 400, { error: 'invalid_json' });
    switch (what) {
      case 'crash':
        json(res, 202, { crashing: true });
        setTimeout(() => crash(Number.isInteger(body.code) ? body.code : cfg.crashCode), 50);
        return;
      case 'health': {
        // { unhealthy?: string[], fps?, cpu?, skippedFrames?, outputs?: { landscape?, vertical? }, phase?,
        //   renderer?: 'software' | 'gpu' | null, verticalCanvas?: boolean | null, fpsTarget?: number | null }  (null: as started)
        if (Array.isArray(body.unhealthy)) {
          const bad = body.unhealthy.find((m) => !UNHEALTHY_MODES.includes(m));
          if (bad) return json(res, 400, { error: 'unknown_mode', mode: bad });
          unhealthy.clear();
          body.unhealthy.forEach((m) => unhealthy.add(m));
          if (unhealthy.has('crashed')) dropSessions();
        }
        for (const k of ['fps', 'cpu', 'skippedFrames']) if (k in body) state[k] = body[k] === null ? (k === 'skippedFrames' ? 0 : null) : Number(body[k]);
        if ('outputs' in body) state.outputsOverride = body.outputs;
        // What it REPORTS only: a test of Relay's side of the vertical switch. No output is started or stopped.
        for (const k of ['renderer', 'verticalCanvas', 'fpsTarget', 'renderTimeMs', 'renderLagged', 'encodeLagged', 'memoryMb', 'record']) {
          if (!(k in body)) continue;
          if (body[k] === null) delete state.reported[k];
          else state.reported[k] = body[k];
        }
        return json(res, 200, health());
      }
      case 'log': {
        // POST /__stub/log {lines: [...]}: what GET /api/logs answers from now on.
        if (!Array.isArray(body.lines) || body.lines.some((l) => typeof l !== 'string')) return json(res, 400, { error: 'lines_required' });
        state.logLines = body.lines.slice(0, 5000);
        return json(res, 200, { lines: state.logLines.length });
      }
      case 'scene':
        try {
          obs.setProgram(String(body.sceneName));
          return json(res, 200, { program: obs.program });
        } catch (err) {
          return json(res, 404, { error: 'not_found', message: err.message });
        }
      case 'event':
        if (typeof body.eventType !== 'string') return json(res, 400, { error: 'eventType_required' });
        obs.emit(body.eventType, Number.isInteger(body.eventIntent) ? body.eventIntent : EventSub.General, body.eventData);
        return json(res, 200, { sent: true });
      case 'vendor-event':
        if (typeof body.vendorName !== 'string' || typeof body.eventType !== 'string') return json(res, 400, { error: 'vendorName_and_eventType_required' });
        obs.emit('VendorEvent', EventSub.Vendors, { vendorName: body.vendorName, eventType: body.eventType, eventData: body.eventData ?? {} });
        return json(res, 200, { sent: true });
      default:
        return json(res, 404, { error: 'not_found' });
    }
  }

  // ---------- obs-websocket ----------
  const ws = http.createServer((req, res) => {
    res.writeHead(426, { 'content-type': 'text/plain', upgrade: 'websocket' });
    res.end('obs-websocket: WebSocket upgrade required\n');
  });
  ws.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    if (health().obs === 'crashed') return socket.destroy();
    // One read per connection: the password this session is held to is the one checked here.
    const password = readPassword();
    if (password === undefined) return socket.destroy();
    const conn = acceptUpgrade(req, socket, head, { protocols: ['obswebsocket.json'] });
    if (conn) obs.attach(conn, password);
  });
  const sockets = new Set();
  for (const srv of [web, ws]) {
    srv.on('connection', (s) => {
      sockets.add(s);
      s.on('close', () => sockets.delete(s));
    });
  }

  function dropSessions() {
    for (const s of obs.sessions) s.conn.terminate();
    for (const c of pageSockets) c.terminate();
  }
  const listen = (srv, port) =>
    new Promise((resolve, reject) => {
      srv.once('error', reject);
      srv.listen(port, cfg.host, () => {
        srv.off('error', reject);
        resolve(srv.address().port);
      });
    });
  const wsPort = () => (ws.listening ? ws.address().port : 0);

  const timers = [];
  const later = (ms, fn) => {
    const t = setTimeout(fn, ms);
    timers.push(t);
    return t;
  };
  let stopping = null;

  // Once: a second SIGTERM while the first stop is still waiting for FFmpeg waits with it, it does
  // not exit ahead of it.
  function stop() {
    stopping ??= (async () => {
      timers.forEach(clearTimeout);
      obs.emit('ExitStarted', EventSub.General);
      obs.closeAll(1001, 'Server stopping');
      for (const c of pageSockets) c.close(1001, 'Server stopping');
      link?.stop();
      // FFmpeg is gone before the stub is: an OBS that has quit sends nothing more.
      await Promise.all(publishers.map((p) => p.stop()));
      process.off('exit', killPublishers);
      await new Promise((r) => setTimeout(r, 20));
      for (const s of sockets) s.destroy();
      await Promise.all([web, ws].map((srv) => (srv.listening ? new Promise((r) => srv.close(() => r())) : null)));
    })();
    return stopping;
  }

  function crash(code = cfg.crashCode) {
    log(`simulated crash (exit ${code})`);
    state.phase = 'crashed';
    link?.stop();
    killPublishers();
    dropSessions();
    for (const s of sockets) s.destroy();
    exit(code);
  }

  if (cfg.listenDelayMs) {
    log(`listen delay ${cfg.listenDelayMs} ms`);
    await new Promise((r) => setTimeout(r, cfg.listenDelayMs));
  }
  const webPort = await listen(web, cfg.webPort);
  log(`web on http://${cfg.host}:${webPort}/ (healthz /healthz; behind Relay Pro at ${base}/)`);

  const ready = new Promise((resolve, reject) => {
    later(cfg.startDelayMs, async () => {
      try {
        const port = await listen(ws, cfg.wsPort);
        state.phase = 'running';
        log(`obs-websocket on ws://${cfg.host}:${port} (auth ${cfg.passwordFile ? 'on' : 'off'})`);
        if (!cfg.publishOnStream) publishers.forEach((p) => p.start());
        link?.start();
        if (cfg.crashAfterMs) later(cfg.crashAfterMs, () => crash());
        resolve({ webPort, wsPort: port });
      } catch (err) {
        reject(err);
      }
    });
  });
  ready.catch(() => {});

  return {
    get webPort() {
      return webPort;
    },
    get wsPort() {
      return wsPort();
    },
    ready,
    health,
    obs,
    stop,
    crash,
    unhealthy,
    ignoreSigterm: cfg.ignoreSigterm,
  };
}
