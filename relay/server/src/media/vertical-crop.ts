// Vertical made by Relay from landscape (docs/relay-pro/OBS.md → Without a graphics card).
//
// On a server without a graphics card CTD OBS draws its picture on the CPU, and two canvases cost
// more than such a server has. So there CTD OBS sends landscape only (its vertical canvas is off)
// and Relay makes the profile's Vertical input itself: one FFmpeg reads the Landscape input, cuts
// the centre 9:16 column out of it, scales that to 720x1280, encodes it (x264 veryfast, a fixed
// frame rate: CTD OBS's own, its AAC sound copied) and publishes it on the loopback MediaMTX to the
// Vertical path with a one-time key the auth hook accepts from loopback only. To the profile it is
// then a vertical feed like any other: feed card, destinations, Go live, reports.
//
// It runs only while ALL of this holds, and stops within one check of any of it ending:
//   - CTD OBS on this server is switched on and its last health report said software rendering
//     with the vertical canvas off (a missed report changes nothing; a new report does);
//   - that profile's vertical input is linked to CTD OBS on this server (the feed card's Unlink
//     stops it at once: the input then takes another OBS);
//   - the landscape input is online (there is nothing to cut otherwise);
//   - nothing else holds the vertical input: no guest feed routed into it, and not CTD OBS itself.
//
// It looks at these every 2 s, at every feed change and link change, and after every health read of
// CTD OBS (main.ts), so a canvas switched off during a show is acted on within the second.
//
// CTD OBS's own vertical output always wins. The auth call that lets it in tells this to stop, and
// from then on the input is CTD OBS's until it leaves it, or says that its vertical canvas is on
// and later that it is off again. So the two never take the input from each other in turns.
//
// When CTD OBS says its canvas is off, this does NOT wait for its old vertical output to finish
// closing (that takes CTD OBS a couple of seconds, and the input would be dark for as long): CTD
// OBS has said the input is no longer its own, so Relay publishes, and the media server drops the
// old connection. If CTD OBS then publishes there again all the same, it wins as ever, and this
// stays away until it has left.

import type { ChildProcess } from 'node:child_process';
import type { Logger } from 'pino';
import type { VerticalFromLandscape } from '../../../shared/server-obs.js';
import type { Feed, FeedState } from '../../../shared/types.js';
import type { AppConfig } from '../config.js';
import { generateKey } from './authorize.js';
import { feedPath } from './paths.js';
import { defaultSpawn, onLines, terminate, type SpawnFn } from './process-utils.js';
import { redactFragments, redactSecretsInText } from './redact.js';
import { buildTranscodePushArgs, type TranscodeJob } from './transcode-args.js';
import { SWITCHER } from '../../../shared/words.js';

/** The vertical picture Relay makes: CTD OBS's own vertical size on a server without a graphics card. */
export const VERTICAL_CROP_WIDTH = 720;
export const VERTICAL_CROP_HEIGHT = 1280;
export const VERTICAL_CROP_KBPS = 4000;
export const VERTICAL_CROP_KEYFRAME_SEC = 2;
/** The sound is copied when it is AAC; anything else is encoded to AAC at this bitrate. */
export const VERTICAL_CROP_AUDIO_KBPS = 160;
/** The frame rate of the picture while neither CTD OBS nor a measurement of the landscape input has said one. */
export const VERTICAL_CROP_ASSUMED_FPS = 30;
/** The rates CTD OBS can be set to (its `fpsTarget`): taken exactly when it reports one of them. */
const EXACT_RATES = [24000 / 1001, 24, 25, 30000 / 1001, 30, 48, 50, 60000 / 1001, 60];
/** A measured rate is read from millisecond timestamps (30 reads as 30.3, 60 as 58.8 or 62.5): only these can be told apart. */
const MEASURED_RATES = [24, 25, 30, 50, 60];

/**
 * The frame rate of Relay's vertical picture: always given to FFmpeg, never left to what it makes
 * of the landscape input. The encode looks at its input for 1 s before it starts (quickStart),
 * CTD OBS sends a keyframe every 2 s, so about half of the starts see no keyframe in that time
 * and FFmpeg takes the video for 1,000 fps (sometimes 60 or 62.5). The encoder then spread its
 * 4,000 kbit/s over those: a blocky vertical at 70 to 300 kbit/s for the whole show, or frames
 * whose timestamps a platform reads as 62.5 fps.
 * CTD OBS's own configured rate (`/healthz` `fpsTarget`) decides; else the landscape input's
 * measured rate when it is close to a usual one; else 30.
 */
export function verticalCropRate(fpsTarget: number | null | undefined, measured: number | null | undefined): number {
  // The closest of them, when it is within the tolerance (24 and 25 are closer to each other than a measurement is exact).
  const near = (v: number, rates: readonly number[], tolerance: number): number | undefined => {
    const closest = rates.reduce((best, r) => (Math.abs(v - r) < Math.abs(v - best) ? r : best));
    return Math.abs(v - closest) <= closest * tolerance ? closest : undefined;
  };
  if (typeof fpsTarget === 'number' && Number.isFinite(fpsTarget) && fpsTarget >= 5 && fpsTarget <= 120) {
    return near(fpsTarget, EXACT_RATES, 0.0004) ?? Math.round(fpsTarget * 1000) / 1000;
  }
  if (typeof measured === 'number' && Number.isFinite(measured) && measured > 0) {
    const usual = near(measured, MEASURED_RATES, 0.05);
    if (usual !== undefined) return usual;
  }
  return VERTICAL_CROP_ASSUMED_FPS;
}
/** How often the conditions are looked at again (feed changes are acted on at once). */
export const VERTICAL_CROP_CHECK_MS = 2000;
/** An encode that stopped by itself is started again after 1 s, doubling to 15 s; a run of 30 s starts the count over. */
export const VERTICAL_CROP_BACKOFF = { initialMs: 1000, maxMs: 15_000, resetAfterMs: 30_000 };
/** This many stops in a row and the status says "failed" (Relay keeps trying). */
export const VERTICAL_CROP_FAILED_AFTER = 3;
const STOP_GRACE_MS = 3000;

export const WAITING_FOR_LANDSCAPE = 'Waiting for the landscape input: Relay makes the vertical picture from it.';
export const WAITING_FOR_ROUTE = 'A guest feed is routed into the vertical input, so Relay is not making it.';
export const WAITING_FOR_OBS = `The ${SWITCHER} is sending the vertical input itself, although it reports its vertical canvas off.`;

/**
 * Whether CTD OBS's health has to be read closely now (studio/obs.ts setWatchClosely): it sends
 * the vertical input itself and may report "canvas off" at any moment, on which Relay's own
 * picture takes over. That is while it draws in software, and also while Relay does not know how
 * it draws: a CTD OBS that has just started answers /healthz before it says so, and a switch-off
 * in those first seconds would otherwise be heard only at the next regular read. Never with a
 * graphics card: Relay makes nothing there.
 */
export function watchForCanvasOff(health: VerticalCropObs['health'] | undefined, obsSendsVertical: boolean): boolean {
  return obsSendsVertical && (health?.renderer === undefined || health.renderer === 'software');
}

/** What this needs to know of CTD OBS on this server (studio/obs.ts status()). */
export interface VerticalCropObs {
  enabled: boolean;
  /** The supervisor's state word. */
  state: string;
  /** The profile CTD OBS feeds. */
  profileId: string;
  /** Its last health report, or null when there is none to read right now. */
  health: { renderer?: 'software' | 'gpu'; verticalCanvas?: boolean; fpsTarget?: number } | null;
}

export interface VerticalCropOptions {
  config: Pick<AppConfig, 'rtmpPort' | 'ffmpegBin'>;
  log: Logger;
  obs(): VerticalCropObs | null;
  /** That profile's vertical input is linked to CTD OBS on this server (media/obs-local.ts isMarked). */
  linked(profileId: string): boolean;
  /** CTD OBS itself is publishing into that profile's vertical input. */
  obsSends(profileId: string): boolean;
  /** A guest feed is routed into that profile's vertical input. */
  routed(profileId: string): boolean;
  /** The profile's slug for its feed path: null for the default profile, undefined when it does not exist. */
  slugOf(profileId: string): string | null | undefined;
  /** A profile input's state; may throw before the media server knows the profile. */
  feed(profileId: string, feed: Feed): Pick<FeedState, 'online' | 'video' | 'audio'>;
  /** The loopback URL Relay reads the landscape input from (with the internal read credentials); throws before the media server started. */
  readUrl(profileId: string): string;
  spawn?: SpawnFn;
  now?: () => number;
  /** Tests: no timer of its own (they call check()). */
  noTimer?: boolean;
}

interface Run {
  profileId: string;
  key: string;
  proc: ChildProcess;
  startedAt: number;
  /** Strings never shown or logged (the two URLs, the key). */
  secrets: string[];
  lastLine: string | null;
  /** Relay is stopping it (not a failure). */
  stopping: boolean;
  ended: boolean;
}

type Decision = { profileId: string; wait: string | null } | null;

/**
 * The FFmpeg encode for one landscape feed: centre 9:16 column, 720x1280, at a fixed frame rate
 * (verticalCropRate: `fpsTarget` is CTD OBS's configured rate, when it reports one).
 */
export function verticalCropJob(landscape: Pick<FeedState, 'video' | 'audio'> | null, fpsTarget?: number | null): TranscodeJob {
  const fps = verticalCropRate(fpsTarget, landscape?.video?.fps);
  return {
    encoder: { encoder: 'libx264', backend: 'software', device: null },
    codec: 'h264',
    width: VERTICAL_CROP_WIDTH,
    height: VERTICAL_CROP_HEIGHT,
    fps,
    gopFps: Math.round(fps),
    bitrateKbps: VERTICAL_CROP_KBPS,
    keyframeSec: VERTICAL_CROP_KEYFRAME_SEC,
    bframes: 0,
    audio: landscape?.audio?.codec === 'aac' ? 'copy' : { bitrateKbps: VERTICAL_CROP_AUDIO_KBPS },
    fit: 'crop',
    quickStart: true,
  };
}

export class VerticalCrop {
  private run: Run | null = null;
  private stopping: Promise<void> | null = null;
  /** What CTD OBS last said of itself: kept across a missed health report, forgotten when it is switched off or stopped. */
  private known: { profileId: string; make: boolean } | null = null;
  /**
   * CTD OBS was let in on the vertical input: the input is its own until it leaves it, or until it
   * has said "canvas on" (then a later "canvas off" is a new word from it). While this is set,
   * Relay never publishes over it, whatever the last health report said.
   */
  private yielded: string | null = null;
  private failures = 0;
  private lastError: string | null = null;
  private retryAt = 0;
  private timer: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private shutDown = false;
  private readonly spawn: SpawnFn;
  private readonly now: () => number;
  private readonly log: Logger;

  constructor(private readonly opts: VerticalCropOptions) {
    this.spawn = opts.spawn ?? defaultSpawn;
    this.now = opts.now ?? Date.now;
    this.log = opts.log;
  }

  /** Once the media server runs: look at the conditions now and every few seconds. */
  start(): void {
    if (this.shutDown || this.timer || this.opts.noTimer) return this.check();
    this.timer = setInterval(() => this.check(), VERTICAL_CROP_CHECK_MS);
    this.timer.unref();
    this.check();
  }

  /** Relay's shutdown: the encode is stopped and stays stopped. */
  async stop(): Promise<void> {
    this.shutDown = true;
    if (this.timer) clearInterval(this.timer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.timer = this.retryTimer = null;
    this.halt();
    await this.stopping;
  }

  // ---- the auth hook (synchronous; media/mediamtx.ts RouteAuth) --------------

  /** The one-time publish key of the encode feeding this input right now, or null. */
  routeKey(profileId: string, feed: Feed): string | null {
    const run = this.run;
    return feed === 'vertical' && run && !run.stopping && run.profileId === profileId ? run.key : null;
  }

  /**
   * CTD OBS (or an OBS with the profile's key) was let in on this input. After it said "canvas
   * off" the input is its own now, and Relay's picture stands down. Before it said anything about
   * its canvas (it has just started), that is its ordinary output like one under "canvas on": if
   * it then reports "off", Relay takes over on the report and does not wait for that output to close.
   */
  obsPublished(profileId: string, feed: Feed): void {
    if (feed !== 'vertical') return;
    if (this.known?.make) this.yielded = profileId;
    if (this.run?.profileId !== profileId || this.run.stopping) return;
    this.log.info({ profileId }, 'OBS started sending the vertical input; Relay stops making it from landscape');
    this.halt();
  }

  /** Is this input made by Relay right now? (never counted as a feed OBS sends) */
  makes(profileId: string, feed: Feed): boolean {
    return this.routeKey(profileId, feed) !== null;
  }

  // ---- state -----------------------------------------------------------------

  /**
   * Null unless Relay is meant to make a vertical input now; else how that is going. CTD OBS's
   * own status (studio/obs.ts) passes itself in when it asks, so this never asks it back.
   */
  status(obs: VerticalCropObs | null = this.opts.obs()): VerticalFromLandscape | null {
    const d = this.decide(obs);
    if (!d) return null;
    if (d.wait) return { state: 'waiting', message: d.wait };
    if (this.failures >= VERTICAL_CROP_FAILED_AFTER) {
      return { state: 'failed', message: `Relay's encode of the vertical picture keeps stopping${this.lastError ? `: ${this.lastError}` : ''}. Relay keeps trying.` };
    }
    // "running" only once the picture on the input is Relay's: while CTD OBS's old output is still
    // on it (closing after "canvas off"), the input is online with CTD OBS's picture, not this one.
    const mine = this.run && !this.run.stopping && !this.opts.obsSends(d.profileId) && this.online(d.profileId, 'vertical');
    return { state: mine ? 'running' : 'starting', message: null };
  }

  /** Look at the conditions and start or stop the encode to match. Never throws. */
  check(): void {
    if (this.shutDown) return;
    const d = this.decide(this.opts.obs());
    const target = d && !d.wait ? d.profileId : null;
    const run = this.run;
    if (run && !run.stopping && run.profileId !== target) {
      this.log.info({ profileId: run.profileId, why: d?.wait ?? 'no longer wanted' }, 'Relay stops making the vertical input from landscape');
      this.halt();
    }
    if (!target) {
      // Nothing to make: the next time starts with a clean count.
      this.failures = 0;
      this.lastError = null;
      this.retryAt = 0;
      return;
    }
    if (this.run && !this.run.stopping && this.now() - this.run.startedAt >= VERTICAL_CROP_BACKOFF.resetAfterMs) {
      this.failures = 0;
      this.lastError = null;
    }
    if (this.run || this.stopping || this.now() < this.retryAt) return;
    this.launch(target);
  }

  private online(profileId: string, feed: Feed): boolean {
    try {
      return this.opts.feed(profileId, feed).online;
    } catch {
      return false;
    }
  }

  /** Which profile's vertical input Relay is meant to make, and what it waits for (null: go). */
  private decide(obs: VerticalCropObs | null): Decision {
    if (!obs || !obs.enabled || obs.state === 'disabled' || obs.state === 'stopped') {
      this.known = null;
      return null;
    }
    // Only a report that says how it renders decides; a missed or early report leaves the last word standing.
    if (obs.health && obs.health.renderer !== undefined) {
      this.known = { profileId: obs.profileId, make: obs.health.renderer === 'software' && obs.health.verticalCanvas === false };
    }
    const known = this.known;
    // "Canvas on" (or a graphics card) is CTD OBS taking the input by its own word: what it says after that counts anew.
    if (known && !known.make) this.yielded = null;
    if (!known || !known.make || known.profileId !== obs.profileId) return null;
    const profileId = known.profileId;
    if (this.opts.slugOf(profileId) === undefined || !this.opts.linked(profileId)) return null;
    if (this.opts.routed(profileId)) return { profileId, wait: WAITING_FOR_ROUTE };
    // It has left the input: nothing to yield to any more.
    if (!this.opts.obsSends(profileId) && this.yielded === profileId) this.yielded = null;
    // It was let in after it said "canvas off": the input is its own, whatever its report says.
    if (this.yielded === profileId) return { profileId, wait: WAITING_FOR_OBS };
    // Otherwise what may still be on the input is its old output closing: Relay does not wait for it.
    if (!this.online(profileId, 'landscape')) return { profileId, wait: WAITING_FOR_LANDSCAPE };
    return { profileId, wait: null };
  }

  private launch(profileId: string): void {
    const slug = this.opts.slugOf(profileId);
    if (slug === undefined) return;
    let input: string;
    let landscape: Pick<FeedState, 'video' | 'audio'> | null = null;
    try {
      input = this.opts.readUrl(profileId);
      landscape = this.opts.feed(profileId, 'landscape');
    } catch {
      return; // the media server is not up yet: the next check tries again
    }
    // CTD OBS's configured frame rate, when it reports one: the picture is made at exactly that.
    const fpsTarget = this.opts.obs()?.health?.fpsTarget;
    const key = generateKey();
    const output = `rtmp://127.0.0.1:${this.opts.config.rtmpPort}/${feedPath('vertical', slug)}?key=${key}`;
    const secrets = [input, output, key];
    let proc: ChildProcess;
    try {
      proc = this.spawn(this.opts.config.ffmpegBin, buildTranscodePushArgs(input, output, verticalCropJob(landscape, fpsTarget)), { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (err) {
      this.failed(null, err instanceof Error ? err.message : String(err), secrets);
      return;
    }
    const run: Run = { profileId, key, proc, startedAt: this.now(), secrets, lastLine: null, stopping: false, ended: false };
    this.run = run;
    this.log.info({ profileId, pid: proc.pid }, 'Relay makes the vertical input from landscape (no graphics card, vertical canvas off)');
    onLines(proc.stdout, () => {}); // FFmpeg's progress: read so the pipe never fills, not kept
    onLines(proc.stderr, (line) => {
      if (line.trim()) run.lastLine = line.trim().slice(0, 300);
    });
    proc.on('error', (err) => this.ended(run, null, err.message));
    proc.on('close', (code) => this.ended(run, code, null));
  }

  private ended(run: Run, code: number | null, spawnError: string | null): void {
    if (run.ended) return;
    run.ended = true;
    if (this.run === run) this.run = null;
    if (run.stopping || this.shutDown) return;
    if (this.now() - run.startedAt >= VERTICAL_CROP_BACKOFF.resetAfterMs) this.failures = 0;
    this.failed(run.profileId, spawnError ?? run.lastLine ?? `FFmpeg ended with code ${code ?? 'none'}`, run.secrets);
  }

  /** An encode that stopped by itself (or could not start): counted, and tried again after a pause. */
  private failed(profileId: string | null, why: string, secrets: readonly string[]): void {
    this.failures += 1;
    this.lastError = redactSecretsInText(redactFragments(why, secrets));
    const delay = Math.min(VERTICAL_CROP_BACKOFF.initialMs * 2 ** (this.failures - 1), VERTICAL_CROP_BACKOFF.maxMs);
    this.retryAt = this.now() + delay;
    this.log.warn({ profileId, failures: this.failures, retryInMs: delay, error: this.lastError }, "Relay's encode of the vertical input stopped");
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.check();
    }, delay);
    this.retryTimer.unref();
  }

  /** Stop the encode now: its key stops working at once; a new one starts only after it has exited. */
  private halt(): void {
    const run = this.run;
    if (!run || run.stopping) return;
    run.stopping = true;
    const done = terminate(run.proc, STOP_GRACE_MS).then(() => {
      if (this.run === run) this.run = null;
      if (this.stopping === done) this.stopping = null;
      this.check();
    });
    this.stopping = done;
  }
}

const bound = new WeakMap<object, VerticalCrop>();

export function bindVerticalCrop(services: object, crop: VerticalCrop): void {
  bound.set(services, crop);
}

export function verticalCropOf(services: object): VerticalCrop | null {
  return bound.get(services) ?? null;
}
