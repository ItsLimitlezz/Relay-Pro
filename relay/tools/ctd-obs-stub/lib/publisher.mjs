// Optional: an FFmpeg test pattern (with a tone) published to an output URL, so end-to-end tests can
// use the stub as "OBS" sending landscape and vertical. Restarts FFmpeg when it exits, with backoff.
// As CTD OBS's outputs under Relay Pro (docs/relay-pro/MAX-INTEGRATION.md, Media): back into Relay
// over loopback SRT, MPEG-TS, H.264 and AAC, 2 s keyframes. Never RTMP, never off this machine.
// The URL is never logged (it can hold a passphrase or a stream id).

import { spawn } from 'node:child_process';

const SIZES = { landscape: '1280x720', vertical: '720x1280' };
const LOOPBACK_HOST = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/i;

/**
 * Why `url` can't be an output, or null when it can: srt:// (udp:// for a plain test receiver), to
 * a loopback host. The message never repeats the URL.
 */
export function outputUrlProblem(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return 'is not a URL';
  }
  if (u.protocol !== 'srt:' && u.protocol !== 'udp:') return `must be srt:// (CTD OBS sends its outputs back into Relay over SRT, never RTMP), not ${u.protocol}//`;
  if (!LOOPBACK_HOST.test(u.hostname)) return 'must go to a loopback address (127.0.0.1): CTD OBS never streams anywhere but into Relay on this machine';
  return null;
}

/** FFmpeg arguments for `name` ('landscape' | 'vertical') to `url`. */
export function ffmpegArgs(name, url, { fps = 30 } = {}) {
  const size = SIZES[name] || SIZES.landscape;
  return [
    '-hide_banner', '-nostdin', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1',
    '-re', '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=${fps}`,
    '-re', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-vf', `drawtext=text='CTD OBS stub ${name}':x=20:y=20:fontsize=36:fontcolor=white:box=1:boxcolor=black@0.5`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p', '-g', String(fps * 2), '-keyint_min', String(fps * 2), '-sc_threshold', '0', '-b:v', '2500k',
    '-c:a', 'aac', '-b:a', '128k', '-ar', '48000',
    '-f', 'mpegts', url,
  ];
}

export class Publisher {
  /** opts: { name, url, ffmpeg = 'ffmpeg', fps, log, onState(state) } */
  constructor(opts) {
    this.opts = opts;
    this.state = 'off';
    this.child = null;
    this.stopped = true;
    this.backoff = 1000;
    this.timer = null;
    this.restarts = 0;
    this.drawtext = true;
  }

  _set(state) {
    if (state === this.state) return;
    this.state = state;
    this.opts.onState?.(state);
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this._spawn();
  }

  _spawn() {
    const { name, url, ffmpeg = 'ffmpeg', fps, log } = this.opts;
    let args = ffmpegArgs(name, url, { fps });
    if (!this.drawtext) {
      const i = args.indexOf('-vf');
      args = [...args.slice(0, i), ...args.slice(i + 2)];
    }
    this._set('starting');
    let child;
    try {
      child = spawn(ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      log?.(`${name} output: could not start FFmpeg (${err.message})`);
      return this._exited();
    }
    this.child = child;
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (chunk.includes('progress=continue')) {
        this.backoff = 1000;
        this._set('live');
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (c) => {
      stderr = (stderr + c).slice(-2000);
    });
    child.on('error', (err) => log?.(`${name} output: FFmpeg error (${err.code || err.message})`));
    child.on('close', (code, signal) => {
      this.child = null;
      if (this.stopped) return this._set('off');
      // An FFmpeg built without libfreetype has no drawtext: retry without the label.
      if (this.drawtext && /drawtext|No such filter/i.test(stderr)) this.drawtext = false;
      log?.(`${name} output: FFmpeg exited (${signal || code}); restarting in ${this.backoff} ms${stderr ? `: ${redact(stderr.trim().split('\n').pop(), url)}` : ''}`);
      this._exited();
    });
  }

  _exited() {
    this._set('error');
    if (this.stopped) return;
    this.restarts++;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.stopped) this._spawn();
    }, this.backoff);
    this.timer.unref?.();
    this.backoff = Math.min(this.backoff * 2, 10_000);
  }

  /** Stop for good. Resolves once FFmpeg has exited (SIGTERM, then SIGKILL after 2 s). */
  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const child = this.child;
    if (!child) {
      this._set('off');
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const force = setTimeout(() => child.kill('SIGKILL'), 2000);
      child.once('close', () => {
        clearTimeout(force);
        resolve();
      });
      child.kill('SIGTERM');
    });
  }

  /** A crash: FFmpeg is killed at once (OBS that died sends nothing more). */
  kill() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.child?.kill('SIGKILL');
  }

  get pid() {
    return this.child?.pid ?? null;
  }
}

// Nothing that looks like an address reaches the log: FFmpeg repeats the output URL (with its
// stream id and passphrase) in its errors, not always character for character.
function redact(line, url) {
  return (url ? line.split(url).join('<output url>') : line).replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<url>');
}
