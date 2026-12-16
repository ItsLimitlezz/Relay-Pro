// The optional test-pattern outputs: FFmpeg publishes landscape and vertical over SRT to listeners
// (stand-ins for Relay's ingest). Skipped when FFmpeg (with SRT) isn't installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { spawnStub, getJson, sleep } from './helpers.mjs';
import { ffmpegArgs } from '../lib/publisher.mjs';

const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
const probe = spawnSync(ffmpeg, ['-hide_banner', '-protocols'], { encoding: 'utf8' });
const hasSrt = probe.status === 0 && /^\s*srt\s*$/m.test(probe.stdout);

const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

/** An SRT listener that decodes what it gets; resolves `got` with the first frame size it sees. */
function srtListener(port) {
  const child = spawn(ffmpeg, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-i', `srt://127.0.0.1:${port}?mode=listener`, '-frames:v', '30', '-f', 'null', '-'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const done = new Promise((r) => child.on('exit', (code) => r(code)));
  return { child, done };
}

test('ffmpegArgs picks the container and size from the output', () => {
  assert.ok(ffmpegArgs('vertical', 'srt://127.0.0.1:1').includes('testsrc2=size=720x1280:rate=30'));
  assert.equal(ffmpegArgs('landscape', 'srt://127.0.0.1:1').at(-2), 'mpegts');
  assert.equal(ffmpegArgs('landscape', 'rtmp://127.0.0.1/live/x').at(-2), 'flv');
});

test('publishes landscape and vertical over SRT and reports them live in /healthz', { skip: !hasSrt && 'ffmpeg with SRT not installed', timeout: 60_000 }, async () => {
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
    // Both receivers decoded 30 frames and exited cleanly.
    assert.equal(await l.done, 0);
    assert.equal(await v.done, 0);
    // The output URLs never reach the log.
    assert.ok(!s.lines.some((line) => line.includes('streamid=')), s.lines.join('\n'));
  } finally {
    l.child.kill('SIGKILL');
    v.child.kill('SIGKILL');
    s.kill();
    await s.exited;
  }
});

test('an output with nowhere to go reports error, and /healthz is not ok', { skip: !hasSrt && 'ffmpeg with SRT not installed', timeout: 30_000 }, async () => {
  const port = await freePort();
  const s = spawnStub([], { CTD_OBS_OUTPUT_LANDSCAPE: `srt://127.0.0.1:${port}?connect_timeout=500` });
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
  } finally {
    s.kill();
    await s.exited;
  }
});
