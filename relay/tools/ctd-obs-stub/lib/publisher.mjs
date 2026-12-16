// Optional: an FFmpeg test pattern (with a tone) published to an output URL, so end-to-end tests can
// use the stub as "OBS" sending landscape and vertical. Restarts FFmpeg when it exits, with backoff.
// The URL is never logged (it can hold a passphrase or a stream id).

import { spawn } from 'node:child_process';

const SIZES = { landscape: '1280x720', vertical: '720x1280' };

/** FFmpeg arguments for `name` ('landscape' | 'vertical') to `url`. */
export function ffmpegArgs(name, url, { fps = 30 } = {}) {
  const size = SIZES[name] || SIZES.landscape;
  const format = /^(srt|udp):/i.test(url) ? 'mpegts' : /^rtmps?:/i.test(url) ? 'flv' : /^rtsp:/i.test(url) ? 'rtsp' : 'mpegts';
  return [
    '-hide_banner', '-nostdin', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1',
    '-re', '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=${fps}`,
    '-re', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-vf', `drawtext=text='CTD OBS stub ${name}':x=20:y=20:fontsize=36:fontcolor=white:box=1:boxcolor=black@0.5`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p', '-g', String(fps * 2), '-b:v', '2500k',
    '-c:a', 'aac', '-b:a', '128k', '-ar', '48000',
    '-f', format, url,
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

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.child) {
      const child = this.child;
      child.kill('SIGTERM');
      setTimeout(() => child.exitCode === null && child.kill('SIGKILL'), 2000).unref();
    } else this._set('off');
  }
}

function redact(line, url) {
  return url ? line.split(url).join('<output url>') : line;
}
