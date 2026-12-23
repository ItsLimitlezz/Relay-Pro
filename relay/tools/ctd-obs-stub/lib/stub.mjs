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
    // The recording, as the real server reports it; a test's own value (POST /__stub/health) wins.
    return { ok, obs: obsState, outputs, fps, cpu, skippedFrames: state.skippedFrames, ...noGpu, record: recordState(), ...state.reported, ...(link ? { relay: link.report() } : {}) };
  };

  // ---- the recording: OBS's own record output (lib/obs.mjs), as /healthz and /api/record say it -------
  // (`model` is the OBS model made further down: /healthz is asked for while it is being made.)
  let model = null;
  // Faults a test sets (POST /__stub/record), as the real engine showed them once (why is not known):
  // `noWrite` (it says it records, the file stays at 0 bytes, its running time and
  // its bytes stand still) and `noStop` (it takes a stop, answers 200, and goes on recording).
  // `bytes: true` adds `record.bytes`, as an engine that reports what it has written does.
  const rec = { pausedAt: 0, pausedMs: 0, lastFile: null, noWrite: false, noStop: false, bytes: false, frozenAt: null };
  const recordMs = () => {
    if (!model.record.active) return 0;
    if (rec.frozenAt !== null) return rec.frozenAt;
    return (model.record.paused ? rec.pausedAt : Date.now()) - model.record.since - rec.pausedMs;
  };
  const recordState = () => {
    if (!model) return { active: false, paused: false, timecode: '00:00:00.000' };
    const ms = Math.max(0, recordMs());
    const p = (n, w = 2) => String(Math.floor(n)).padStart(w, '0');
    const timecode = `${p(ms / 3_600_000)}:${p((ms / 60_000) % 60)}:${p((ms / 1000) % 60)}.${p(ms % 1000, 3)}`;
    // about 2.5 Mbit/s while it writes
    const bytes = rec.bytes ? { bytes: model.record.active ? Math.floor(ms * 312) : 0 } : {};
    return { active: model.record.active, paused: model.record.active && model.record.paused, timecode, ...(rec.lastFile ? { lastFile: rec.lastFile } : {}), ...bytes };
  };
  const recordAction = (action) => {
    if (action === 'start') {
      model.setRecord(true);
      rec.pausedAt = 0;
      rec.pausedMs = 0;
      rec.frozenAt = rec.noWrite ? 0 : null;
      // A file it made and never writes to: 0 bytes in the recordings folder.
      if (rec.noWrite && recDir && model.record.path) {
        try {
          fs.mkdirSync(recDir, { recursive: true, mode: 0o700 });
          fs.closeSync(fs.openSync(path.join(recDir, model.record.path.split('/').pop()), 'w'));
        } catch {
          /* a folder that can't be written */
        }
      }
    } else if (action === 'stop') {
      if (!model.record.active) return model.setRecord(false); // OBS's own "not running"
      if (rec.noStop) return; // taken, and nothing happens: it goes on saying it records
      const recorded = model.record.path;
      model.setRecord(false);
      rec.lastFile = recorded ? recorded.split('/').pop() : rec.lastFile; // a name, never the folder
      // What was recorded is a file in the recordings folder, as with the real one (a few bytes here).
      if (recDir && rec.lastFile) {
        try {
          fs.mkdirSync(recDir, { recursive: true, mode: 0o700 });
          fs.writeFileSync(path.join(recDir, rec.lastFile), Buffer.alloc(64 * 1024, 7));
        } catch {
          /* a folder that can't be written: the list says nothing of it */
        }
      }
    } else if (action === 'pause') {
      if (!model.record.active) throw new Error('The record output is not running.');
      if (model.record.paused) throw new Error('The record output is already paused.');
      model.record.paused = true;
      rec.pausedAt = Date.now();
    } else {
      if (!model.record.active || !model.record.paused) throw new Error('The record output is not paused.');
      model.record.paused = false;
      rec.pausedMs += Date.now() - rec.pausedAt;
    }
  };

  // ---- the recordings folder: the real server's /api/recordings, over real files -------------------
  // <data dir>/recordings, by name only. A file is a recording when it is a regular file with a
  // recording's extension; one being written (the newest while OBS records, or written in the last
  // 5 s) can be neither downloaded nor deleted. Ranges are single byte ranges.
  const REC_TYPES = { '.mkv': 'video/x-matroska', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.flv': 'video/x-flv', '.ts': 'video/mp2t', '.m4v': 'video/mp4', '.webm': 'video/webm' };
  const REC_BUSY_MS = 5000;
  const recDir = cfg.dataDir ? path.join(cfg.dataDir, 'recordings') : '';
  const recMeta = { durations: new Map(), freeBytes: undefined };
  const recName = (name) => typeof name === 'string' && name.length > 0 && name.length <= 255 && name !== '.' && name !== '..' && !/[/\\\0]/.test(name) && Object.hasOwn(REC_TYPES, path.extname(name).toLowerCase());
  const recEntries = () => {
    let names = [];
    try {
      names = fs.readdirSync(recDir);
    } catch {
      return [];
    }
    const out = [];
    for (const name of names) {
      if (!recName(name)) continue;
      try {
        const st = fs.lstatSync(path.join(recDir, name));
        if (st.isFile()) out.push({ name, st });
      } catch {
        /* gone since it was listed */
      }
    }
    return out;
  };
  const recBusy = (list) => {
    const busy = new Set(list.filter((e) => Date.now() - e.st.mtimeMs < REC_BUSY_MS).map((e) => e.name));
    if (model?.record.active && list.length) busy.add(list.reduce((a, b) => (b.st.mtimeMs > a.st.mtimeMs ? b : a)).name);
    return busy;
  };
  const recList = () => {
    const all = recEntries();
    const busy = recBusy(all);
    const recordings = all.map(({ name, st }) => ({ name, size: st.size, recording: busy.has(name), duration: busy.has(name) ? null : (recMeta.durations.get(name) ?? null), created: new Date(st.birthtimeMs > 0 ? st.birthtimeMs : st.mtimeMs).toISOString() }));
    recordings.sort((a, b) => (a.created < b.created ? 1 : a.created > b.created ? -1 : 0));
    let freeBytes = null;
    let totalBytes = null;
    try {
      const st = fs.statfsSync(recDir);
      freeBytes = st.bavail * st.bsize;
      totalBytes = st.blocks * st.bsize;
    } catch {
      /* unknown */
    }
    if (recMeta.freeBytes !== undefined) freeBytes = recMeta.freeBytes;
    return { recordings, freeBytes, totalBytes };
  };
  // "bytes=a-b" | "bytes=a-" | "bytes=-n": { start, end }, null (send it whole) or 'bad' (416).
  const recRange = (header, size) => {
    if (!header) return null;
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
    if (!m || (m[1] === '' && m[2] === '')) return String(header).includes(',') ? null : 'bad';
    let start;
    let end;
    if (m[1] === '') {
      const n = Number(m[2]);
      if (n === 0) return 'bad';
      start = Math.max(0, size - n);
      end = size - 1;
    } else {
      start = Number(m[1]);
      end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
    }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) return 'bad';
    return { start, end };
  };

  // ---- /api/video: what the real server reads from OBS, held here in memory -----------------------
  const VIDEO_STOP_WORDS = {
    video: 'Stop the show to change the picture size or frame rate.',
    encoder: 'Stop the show to change the encoder or bitrate.',
    audio: 'Stop the show to change the audio. It applies after Restart video.',
    verticalSize: 'Stop the vertical to change its size.',
    recording: 'Stop the recording to change its format or quality.',
    videoWhileRecording: 'Stop the recording to change the picture size or frame rate.',
    encoderWhileRecording: 'Stop the recording to change the encoder or bitrate.',
  };
  // What a recording is written as, and (Simple output) its quality: the real server's own choices and labels.
  const REC_FORMAT_OPTIONS = [['mkv', 'Matroska (.mkv)'], ['mp4', 'MP4 (.mp4)'], ['mov', 'QuickTime (.mov)'], ['hybrid_mp4', 'Hybrid MP4 (.mp4)'], ['fragmented_mp4', 'Fragmented MP4 (.mp4)'], ['mpegts', 'MPEG-TS (.ts)']];
  const REC_QUALITY_OPTIONS = [['Stream', 'Same as stream'], ['Small', 'High quality, medium file size'], ['HQ', 'Indistinguishable quality, large file size']];
  const recOptions = (list) => list.map(([value, label]) => ({ value, label }));
  const VIDEO_PRESETS = ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow'];
  const VIDEO_CHANNELS = [1, 2, 3, 4, 5, 6, 8];
  const VIDEO_ON_AIR = new Set(['live', 'reconnecting', 'starting']);
  const SOFTWARE_WARNING = 'This server draws the picture without a graphics card. With the vertical canvas on, it may not keep up.';
  const video = {
    video: { baseWidth: 1920, baseHeight: 1080, outputWidth: 1920, outputHeight: 1080, fpsNum: 30, fpsDen: 1 },
    encoder: { mode: 'simple', id: 'x264', bitrateKbps: 6000, preset: 'veryfast', keyframeSec: 2 },
    audio: { sampleRate: 48000, channels: 2 },
    verticalSize: { width: 1080, height: 1920 },
    recording: { format: 'mkv', quality: 'Stream' },
    // false: an engine from before it had recording settings (no `recording`, no `sending.recording`).
    recordingSettings: true,
  };
  // ---- /api/ndi: the NDI module's answer, held here in memory ---------------------------------------
  const ndi = { configured: 'off', paused: false, sendProgram: true, sendVertical: false };
  const ndiAnswer = () => {
    const running = ndi.configured === 'send' && !ndi.paused;
    return {
      available: true,
      status: {
        mode: ndi.configured,
        configured: ndi.configured,
        paused: ndi.paused,
        launchDisabled: false,
        loaded: true,
        version: '6.4.0.2',
        installed: '6.4.0.2',
        message: '',
        senders: running ? (ndi.sendProgram ? 1 : 0) + (ndi.sendVertical ? 1 : 0) : 0,
        maxSenders: 8,
        dropped: 0,
        program: running && ndi.sendProgram,
        vertical: running && ndi.sendVertical,
        sendProgram: ndi.sendProgram,
        sendVertical: ndi.sendVertical,
      },
      filters: [],
    };
  };
  const videoSettings = () => {
    const h = health();
    const simple = video.encoder.mode === 'simple';
    const rec = video.recordingSettings;
    return {
      video: { ...video.video },
      encoder: { ...video.encoder },
      audio: { ...video.audio },
      vertical: { enabled: h.verticalCanvas !== false, warning: h.renderer === 'software' ? SOFTWARE_WARNING : '', ...video.verticalSize },
      ...(rec ? { recording: { format: video.recording.format, quality: simple ? video.recording.quality : null, formats: recOptions(REC_FORMAT_OPTIONS), qualities: simple ? recOptions(REC_QUALITY_OPTIONS) : [] } } : {}),
      sending: { landscape: VIDEO_ON_AIR.has(h.outputs.landscape), vertical: VIDEO_ON_AIR.has(h.outputs.vertical), ...(rec ? { recording: !!h.record?.active } : {}) },
      resetNeeded: { video: 'stop', encoder: 'stop', audio: 'restart', verticalSize: 'stop-vertical', verticalEnabled: 'none', ...(rec ? { recording: 'stop-recording' } : {}) },
    };
  };
  // A PUT body checked against the settings as they are: { plan: [[group, apply]] } or { error, status, group }.
  const planVideo = (body, current) => {
    const plan = [];
    const needStop = [];
    const bad = (error, group) => ({ error, group, status: 400 });
    const int = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : null);
    const live = current.sending.landscape || current.sending.vertical;
    if (body.video !== undefined) {
      const v = body.video || {};
      const d = {};
      if (v.baseWidth !== undefined || v.baseHeight !== undefined) {
        d.baseWidth = int(v.baseWidth, 64, 8192);
        d.baseHeight = int(v.baseHeight, 64, 8192);
        if (d.baseWidth === null || d.baseHeight === null) return bad('baseWidth and baseHeight go together, 64 to 8192', 'video');
      }
      if (v.outputWidth !== undefined || v.outputHeight !== undefined) {
        d.outputWidth = int(v.outputWidth, 64, 8192);
        d.outputHeight = int(v.outputHeight, 64, 8192);
        if (d.outputWidth === null || d.outputHeight === null) return bad('outputWidth and outputHeight go together, 64 to 8192', 'video');
      }
      if (v.fpsNum !== undefined || v.fpsDen !== undefined) {
        d.fpsNum = int(v.fpsNum, 1, 240000);
        d.fpsDen = int(v.fpsDen, 1, 1001);
        if (d.fpsNum === null || d.fpsDen === null || d.fpsNum / d.fpsDen > 240) return bad('fpsNum and fpsDen go together, at most 240 fps', 'video');
      }
      if (Object.keys(d).length) {
        // OBS refuses a video reset while any output runs; the words say which one to stop.
        if (live) needStop.push('video');
        else if (current.sending.recording) needStop.push('videoWhileRecording');
        plan.push(['video', () => Object.assign(video.video, d)]);
      }
    }
    if (body.encoder !== undefined) {
      const e = body.encoder || {};
      if (e.id !== undefined && e.id !== current.encoder.id) return bad("The encoder itself can't be changed here yet.", 'encoder');
      const d = {};
      if (e.bitrateKbps !== undefined) {
        d.bitrateKbps = int(e.bitrateKbps, 300, 50000);
        if (d.bitrateKbps === null) return bad('bitrateKbps is 300 to 50000', 'encoder');
      }
      if (e.preset !== undefined) {
        if (!VIDEO_PRESETS.includes(e.preset) || current.encoder.id !== 'x264') return bad(`preset is one of ${VIDEO_PRESETS.join(', ')} (x264 only)`, 'encoder');
        d.preset = e.preset;
      }
      if (Object.keys(d).length) {
        if (current.encoder.mode !== 'simple') return { error: "This profile uses Advanced output; its encoder can't be changed here.", group: 'encoder', status: 409 };
        // A recording can share the stream's encoder ("Same as stream"): it holds the encoder too.
        if (live) needStop.push('encoder');
        else if (current.sending.recording) needStop.push('encoderWhileRecording');
        plan.push(['encoder', () => Object.assign(video.encoder, d)]);
      }
    }
    if (body.audio !== undefined) {
      const a = body.audio || {};
      const d = {};
      if (a.sampleRate !== undefined) {
        if (a.sampleRate !== 44100 && a.sampleRate !== 48000) return bad('sampleRate is 44100 or 48000', 'audio');
        d.sampleRate = a.sampleRate;
      }
      if (a.channels !== undefined) {
        if (!VIDEO_CHANNELS.includes(a.channels)) return bad('channels is 1, 2, 3, 4, 5, 6 or 8', 'audio');
        d.channels = a.channels;
      }
      if (Object.keys(d).length) {
        if (live) needStop.push('audio');
        plan.push(['audio', () => Object.assign(video.audio, d)]);
      }
    }
    if (body.recording !== undefined) {
      if (!current.recording) return bad("This server's video has no recording settings.", 'recording');
      const r = body.recording || {};
      const d = {};
      const formats = REC_FORMAT_OPTIONS.map(([v]) => v);
      const qualities = REC_QUALITY_OPTIONS.map(([v]) => v);
      if (r.format !== undefined) {
        if (!formats.includes(r.format)) return bad(`format is one of ${formats.join(', ')}`, 'recording');
        d.format = r.format;
      }
      if (r.quality !== undefined) {
        if (!qualities.includes(r.quality)) return bad(`quality is one of ${qualities.join(', ')}`, 'recording');
        if (current.encoder.mode !== 'simple') return { error: "This profile uses Advanced output; its recording quality can't be changed here.", group: 'recording', status: 409 };
        d.quality = r.quality;
      }
      if (Object.keys(d).length) {
        if (current.sending.recording) needStop.push('recording'); // streaming doesn't matter: the next recording uses it
        plan.push(['recording', () => Object.assign(video.recording, d)]);
      }
    }
    if (body.vertical !== undefined) {
      const v = body.vertical || {};
      if (v.width !== undefined || v.height !== undefined) {
        const w = int(v.width, 64, 8192);
        const h = int(v.height, 64, 8192);
        if (w === null || h === null) return bad('width and height go together, 64 to 8192', 'verticalSize');
        if (current.sending.vertical) needStop.push('verticalSize');
        plan.push(['verticalSize', () => Object.assign(video.verticalSize, { width: w, height: h })]);
      }
      if (v.enabled !== undefined) {
        if (typeof v.enabled !== 'boolean') return bad('enabled is true or false', 'verticalEnabled');
        // What /healthz reports from now on, as the real canvas switch does. No output is started or stopped.
        plan.push(['verticalEnabled', () => (state.reported.verticalCanvas = v.enabled)]);
      }
    }
    if (needStop.length) {
      const groups = needStop.map((g) => ({ videoWhileRecording: 'video', encoderWhileRecording: 'encoder' })[g] || g);
      return { error: VIDEO_STOP_WORDS[needStop[0]], group: groups[0], groups, status: 409 };
    }
    return { plan };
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
  model = obs;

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
    // Record (Relay Max's dashboard): the real server's /api/record. OBS itself says no to a start
    // while recording, a stop while not, a pause with nothing to pause: 409 with its words.
    if (p === '/api/record') {
      if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' });
      const body = await readBody(req);
      const action = body && typeof body === 'object' ? body.action : null;
      if (!['start', 'stop', 'pause', 'resume'].includes(action)) return json(res, 400, { error: 'action is start, stop, pause or resume' });
      if (health().obs !== 'running') return json(res, 503, { error: "Video isn't running." });
      try {
        recordAction(action);
      } catch (err) {
        return json(res, 409, { error: String(err.message || 'refused').slice(0, 200) });
      }
      log(`recording: ${action} (${id.user.role})`);
      return json(res, 200, { ok: true, record: recordState() });
    }
    // The Recordings page (Relay Max): the real server's /api/recordings.
    if (p === '/api/recordings' || p.startsWith('/api/recordings/')) {
      if (!recDir) return json(res, 503, { error: 'No recordings folder is set.' });
      if (p === '/api/recordings') {
        if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'method_not_allowed' });
        return json(res, 200, recList());
      }
      let name;
      try {
        name = decodeURIComponent(p.slice('/api/recordings/'.length));
      } catch {
        return json(res, 400, { error: 'Not a recording.' });
      }
      const all = recEntries();
      const found = recName(name) ? all.find((e) => e.name === name) : null;
      if (!found) return json(res, 404, { error: 'No such recording.' });
      if (recBusy(all).has(name)) return json(res, 409, { error: 'This recording is still being recorded. Stop it first.', recording: true });
      const file = path.join(recDir, name);
      if (req.method === 'DELETE') {
        if (id.user.role !== 'admin') return json(res, 403, { error: 'Only an admin can delete recordings.' });
        try {
          fs.unlinkSync(file);
        } catch (err) {
          return json(res, 409, { error: `Not deleted (${err.code || 'error'}).` });
        }
        recMeta.durations.delete(name);
        log(`recording deleted (${name.length} characters, by ${id.user.role})`);
        return json(res, 200, { deleted: true });
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'method_not_allowed' });
      const size = found.st.size;
      const r = recRange(req.headers.range, size);
      if (r === 'bad') {
        res.writeHead(416, { 'content-range': `bytes */${size}`, 'content-length': '0' });
        return res.end();
      }
      const start = r ? r.start : 0;
      const end = r ? r.end : size - 1;
      res.writeHead(r ? 206 : 200, {
        'content-type': REC_TYPES[path.extname(name).toLowerCase()] || 'application/octet-stream',
        'content-length': String(size === 0 ? 0 : end - start + 1),
        'accept-ranges': 'bytes',
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
        ...(r ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}),
      });
      if (req.method === 'HEAD' || size === 0) return res.end();
      const stream = fs.createReadStream(file, { start, end });
      stream.on('error', () => res.destroy());
      res.on('close', () => stream.destroy());
      state.recordingReads = (state.recordingReads ?? 0) + 1;
      return stream.pipe(res);
    }
    // Settings › Video (Relay Max): the same rules as the real server's /api/video. Every value is
    // checked first (400), then what can't change while something is sent is refused (409) with the
    // reason in words. Nothing is ever stopped to apply a change. Held in memory only.
    if (p === '/api/video') {
      if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'PUT') return json(res, 405, { error: 'method_not_allowed' });
      if (health().obs !== 'running') return json(res, 503, { error: "Video isn't running." });
      if (req.method !== 'PUT') {
        if (state.videoFailReads > 0) {
          state.videoFailReads -= 1;
          return json(res, 500, { error: 'The settings could not be read.' });
        }
        return json(res, 200, videoSettings());
      }
      if (id.user.role !== 'admin') return json(res, 403, { error: 'Only an admin can change the video settings.' });
      const body = await readBody(req);
      if (body === null || typeof body !== 'object' || Array.isArray(body)) return json(res, 400, { error: 'The body is a JSON object.' });
      const checked = planVideo(body, videoSettings());
      if (checked.error) return json(res, checked.status, { error: checked.error, group: checked.group, ...(checked.groups ? { groups: checked.groups } : {}) });
      for (const [, apply] of checked.plan) apply();
      const groups = checked.plan.map(([group]) => group);
      if (groups.length) log(`video settings changed: ${groups.join(', ')}`);
      return json(res, 200, { applied: true, groups, restartNeeded: groups.includes('audio'), video: videoSettings() });
    }
    // NDI (Relay Max, Settings › Video › NDI): the same rules as the real server's /api/ndi. Every
    // value is checked first (400); the change applies to the in-memory state and the new answer
    // comes back. Held in memory only.
    if (p === '/api/ndi') {
      if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'PUT') return json(res, 405, { error: 'method_not_allowed' });
      if (health().obs !== 'running') return json(res, 503, { error: "Video isn't running." });
      if (req.method !== 'PUT') return json(res, 200, ndiAnswer());
      if (id.user.role !== 'admin') return json(res, 403, { error: 'Only an admin can change the NDI.' });
      const body = await readBody(req);
      if (body === null || typeof body !== 'object' || Array.isArray(body)) return json(res, 400, { error: 'The body is a JSON object.' });
      const keys = Object.keys(body);
      if (keys.length === 0) return json(res, 400, { error: 'Nothing to change.' });
      for (const k of keys) if (!['mode', 'program', 'vertical', 'paused', 'setup'].includes(k)) return json(res, 400, { error: 'Unknown NDI setting.' });
      if (body.mode !== undefined && body.mode !== 'off' && body.mode !== 'send') return json(res, 400, { error: 'mode is "off" or "send".' });
      for (const k of ['program', 'vertical', 'paused']) if (body[k] !== undefined && typeof body[k] !== 'boolean') return json(res, 400, { error: `${k} is true or false.` });
      if (body.setup !== undefined && body.setup !== true) return json(res, 400, { error: 'setup is true.' });
      if (body.mode !== undefined) ndi.configured = body.mode;
      if (body.program !== undefined) ndi.sendProgram = body.program;
      if (body.vertical !== undefined) ndi.sendVertical = body.vertical;
      if (body.paused !== undefined) ndi.paused = body.paused;
      const answer = ndiAnswer();
      if (body.setup === true) answer.message = 'NDI 6.4.0.2 set up from the NDI Runtime.';
      return json(res, 200, answer);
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
      case 'record': {
        // POST /__stub/record {noWrite?: boolean, noStop?: boolean, bytes?: boolean}: the recording's faults
        // (see `rec` above). `noWrite` holds for a recording started after it is set, and switched off it
        // lets a frozen one run on from where it stood; `noStop` for every stop while it is set.
        for (const k of ['noWrite', 'noStop', 'bytes']) if (typeof body[k] === 'boolean') rec[k] = body[k];
        if (body.noWrite === false && rec.frozenAt !== null) {
          // it writes again: the running time goes on from where it stood
          model.record.since = Date.now() - rec.frozenAt;
          rec.pausedMs = 0;
          rec.frozenAt = null;
        }
        return json(res, 200, { noWrite: rec.noWrite, noStop: rec.noStop, bytes: rec.bytes, record: recordState() });
      }
      case 'recording': {
        // POST /__stub/recording {name, size?, duration?, ageMs?, pattern?} makes a file in the recordings
        // folder (sparse: `size` bytes cost no disk; `pattern: true` writes bytes that say their own
        // offset, for range tests), `ageMs` old (default 60 s, so it is not "being written").
        // {freeBytes: n | null} sets what the list says is free (null: the disk's own answer again).
        if ('freeBytes' in body) recMeta.freeBytes = body.freeBytes === null ? undefined : Number(body.freeBytes);
        if (body.name === undefined) return json(res, 200, recList());
        if (!recDir) return json(res, 503, { error: 'No recordings folder is set.' });
        if (!recName(body.name)) return json(res, 400, { error: 'not_a_recording_name' });
        fs.mkdirSync(recDir, { recursive: true, mode: 0o700 });
        const file = path.join(recDir, body.name);
        const size = Number.isSafeInteger(body.size) && body.size >= 0 ? body.size : 1024;
        if (body.pattern) {
          const buf = Buffer.alloc(size);
          for (let i = 0; i + 4 <= size; i += 4) buf.writeUInt32BE(i, i);
          fs.writeFileSync(file, buf);
        } else {
          fs.closeSync(fs.openSync(file, 'w'));
          fs.truncateSync(file, size);
        }
        const at = new Date(Date.now() - (Number.isFinite(body.ageMs) ? body.ageMs : 60_000));
        fs.utimesSync(file, at, at);
        if (typeof body.duration === 'number') recMeta.durations.set(body.name, body.duration);
        return json(res, 200, recList());
      }
      case 'video': {
        // POST /__stub/video {encoderMode?: 'simple' | 'advanced', recordingSettings?: boolean, failReads?: number}:
        // how the encoder is set up (the read-only case); an engine from before it had recording settings;
        // and the next N GET /api/video answered 500 (a status read that fails).
        if (body.encoderMode === 'simple' || body.encoderMode === 'advanced') video.encoder.mode = body.encoderMode;
        if (typeof body.recordingSettings === 'boolean') video.recordingSettings = body.recordingSettings;
        if (Number.isInteger(body.failReads) && body.failReads >= 0) state.videoFailReads = body.failReads;
        return json(res, 200, videoSettings());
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
