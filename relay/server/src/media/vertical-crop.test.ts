// Vertical made by Relay from landscape (media/vertical-crop.ts): when it runs, when it stops, who
// may publish with its key, and that CTD OBS's own vertical output always wins without a fight.

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Feed, FeedState } from '../../../shared/types.js';
import { captureLogger, fakeSpawn, flush } from './test-helpers.js';
import {
  VERTICAL_CROP_BACKOFF,
  VERTICAL_CROP_FAILED_AFTER,
  VerticalCrop,
  verticalCropJob,
  verticalCropRate,
  WAITING_FOR_LANDSCAPE,
  WAITING_FOR_OBS,
  WAITING_FOR_ROUTE,
  watchForCanvasOff,
  type VerticalCropObs,
} from './vertical-crop.js';

const READ_URL = 'rtmp://127.0.0.1:1935/live/landscape?user=internal&pass=READPASS';

interface World {
  obs: VerticalCropObs | null;
  linked: boolean;
  obsSends: boolean;
  routed: boolean;
  slug: string | null | undefined;
  online: Record<Feed, boolean>;
  landscape: Partial<FeedState>;
  mediaUp: boolean;
  now: number;
}

function world(over: Partial<World> = {}): World {
  return {
    obs: { enabled: true, state: 'running', profileId: 'default', health: { renderer: 'software', verticalCanvas: false } },
    linked: true,
    obsSends: false,
    routed: false,
    slug: null,
    online: { landscape: true, vertical: false },
    landscape: { video: { codec: 'h264', width: 1280, height: 720, fps: 30 }, audio: { codec: 'aac' } },
    mediaUp: true,
    now: 1_000_000,
    ...over,
  };
}

function make(w: World) {
  const sp = fakeSpawn();
  const logger = captureLogger();
  const crop = new VerticalCrop({
    config: { rtmpPort: 1935, ffmpegBin: '/usr/bin/ffmpeg' },
    log: logger.log,
    obs: () => w.obs,
    linked: () => w.linked,
    obsSends: () => w.obsSends,
    routed: () => w.routed,
    slugOf: () => w.slug,
    feed: (_profileId, feed) => ({ online: w.online[feed], video: null, audio: null, ...(feed === 'landscape' ? w.landscape : {}) }) as FeedState,
    readUrl: () => {
      if (!w.mediaUp) throw new Error('Media server not started');
      return READ_URL;
    },
    spawn: sp.spawn,
    now: () => w.now,
    noTimer: true,
  });
  return { crop, sp, logger };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('the encode', () => {
  it('cuts the centre 9:16 column, scales to 720x1280, at a fixed frame rate, and copies AAC sound', () => {
    const w = world();
    const { crop, sp } = make(w);
    crop.check();
    expect(sp.calls).toHaveLength(1);
    const { command, args } = sp.calls[0]!;
    expect(command).toBe('/usr/bin/ffmpeg');
    const vf = args[args.indexOf('-vf') + 1]!;
    // The rate is set, never left to what FFmpeg guesses from the first second of the landscape input.
    expect(vf).toBe("fps=30,crop='min(iw,trunc(ih*720/1280/2)*2)':'min(ih,trunc(iw*1280/720/2)*2)',scale=720:1280:flags=bicubic,setsar=1,format=yuv420p");
    expect(vf).not.toContain('pad=');
    expect(args).toEqual(expect.arrayContaining(['-c:v', 'libx264', '-preset', 'veryfast', '-b:v', '4000k', '-g', '60', '-bf', '0', '-c:a', 'copy', '-f', 'flv']));
    expect(args[args.indexOf('-i') + 1]).toBe(READ_URL);
    // The input is dark until this is online: probe the landscape for 1 s at most, and no lookahead in the encoder.
    expect(args.slice(args.indexOf('-analyzeduration'), args.indexOf('-analyzeduration') + 4)).toEqual(['-analyzeduration', '1000000', '-probesize', '1000000']);
    expect(args.indexOf('-analyzeduration')).toBeLessThan(args.indexOf('-i'));
    expect(args[args.indexOf('-tune') + 1]).toBe('zerolatency');
    // …and whole pictures side by side, not each in slices that wait for each other: it has to keep up beside CTD OBS.
    expect(args[args.indexOf('-x264-params') + 1]).toMatch(/:threads=4:sliced-threads=0$/);
    expect(args.at(-1)).toMatch(/^rtmp:\/\/127\.0\.0\.1:1935\/live\/vertical\?key=[\w-]{20,}$/);
  });

  it('publishes to the profile’s own vertical path', () => {
    const w = world({ slug: 'second', obs: { enabled: true, state: 'running', profileId: 'p2', health: { renderer: 'software', verticalCanvas: false } } });
    const { crop, sp } = make(w);
    crop.check();
    expect(sp.calls[0]!.args.at(-1)).toMatch(/^rtmp:\/\/127\.0\.0\.1:1935\/live\/second\/vertical\?key=/);
  });

  it('counts keyframes in the picture’s rate, 30 until one is known, and encodes sound that is not AAC', () => {
    expect(verticalCropJob({ video: { codec: 'h264', fps: 59.94 }, audio: { codec: 'aac' } })).toMatchObject({ fps: 60, gopFps: 60, audio: 'copy', fit: 'crop', width: 720, height: 1280 });
    expect(verticalCropJob({ video: { codec: 'h264' }, audio: { codec: 'opus' } })).toMatchObject({ fps: 30, gopFps: 30, audio: { bitrateKbps: 160 } });
    expect(verticalCropJob(null)).toMatchObject({ fps: 30, gopFps: 30, audio: { bitrateKbps: 160 } });
  });

  it('the rate CTD OBS is set to decides, exactly, whatever was measured on the landscape input', () => {
    expect(verticalCropRate(30, 62.5)).toBe(30); // a first second that read as 62.5 no longer matters
    expect(verticalCropRate(24, 30.3)).toBe(24);
    expect(verticalCropRate(29.97, null)).toBe(30000 / 1001);
    expect(verticalCropRate(59.94, null)).toBe(60000 / 1001);
    expect(verticalCropRate(23.976, null)).toBe(24000 / 1001);
    expect(verticalCropRate(60, undefined)).toBe(60);
    expect(verticalCropRate(27.5, null)).toBe(27.5); // an unusual one is taken as it is
    expect(verticalCropJob({ video: { codec: 'h264', fps: 62.5 }, audio: { codec: 'aac' } }, 30)).toMatchObject({ fps: 30, gopFps: 30 });
  });

  it('without a rate from CTD OBS: the measured one when it is close to a usual rate, else 30', () => {
    // Measured from millisecond timestamps: 30 reads as 30.3 or 29.4, 60 as 58.8 or 62.5, 24 as 23.8 or 24.4.
    expect(verticalCropRate(undefined, 30.3)).toBe(30);
    expect(verticalCropRate(null, 29.41)).toBe(30);
    expect(verticalCropRate(null, 62.5)).toBe(60);
    expect(verticalCropRate(null, 58.82)).toBe(60);
    expect(verticalCropRate(null, 23.81)).toBe(24);
    expect(verticalCropRate(null, 25)).toBe(25);
    expect(verticalCropRate(null, 24.39)).toBe(24);
    expect(verticalCropRate(null, 50)).toBe(50);
    expect(verticalCropRate(null, 41)).toBe(30); // close to none
    expect(verticalCropRate(null, null)).toBe(30);
    expect(verticalCropRate(Number.NaN, Number.NaN)).toBe(30);
    expect(verticalCropRate(0, 0)).toBe(30);
    expect(verticalCropRate(1000, null)).toBe(30); // not a frame rate
  });

  it('a look at the landscape input that answers 1,000 fps, or no rate at all, never reaches the encode: it runs at 30', () => {
    // What FFmpeg makes of an input whose first keyframe came after its look: 1k fps. Relay's own
    // measurement of the feed can say the same, or nothing yet.
    for (const fps of [1000, 0, Number.NaN, undefined]) {
      const w = world({ landscape: { video: { codec: 'h264', width: 1280, height: 720, ...(fps === undefined ? {} : { fps }) }, audio: { codec: 'aac' } } });
      const { crop, sp } = make(w);
      crop.check();
      const { args } = sp.calls[0]!;
      expect(args[args.indexOf('-vf') + 1]).toMatch(/^fps=30,crop=/); // the rate is always given to FFmpeg, never left to its guess
      expect(args[args.indexOf('-g') + 1]).toBe('60');
    }
    expect(verticalCropRate(undefined, 1000)).toBe(30);
    expect(verticalCropJob(null).fps).not.toBeNull();
  });

  it('the encode is started at the rate CTD OBS reports', () => {
    const w = world({ obs: { enabled: true, state: 'running', profileId: 'default', health: { renderer: 'software', verticalCanvas: false, fpsTarget: 24 } } });
    const { crop, sp } = make(w);
    crop.check();
    const { args } = sp.calls[0]!;
    expect(args[args.indexOf('-vf') + 1]).toMatch(/^fps=24,crop=/);
    expect(args[args.indexOf('-g') + 1]).toBe('48'); // a keyframe every 2 s at that rate
  });
});

describe('when it runs', () => {
  it('runs with software rendering, the vertical canvas off, the input linked and landscape online', () => {
    const w = world();
    const { crop, sp } = make(w);
    crop.check();
    expect(sp.calls).toHaveLength(1);
    expect(crop.status()).toEqual({ state: 'starting', message: null });
    w.online.vertical = true;
    expect(crop.status()).toEqual({ state: 'running', message: null });
    expect(crop.makes('default', 'vertical')).toBe(true);
    expect(crop.makes('default', 'landscape')).toBe(false);
    expect(crop.makes('other', 'vertical')).toBe(false);
  });

  it.each([
    ['a graphics card', { renderer: 'gpu', verticalCanvas: false }],
    ['the vertical canvas on', { renderer: 'software', verticalCanvas: true }],
    ['a build that does not report the canvas (it is on)', { renderer: 'software' }],
    ['a build that does not report how it renders', { verticalCanvas: false }],
  ] as const)('does nothing with %s', (_what, health) => {
    const w = world({ obs: { enabled: true, state: 'running', profileId: 'default', health } });
    const { crop, sp } = make(w);
    crop.check();
    expect(sp.calls).toHaveLength(0);
    expect(crop.status()).toBeNull();
  });

  it.each([
    ['CTD OBS switched off', { enabled: false, state: 'disabled' }],
    ['CTD OBS stopped', { enabled: true, state: 'stopped' }],
  ] as const)('does nothing with %s', (_what, over) => {
    const w = world();
    w.obs = { ...w.obs!, ...over };
    const { crop, sp } = make(w);
    crop.check();
    expect(sp.calls).toHaveLength(0);
    expect(crop.status()).toBeNull();
  });

  it('does nothing while the vertical input is unlinked, and starts when it is linked', () => {
    const w = world({ linked: false });
    const { crop, sp } = make(w);
    crop.check();
    expect(sp.calls).toHaveLength(0);
    expect(crop.status()).toBeNull();
    w.linked = true;
    crop.check();
    expect(sp.calls).toHaveLength(1);
  });

  it('waits for the landscape input, and says so', () => {
    const w = world();
    w.online.landscape = false;
    const { crop, sp } = make(w);
    crop.check();
    expect(sp.calls).toHaveLength(0);
    expect(crop.status()).toEqual({ state: 'waiting', message: WAITING_FOR_LANDSCAPE });
    w.online.landscape = true;
    crop.check();
    expect(sp.calls).toHaveLength(1);
  });

  it('leaves the input to a guest feed routed into it', () => {
    const w = world({ routed: true });
    const { crop, sp } = make(w);
    crop.check();
    expect(sp.calls).toHaveLength(0);
    expect(crop.status()).toEqual({ state: 'waiting', message: WAITING_FOR_ROUTE });
  });

  it('waits until the media server is up', () => {
    const w = world({ mediaUp: false });
    const { crop, sp } = make(w);
    crop.check();
    expect(sp.calls).toHaveLength(0);
    w.mediaUp = true;
    crop.check();
    expect(sp.calls).toHaveLength(1);
  });

  it('keeps running through a missed health report, and through one that does not say how it renders', () => {
    const w = world();
    const { crop, sp } = make(w);
    crop.check();
    w.obs = { ...w.obs!, health: null };
    crop.check();
    w.obs = { ...w.obs!, health: {} };
    crop.check();
    expect(sp.calls).toHaveLength(1);
    expect(sp.calls[0]!.child.signals).toEqual([]);
    expect(crop.status()).not.toBeNull();
  });

  it('forgets what CTD OBS said once it is stopped: a new one must say it again', () => {
    const w = world();
    const { crop, sp } = make(w);
    crop.check();
    w.obs = { ...w.obs!, state: 'stopped', health: null };
    crop.check();
    expect(sp.calls[0]!.child.signals).toEqual(['SIGTERM']);
    w.obs = { ...w.obs!, state: 'running', health: null };
    crop.check();
    expect(crop.status()).toBeNull();
  });
});

describe('when it stops', () => {
  it('stops when the landscape input goes offline, and starts again with a new key when it is back', async () => {
    const w = world();
    const { crop, sp } = make(w);
    crop.check();
    const first = crop.routeKey('default', 'vertical');
    expect(first).toMatch(/^[\w-]{20,}$/);
    w.online.landscape = false;
    crop.check();
    expect(sp.calls[0]!.child.signals).toEqual(['SIGTERM']);
    expect(crop.routeKey('default', 'vertical')).toBeNull(); // the key stops working at once
    await flush(20);
    w.online.landscape = true;
    crop.check();
    expect(sp.calls).toHaveLength(2);
    expect(crop.routeKey('default', 'vertical')).not.toBe(first);
  });

  it('stops when the vertical canvas is turned on', () => {
    const w = world();
    const { crop, sp } = make(w);
    crop.check();
    w.obs = { ...w.obs!, health: { renderer: 'software', verticalCanvas: true } };
    crop.check();
    expect(sp.calls[0]!.child.signals).toEqual(['SIGTERM']);
    expect(crop.status()).toBeNull();
  });

  it('stops when the input is unlinked', () => {
    const w = world();
    const { crop, sp } = make(w);
    crop.check();
    w.linked = false;
    crop.check();
    expect(sp.calls[0]!.child.signals).toEqual(['SIGTERM']);
  });

  it('does not start a second encode while the first is still exiting', async () => {
    const w = world();
    const { crop, sp } = make(w);
    crop.check();
    const child = sp.calls[0]!.child;
    child.ignore.add('SIGTERM');
    w.online.landscape = false;
    crop.check();
    w.online.landscape = true;
    crop.check();
    crop.check();
    expect(sp.calls).toHaveLength(1);
    child.exit(null, 'SIGKILL');
    await flush(20);
    expect(sp.calls).toHaveLength(2); // started by itself once the old one was gone
  });

  it('shutdown stops it for good', async () => {
    const w = world();
    const { crop, sp } = make(w);
    crop.check();
    await crop.stop();
    expect(sp.calls[0]!.child.signals).toEqual(['SIGTERM']);
    crop.check();
    crop.start();
    expect(sp.calls).toHaveLength(1);
  });
});

describe('CTD OBS’s own vertical output always wins', () => {
  it('the auth call that lets OBS in stops Relay’s picture, and it stays away while OBS sends', async () => {
    const w = world();
    const { crop, sp } = make(w);
    crop.check();
    // What the media server does in one auth call: tell the route holders, then mark OBS as publishing.
    crop.obsPublished('default', 'vertical');
    w.obsSends = true;
    expect(sp.calls[0]!.child.signals).toEqual(['SIGTERM']);
    expect(crop.routeKey('default', 'vertical')).toBeNull();
    await flush(20);
    crop.check();
    crop.check();
    expect(sp.calls).toHaveLength(1); // health still says "canvas off": it does not take the input back
    expect(crop.status()).toEqual({ state: 'waiting', message: WAITING_FOR_OBS });
  });

  it('comes back only once the canvas is off again and OBS has left the input', async () => {
    const w = world();
    const { crop, sp } = make(w);
    crop.check();
    crop.obsPublished('default', 'vertical');
    w.obsSends = true;
    w.obs = { ...w.obs!, health: { renderer: 'software', verticalCanvas: true } };
    await flush(20);
    crop.check();
    expect(crop.status()).toBeNull();
    // Turning it off: the plugin stops its output first, then /healthz says false.
    w.obsSends = false;
    crop.check();
    expect(sp.calls).toHaveLength(1);
    w.obs = { ...w.obs!, health: { renderer: 'software', verticalCanvas: false } };
    crop.check();
    expect(sp.calls).toHaveLength(2);
  });

  it('"canvas off" after "canvas on": Relay does not wait for CTD OBS’s old output to finish closing', async () => {
    // Both canvases on: CTD OBS publishes the vertical input itself.
    const w = world({ obsSends: true, obs: { enabled: true, state: 'running', profileId: 'default', health: { renderer: 'software', verticalCanvas: true } } });
    const { crop, sp } = make(w);
    crop.obsPublished('default', 'vertical');
    crop.check();
    expect(sp.calls).toHaveLength(0);
    // Switched off: /healthz says so at once, while the old output is still on the input for a couple of seconds.
    w.obs = { ...w.obs!, health: { renderer: 'software', verticalCanvas: false } };
    crop.check();
    expect(sp.calls).toHaveLength(1); // started on the report, not on the old connection leaving
    expect(crop.status()).toEqual({ state: 'starting', message: null });
    expect(crop.routeKey('default', 'vertical')).toMatch(/^[\w-]{20,}$/);
  });

  it('says "starting", not "running", while the picture on the input is still CTD OBS’s old output', async () => {
    const w = world({ obsSends: true, obs: { enabled: true, state: 'running', profileId: 'default', health: { renderer: 'software', verticalCanvas: true } } });
    w.online.vertical = true; // CTD OBS's own vertical
    const { crop, sp } = make(w);
    crop.obsPublished('default', 'vertical');
    crop.check();
    w.obs = { ...w.obs!, health: { renderer: 'software', verticalCanvas: false } };
    crop.check();
    expect(sp.calls).toHaveLength(1);
    // The input is online, but with the old output: nothing of Relay's is on it yet.
    expect(crop.status()).toEqual({ state: 'starting', message: null });
    // Relay's encode was let in (the old connection is dropped), or the old output left and Relay's came.
    w.obsSends = false;
    expect(crop.status()).toEqual({ state: 'running', message: null });
    w.online.vertical = false;
    expect(crop.status()).toEqual({ state: 'starting', message: null });
  });

  it('"canvas off" from a CTD OBS that has just started and sent the vertical input before it said anything about its canvas: Relay takes over on the report all the same', () => {
    // Its first /healthz answers come before it knows how it draws; its outputs are already up.
    const w = world({ obsSends: true, obs: { enabled: true, state: 'running', profileId: 'default', health: {} } });
    const { crop, sp } = make(w);
    crop.check();
    crop.obsPublished('default', 'vertical');
    crop.check();
    expect(sp.calls).toHaveLength(0);
    expect(crop.status()).toBeNull();
    // Switched off in those first seconds: the first report that says how it draws says "off" as well.
    w.obs = { ...w.obs!, health: { renderer: 'software', verticalCanvas: false } };
    crop.check();
    expect(sp.calls).toHaveLength(1); // that output was let in before "off" was said: Relay does not wait for it to close
    expect(crop.status()).toEqual({ state: 'starting', message: null });
  });

  it('and if CTD OBS publishes there again all the same, it wins as ever: no taking turns', async () => {
    const w = world({ obsSends: true, obs: { enabled: true, state: 'running', profileId: 'default', health: { renderer: 'software', verticalCanvas: true } } });
    const { crop, sp } = make(w);
    crop.obsPublished('default', 'vertical');
    crop.check();
    w.obs = { ...w.obs!, health: { renderer: 'software', verticalCanvas: false } };
    crop.check();
    expect(sp.calls).toHaveLength(1);
    // CTD OBS is let in again although it reports the canvas off.
    crop.obsPublished('default', 'vertical');
    expect(sp.calls[0]!.child.signals).toEqual(['SIGTERM']);
    await flush(20);
    for (let i = 0; i < 5; i++) crop.check();
    expect(sp.calls).toHaveLength(1); // Relay does not take the input back while CTD OBS is on it
    expect(crop.status()).toEqual({ state: 'waiting', message: WAITING_FOR_OBS });
    // Only once it has left.
    w.obsSends = false;
    crop.check();
    expect(sp.calls).toHaveLength(2);
  });

  it('CTD OBS let in while its last report still says "canvas off" (the report is a moment old): Relay does not publish over it', () => {
    const w = world();
    w.online.landscape = false; // nothing of Relay's is running
    const { crop, sp } = make(w);
    crop.check();
    crop.obsPublished('default', 'vertical');
    w.obsSends = true;
    w.online.landscape = true;
    crop.check();
    crop.check();
    expect(sp.calls).toHaveLength(0);
    expect(crop.status()).toEqual({ state: 'waiting', message: WAITING_FOR_OBS });
    // Its next report says "canvas on": the input is its own by its own word.
    w.obs = { ...w.obs!, health: { renderer: 'software', verticalCanvas: true } };
    crop.check();
    expect(crop.status()).toBeNull();
    expect(sp.calls).toHaveLength(0);
  });

  it('OBS let in on another input, or another profile, changes nothing', () => {
    const w = world();
    const { crop, sp } = make(w);
    crop.check();
    crop.obsPublished('default', 'landscape');
    crop.obsPublished('other', 'vertical');
    expect(sp.calls[0]!.child.signals).toEqual([]);
  });
});

describe('when CTD OBS\'s health is read closely (a "canvas off" report must be heard at once)', () => {
  it('while it sends the vertical input and draws in software', () => {
    expect(watchForCanvasOff({ renderer: 'software', verticalCanvas: true }, true)).toBe(true);
  });

  it('while it sends the vertical input and has not said how it draws yet: just started, or a read was missed', () => {
    expect(watchForCanvasOff({}, true)).toBe(true); // /healthz answered before the renderer was known
    expect(watchForCanvasOff(null, true)).toBe(true);
    expect(watchForCanvasOff(undefined, true)).toBe(true);
  });

  it('never with a graphics card, and never while it does not send the vertical input', () => {
    expect(watchForCanvasOff({ renderer: 'gpu', verticalCanvas: true }, true)).toBe(false);
    expect(watchForCanvasOff({ renderer: 'software', verticalCanvas: false }, false)).toBe(false);
    expect(watchForCanvasOff({}, false)).toBe(false);
    expect(watchForCanvasOff(null, false)).toBe(false);
  });
});

describe('an encode that stops by itself', () => {
  it('is started again after 1 s, then 2 s, then 4 s, and says "failed" after three in a row without the key or the URLs', async () => {
    vi.useFakeTimers();
    const w = world();
    const { crop, sp, logger } = make(w);
    crop.check();
    const key = crop.routeKey('default', 'vertical')!;
    for (let n = 1; n <= VERTICAL_CROP_FAILED_AFTER; n++) {
      const call = sp.calls.at(-1)!;
      call.child.stderr.write(`[rtmp] Failed to open ${String(call.args.at(-1))}: Connection refused\n`);
      await vi.advanceTimersByTimeAsync(0);
      call.child.exit(1);
      await vi.advanceTimersByTimeAsync(0);
      expect(sp.calls).toHaveLength(n);
      const delay = VERTICAL_CROP_BACKOFF.initialMs * 2 ** (n - 1);
      w.now += delay - 1;
      crop.check(); // a check before the pause is over starts nothing
      expect(sp.calls).toHaveLength(n);
      w.now += 1;
      await vi.advanceTimersByTimeAsync(delay);
      expect(sp.calls).toHaveLength(n + 1);
    }
    const status = crop.status()!;
    expect(status.state).toBe('failed');
    expect(status.message).toContain('keeps stopping');
    expect(status.message).toContain('Connection refused');
    for (const text of [status.message!, logger.text()]) {
      expect(text).not.toContain(key);
      expect(text).not.toContain('READPASS');
    }
  });

  it('a run of 30 s clears the count', async () => {
    vi.useFakeTimers();
    const w = world();
    const { crop, sp } = make(w);
    crop.check();
    for (let n = 0; n < VERTICAL_CROP_FAILED_AFTER; n++) {
      sp.calls.at(-1)!.child.exit(1);
      w.now += VERTICAL_CROP_BACKOFF.maxMs;
      await vi.advanceTimersByTimeAsync(VERTICAL_CROP_BACKOFF.maxMs);
    }
    expect(crop.status()!.state).toBe('failed');
    w.online.vertical = true;
    w.now += VERTICAL_CROP_BACKOFF.resetAfterMs;
    crop.check();
    expect(crop.status()).toEqual({ state: 'running', message: null });
  });

  it('a spawn failure is counted the same way and never throws', async () => {
    vi.useFakeTimers();
    const w = world();
    const { crop, sp } = make(w);
    crop.check();
    sp.calls[0]!.child.failToSpawn();
    await vi.advanceTimersByTimeAsync(0);
    expect(crop.routeKey('default', 'vertical')).toBeNull();
    w.now += VERTICAL_CROP_BACKOFF.initialMs;
    await vi.advanceTimersByTimeAsync(VERTICAL_CROP_BACKOFF.initialMs);
    expect(sp.calls).toHaveLength(2);
  });
});
