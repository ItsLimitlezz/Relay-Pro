// The optional test-pattern outputs: FFmpeg publishes landscape and vertical over SRT to listeners
// (stand-ins for Relay's ingest). As CTD OBS's outputs under Relay Pro: loopback SRT only, never
// RTMP, and nothing is still sending once the stub has stopped or crashed. The tests that run
// FFmpeg are skipped when FFmpeg (with SRT) isn't installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import { spawnStub, getJson, sleep } from './helpers.mjs';
import { ffmpegArgs, outputUrlProblem } from '../lib/publisher.mjs';
import { parseConfig, ConfigError } from '../lib/stub.mjs';

const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
const probe = spawnSync(ffmpeg, ['-hide_banner', '-protocols'], { encoding: 'utf8' });
const hasSrt = probe.status === 0 && /^\s*srt\s*$/m.test(probe.stdout);

const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

/** An SRT listener that decodes what it gets; `done` resolves with its exit code after 30 frames. */
function srtListener(port) {
  const child = spawn(ffmpeg, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-i', `srt://127.0.0.1:${port}?mode=listener`, '-frames:v', '30', '-f', 'null', '-'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const done = new Promise((r) => child.on('exit', (code) => r(code)));
  return { child, done };
}

/** Is this process still running? (A zombie nobody has reaped yet is not.) */
function alive(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2)[0] !== 'Z';
  } catch (err) {
    if (err.code !== 'ENOENT' || fs.existsSync('/proc/self/stat')) return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
const gone = async (pids) => {
  for (let i = 0; i < 50 && pids.some(alive); i++) await sleep(100);
  return !pids.some(alive);
};

test('ffmpegArgs: the size from the output, MPEG-TS, H.264 and AAC with a keyframe every 2 s', () => {
  const args = ffmpegArgs('vertical', 'srt://127.0.0.1:1');
  assert.ok(args.includes('testsrc2=size=720x1280:rate=30'));
  assert.ok(ffmpegArgs('landscape', 'srt://127.0.0.1:1').includes('testsrc2=size=1280x720:rate=30'));
  assert.equal(args.at(-2), 'mpegts');
  assert.equal(args[args.indexOf('-c:v') + 1], 'libx264');
  assert.equal(args[args.indexOf('-c:a') + 1], 'aac');
  assert.equal(args[args.indexOf('-g') + 1], '60');
  assert.equal(args[args.indexOf('-keyint_min') + 1], '60');
});

test('an output is SRT (or UDP for a plain receiver) to loopback: never RTMP, never another machine', () => {
  for (const ok of ['srt://127.0.0.1:8890?streamid=publish:live/landscape', 'srt://localhost:8890', 'srt://[::1]:8890', 'srt://127.0.0.2:1', 'udp://127.0.0.1:5000']) assert.equal(outputUrlProblem(ok), null, ok);
  for (const bad of ['rtmp://127.0.0.1/live/key', 'rtmps://127.0.0.1/live/key', 'rtmp://127.0.0.1:1935/live/key', 'rtsp://127.0.0.1:8554/x', 'http://127.0.0.1/x', 'srt://192.0.2.10:8890', 'srt://overlay.example.com:8890', 'srt://0.0.0.0:8890', 'srt://[::]:8890', 'not a url', '/tmp/out.ts']) {
    assert.ok(outputUrlProblem(bad), bad);
    assert.throws(() => parseConfig({ CTD_OBS_OUTPUT_LANDSCAPE: bad }), ConfigError, bad);
    assert.throws(() => parseConfig({}, ['--vertical-url', bad]), ConfigError, bad);
  }
  // The message never repeats the address (it can carry a stream key or a passphrase).
  assert.ok(!outputUrlProblem('rtmp://127.0.0.1/live/secret-key').includes('secret-key'));
  assert.throws(() => parseConfig({ CTD_OBS_OUTPUT_VERTICAL: 'srt://192.0.2.10:8890?passphrase=secret-phrase' }), (e) => e instanceof ConfigError && !e.message.includes('secret-phrase') && /CTD_OBS_OUTPUT_VERTICAL/.test(e.message));
});

test('a refused output address is a configuration error (exit 78) and never reaches the log', async () => {
  const s = spawnStub([], { CTD_OBS_OUTPUT_LANDSCAPE: 'rtmp://127.0.0.1:1935/live/secret-key' });
  const e = await s.exited;
  assert.equal(e.code, 78);
  assert.match(e.stderr, /CTD_OBS_OUTPUT_LANDSCAPE/);
  assert.ok(!e.stderr.includes('secret-key') && !s.lines.join('\n').includes('secret-key'));
});

test('publishes landscape and vertical over SRT, reports them live in /healthz, and FFmpeg is gone when the stub has stopped', { skip: !hasSrt && 'ffmpeg with SRT not installed', timeout: 60_000 }, async () => {
  const [lp, vp] = [await freePort(), await freePort()];
  const l = srtListener(lp);
  const v = srtListener(vp);
  await sleep(300);
  const s = spawnStub([], { CTD_OBS_OUTPUT_LANDSCAPE: `srt://127.0.0.1:${lp}?streamid=publish:landscape`, CTD_OBS_OUTPUT_VERTICAL: `srt://127.0.0.1:${vp}?streamid=publish:vertical` });
  try {
    const { webPort } = await s.ready;
    let h;
    for (let i = 0; i < 100; i++) {
      h = (await getJson(webPort, '/healthz')).body;
      if (h.outputs.landscape === 'live' && h.outputs.vertical === 'live') break;
      await sleep(100);
    }
    assert.deepEqual(h.outputs, { landscape: 'live', vertical: 'live' });
    assert.equal(h.ok, true);
    const pids = (await getJson(webPort, '/__stub/state')).body.publishers.map((p) => p.pid);
    assert.equal(pids.length, 2);
    assert.ok(pids.every(alive));
    // Both receivers decoded 30 frames and exited cleanly.
    assert.equal(await l.done, 0);
    assert.equal(await v.done, 0);
    // SIGTERM (twice, as an impatient supervisor might): a clean exit, and by then nothing is still sending.
    s.kill('SIGTERM');
    s.kill('SIGTERM');
    assert.equal((await s.exited).code, 0);
    assert.equal(pids.some(alive), false);
    // The output URLs never reach the log.
    assert.ok(!s.lines.some((line) => line.includes('streamid=') || line.includes('srt://')), s.lines.join('\n'));
  } finally {
    l.child.kill('SIGKILL');
    v.child.kill('SIGKILL');
    s.kill('SIGKILL');
    await s.exited;
  }
});

test('--no-gpu: software rendering, the vertical canvas off, and nothing is sent to the vertical output', { skip: !hasSrt && 'ffmpeg with SRT not installed', timeout: 60_000 }, async () => {
  const [lp, vp] = [await freePort(), await freePort()];
  const l = srtListener(lp);
  await sleep(300);
  const s = spawnStub(['--no-gpu'], { CTD_OBS_OUTPUT_LANDSCAPE: `srt://127.0.0.1:${lp}?streamid=publish:landscape`, CTD_OBS_OUTPUT_VERTICAL: `srt://127.0.0.1:${vp}?streamid=publish:vertical` });
  try {
    const { webPort } = await s.ready;
    let h;
    for (let i = 0; i < 100; i++) {
      h = (await getJson(webPort, '/healthz')).body;
      if (h.outputs.landscape === 'live') break;
      await sleep(100);
    }
    assert.deepEqual(h.outputs, { landscape: 'live', vertical: 'off' });
    assert.equal(h.ok, true); // an off canvas is not a problem
    assert.equal(h.renderer, 'software');
    assert.equal(h.verticalCanvas, false);
    assert.equal(typeof h.rendererName, 'string');
    assert.deepEqual((await getJson(webPort, '/__stub/state')).body.publishers.map((p) => p.name), ['landscape']);
    assert.equal(await l.done, 0);
    assert.equal(parseConfig({ CTD_OBS_STUB_NO_GPU: '1' }).noGpu, true);
    assert.equal(parseConfig({}).noGpu, false);
  } finally {
    l.child.kill('SIGKILL');
    s.kill('SIGKILL');
    await s.exited;
  }
});

test('an output with nowhere to go reports error, /healthz is not ok, and its address stays out of the log', { skip: !hasSrt && 'ffmpeg with SRT not installed', timeout: 30_000 }, async () => {
  const port = await freePort();
  const s = spawnStub([], { CTD_OBS_OUTPUT_LANDSCAPE: `srt://127.0.0.1:${port}?connect_timeout=500&streamid=publish:live/secret-key&passphrase=secret-phrase-0123456789` });
  try {
    const { webPort } = await s.ready;
    let h;
    for (let i = 0; i < 100; i++) {
      h = (await getJson(webPort, '/healthz')).body;
      if (h.outputs.landscape === 'error') break;
      await sleep(100);
    }
    assert.equal(h.outputs.landscape, 'error');
    assert.equal(h.outputs.vertical, 'off');
    assert.equal(h.ok, false);
    assert.ok(s.lines.some((line) => /landscape output: FFmpeg exited/.test(line)), s.lines.join('\n'));
    assert.ok(!s.lines.some((line) => /secret-key|secret-phrase|srt:\/\//.test(line)), s.lines.join('\n'));
  } finally {
    s.kill();
    await s.exited;
  }
});

test('a crash takes FFmpeg with it: a dead OBS sends nothing more', { skip: !hasSrt && 'ffmpeg with SRT not installed', timeout: 30_000 }, async () => {
  const port = await freePort();
  const l = srtListener(port);
  await sleep(300);
  const s = spawnStub([], { CTD_OBS_OUTPUT_LANDSCAPE: `srt://127.0.0.1:${port}` });
  try {
    const { webPort } = await s.ready;
    let pids = [];
    for (let i = 0; i < 100 && !pids.length; i++) {
      pids = (await getJson(webPort, '/__stub/state')).body.publishers.map((p) => p.pid).filter(Boolean);
      await sleep(50);
    }
    assert.equal(pids.length, 1);
    await getJson(webPort, '/__stub/crash', { method: 'POST', body: '{"code":9}' });
    assert.equal((await s.exited).code, 9);
    assert.equal(await gone(pids), true);
  } finally {
    l.child.kill('SIGKILL');
    s.kill('SIGKILL');
    await s.exited;
  }
});
