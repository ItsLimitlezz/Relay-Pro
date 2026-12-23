// CTD OBS on the server (docs/SRT.md → CTD OBS on the server, API 1.23): the credentials the local OBS
// uses on Relay's MediaMTX, which inputs it feeds, and whether it is publishing into them now.
//
// OFF MEANS INERT. Whether CTD OBS runs on this server ("server mode") and which profile it runs are
// R1's to say (studio/obs.ts: obsOf(services).status()), read here through `server()` at every call
// and kept nowhere. While server mode is off there is no install secret made, no read password, no
// publish key and no RTSP listener, and a mark an admin left behind counts for nothing.
//
// Reading feeds: RTSP on a listener bound to 127.0.0.1 (OBS_LOCAL_RTSP_PORT), TCP only, user
// `ctdobs` with a password per path (HMAC of one install secret and the path), `read` only. Over RTSP
// the loopback address is real (nothing forwards into that listener), unlike SRT where srtla_rec
// makes remote senders look like 127.0.0.1 (AGENTS.md), so the auth hook can and does require it.
// There is no read over SRT for it. It never reads what it sends: not an input marked as fed by it,
// and not either input of the profile it runs (ownOutput), marked or not.
//
// Publishing outputs: SRT to 127.0.0.1 with the local OBS's own publish key per input (HMAC of the
// install secret, the profile id and the feed; never the profile's OBS key), accepted only on an
// input MARKED as fed by CTD OBS (server), only over SRT and only from a loopback address.
// Over SRT loopback proves nothing, so the key is the lock: it is only ever handed out on loopback
// (GET /api/v1/obs/local/media, and GET /api/v1/profiles/{id}/ingest to the built-in token on the
// internal link). SRT encryption applies as for every SRT sender: MediaMTX's passphrase is per path,
// not per connection, so the loopback addresses carry it too.
//
// Storage: the install secret in the encrypted secrets (scope 'obs-local', key 'secret'), made the
// first time server mode is on; the marked inputs in settings ('obsLocal.inputs':
// { [profileId]: Feed[] }). Publishing state is in memory.

import { createHmac, randomBytes } from 'node:crypto';
import type { Logger } from 'pino';
import type { InputSource, ObsLocalInputs, ObsLocalInputState } from '../../../shared/obs-local.js';
import { FEEDS, type Feed, type FeedState } from '../../../shared/types.js';
import type { ScopedSecrets, SettingsRepo } from '../services.js';
import { SWITCHER, VIDEO_CAP } from '../../../shared/words.js';

export const OBS_LOCAL_SECRET_SCOPE = 'obs-local';
export const OBS_LOCAL_SECRET = 'secret';
export const OBS_LOCAL_INPUTS_SETTING = 'obsLocal.inputs';
export const CTD_OBS_SERVER: InputSource = 'ctd-obs-server';

/** Where kicks go: the media server attaches itself (mediamtx.ts). */
export interface ObsLocalMedia {
  /** Disconnect the publisher of this path (the local OBS, when it no longer may publish there). */
  kick(path: string): Promise<boolean>;
  /** The MediaMTX path of a profile input, or null for an unknown profile. */
  inputPath(profileId: string, feed: Feed): string | null;
  /** Bring the loopback RTSP listener in line with server mode (on with it, off with it). Never restarts MediaMTX. */
  syncRtsp?(): Promise<void>;
}

/** What R1's supervisor says of the CTD OBS on this server (studio/obs.ts → ObsStatus). */
export interface ObsLocalServer {
  /** Server mode is on (RELAY_PRO_OBS=1 or the Settings toggle). */
  enabled: boolean;
  /** The profile it runs: both of that profile's inputs are its outputs. */
  profileId: string;
}

export interface ObsLocalOptions {
  secrets: ScopedSecrets;
  settings: SettingsRepo;
  log: Logger;
  now?: () => number;
  /**
   * Server mode and the profile CTD OBS runs, from R1's service (main.ts:
   * `obsOf(services)?.status()`), asked at every call. Not given, null or throwing: server mode is
   * off, and everything here is inert.
   */
  server?: () => ObsLocalServer | null;
  /**
   * Is this profile going live, live or ending (main.ts: its go-live engine's status is not
   * `offline`)? An input is never MARKED while it is: the mark changes who may publish into a show
   * that is on air. Unmarking is always allowed. Not given: never live.
   */
  isLive?: (profileId: string) => boolean;
}

/** An input was to be marked as fed by CTD OBS (server) while its profile is live: 409 `session_live`. */
export class ObsLocalLiveError extends Error {
  readonly statusCode = 409;
  readonly code = 'session_live';
  constructor() {
    super(`This profile is live: an input can be linked to the ${SWITCHER} only while the profile is offline. End the stream first.`);
    this.name = 'ObsLocalLiveError';
  }
}

/** RTSP is off because server mode is. */
export const RTSP_OFF_WITH_SERVER_MODE = `${VIDEO_CAP} is switched off on this server.`;

export interface ObsLocalRtsp {
  enabled: boolean;
  port: number | null;
  /** Why it is off (plain words), null when on. */
  reason: string | null;
}

type InputMap = Record<string, Feed[]>;

function isFeed(v: unknown): v is Feed {
  return typeof v === 'string' && (FEEDS as readonly string[]).includes(v);
}

function isSecret(v: unknown): v is string {
  return typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v);
}

export class ObsLocal {
  private secret: string | null = null;
  private loading: Promise<void> | null = null;
  private media: ObsLocalMedia | null = null;
  /** `<profileId>|<feed>` → when the local OBS was let in (ms). Cleared when the feed goes offline. */
  private readonly linkListeners = new Set<(profileId: string) => void>();
  private readonly publishing = new Map<string, number>();
  private readonly now: () => number;
  private readonly listeners = new Set<() => void>();
  private rtspState: ObsLocalRtsp = { enabled: false, port: null, reason: 'The media server is not running yet.' };

  constructor(private readonly opts: ObsLocalOptions) {
    this.now = opts.now ?? Date.now;
  }

  attachMedia(media: ObsLocalMedia): void {
    this.media = media;
  }

  /** The loopback RTSP listener the local OBS reads from (the media server sets it at start). */
  rtsp(): ObsLocalRtsp {
    return { ...this.rtspState };
  }

  setRtsp(state: ObsLocalRtsp): void {
    this.rtspState = { ...state };
    this.changed();
  }

  private server(): ObsLocalServer | null {
    try {
      const s = this.opts.server?.() ?? null;
      return s && s.enabled === true ? s : null;
    } catch {
      return null;
    }
  }

  /** Server mode is on (R1's word, asked now). While it is off everything here is inert. */
  get on(): boolean {
    return this.server() !== null;
  }

  /** The profile the CTD OBS on this server runs, or null while server mode is off. */
  runProfile(): string | null {
    return this.server()?.profileId ?? null;
  }

  /**
   * The inputs of the profile CTD OBS runs are where it sends: it never gets them back as a feed
   * to read, marked or not (no feedback loop).
   */
  ownOutput(profileId: string): boolean {
    return this.runProfile() === profileId;
  }

  /**
   * Read (or, the first time server mode is on, make) the install secret. Idempotent;
   * MediaServer.start() awaits it. While server mode is off it does nothing: no secret is made.
   */
  load(): Promise<void> {
    if (this.secret || !this.on) return Promise.resolve();
    this.loading ??= this.doLoad().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  private async doLoad(): Promise<void> {
    let s: string | null = null;
    try {
      s = await this.opts.secrets.get(OBS_LOCAL_SECRET);
    } catch (err) {
      this.opts.log.error({ err: err instanceof Error ? err.message : String(err) }, 'CTD OBS (server): could not read the stored secret; making a new one');
    }
    if (!isSecret(s)) {
      s = randomBytes(32).toString('base64url');
      await this.opts.secrets.set(OBS_LOCAL_SECRET, s);
      this.opts.log.info('CTD OBS (server): generated the loopback credentials secret');
    }
    this.secret = s;
  }

  get loaded(): boolean {
    return this.secret !== null;
  }

  /**
   * Server mode was switched (or may have been): with it on, the secret is loaded and the RTSP
   * listener comes up; with it off, the listener goes, and whatever the local OBS was publishing
   * is disconnected (its key no longer counts). Called by the built-in link (studio/obs-link.ts).
   */
  async sync(): Promise<void> {
    if (this.on) {
      await this.load();
    } else if (this.publishing.size > 0) {
      const held = [...this.publishing.keys()];
      this.publishing.clear();
      for (const k of held) {
        const [profileId, feed] = k.split('|') as [string, Feed];
        const path = this.media?.inputPath(profileId, feed);
        if (path) await this.media?.kick(path).catch(() => false);
      }
    }
    await this.media?.syncRtsp?.().catch((err: unknown) => this.opts.log.warn({ err: err instanceof Error ? err.message : String(err) }, 'CTD OBS (server): could not switch the loopback RTSP listener'));
    this.changed();
  }

  private mac(...parts: string[]): string | null {
    if (!this.secret || !this.on) return null;
    return createHmac('sha256', this.secret).update(parts.join('\0')).digest('base64url');
  }

  /** The RTSP read password of one MediaMTX path (a profile input or a guest slot); null before load() and while server mode is off. */
  readPassword(path: string): string | null {
    const p = path.startsWith('/') ? path.slice(1) : path;
    return this.mac('read', p);
  }

  /** The local OBS's publish key for a profile input, or null while the input isn't marked, before load(), and while server mode is off. */
  publishKey(profileId: string, feed: Feed): string | null {
    return this.isMarked(profileId, feed) ? this.mac('publish', profileId, feed) : null;
  }

  // ---- marked inputs ------------------------------------------------------

  private inputMap(): InputMap {
    const raw = this.opts.settings.get<unknown>(OBS_LOCAL_INPUTS_SETTING, {});
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: InputMap = {};
    for (const [id, feeds] of Object.entries(raw as Record<string, unknown>)) {
      if (Array.isArray(feeds)) out[id] = FEEDS.filter((f) => feeds.includes(f));
    }
    return out;
  }

  isMarked(profileId: string, feed: Feed): boolean {
    return this.inputMap()[profileId]?.includes(feed) ?? false;
  }

  marked(profileId: string): Feed[] {
    return this.inputMap()[profileId] ?? [];
  }

  private live(profileId: string): boolean {
    try {
      return this.opts.isLive?.(profileId) === true;
    } catch {
      return true; // not knowing is not "offline"
    }
  }

  /**
   * Mark or unmark a profile's inputs as fed by CTD OBS (server). Unmarking one the local OBS is
   * publishing into disconnects it (its key stops working at once). Marking is refused while the
   * profile is live (ObsLocalLiveError), and then nothing of the call is applied. Returns the
   * inputs changed.
   */
  async setMarked(profileId: string, changes: Partial<Record<Feed, boolean>>): Promise<Feed[]> {
    const map = this.inputMap();
    const before = new Set(map[profileId] ?? []);
    const after = new Set(before);
    for (const feed of FEEDS) {
      const v = changes[feed];
      if (v === true) after.add(feed);
      else if (v === false) after.delete(feed);
    }
    const changed = FEEDS.filter((f) => before.has(f) !== after.has(f));
    if (changed.length === 0) return [];
    if (changed.some((f) => after.has(f)) && this.live(profileId)) throw new ObsLocalLiveError();
    const list = FEEDS.filter((f) => after.has(f));
    if (list.length > 0) map[profileId] = list;
    else delete map[profileId];
    this.opts.settings.set(OBS_LOCAL_INPUTS_SETTING, map);
    for (const feed of changed) {
      if (after.has(feed)) continue;
      const k = `${profileId}|${feed}`;
      if (!this.publishing.has(k)) continue;
      this.publishing.delete(k);
      const path = this.media?.inputPath(profileId, feed);
      if (path) await this.media?.kick(path).catch(() => false);
    }
    this.opts.log.info({ profileId, marked: list }, 'CTD OBS (server): inputs it feeds changed');
    this.changed();
    this.linksChanged(profileId);
    return changed;
  }

  /** A profile was deleted: forget its marks and state. */
  profileRemoved(profileId: string): void {
    const map = this.inputMap();
    if (map[profileId]) {
      delete map[profileId];
      this.opts.settings.set(OBS_LOCAL_INPUTS_SETTING, map);
    }
    for (const feed of FEEDS) this.publishing.delete(`${profileId}|${feed}`);
    this.changed();
  }

  // ---- publishing state ---------------------------------------------------

  /**
   * Mark inputs now, without waiting (marking disconnects nobody, so there is nothing to wait
   * for): how the built-in link marks both inputs of the profile CTD OBS runs when server mode is
   * switched on for it. Refused while the profile is live (ObsLocalLiveError). Returns the inputs
   * newly marked.
   */
  mark(profileId: string, feeds: readonly Feed[]): Feed[] {
    const map = this.inputMap();
    const before = new Set(map[profileId] ?? []);
    const added = FEEDS.filter((f) => feeds.includes(f) && !before.has(f));
    if (added.length === 0) return [];
    if (this.live(profileId)) throw new ObsLocalLiveError();
    map[profileId] = FEEDS.filter((f) => before.has(f) || added.includes(f));
    this.opts.settings.set(OBS_LOCAL_INPUTS_SETTING, map);
    this.opts.log.info({ profileId, marked: map[profileId] }, 'CTD OBS (server): inputs it feeds changed');
    this.changed();
    this.linksChanged(profileId);
    return added;
  }

  /** The auth hook let the local OBS publish into this input (with its own key). */
  published(profileId: string, feed: Feed): void {
    const k = `${profileId}|${feed}`;
    if (!this.publishing.has(k)) {
      this.publishing.set(k, this.now());
      this.changed();
    }
  }

  /** Another publisher (OBS with the profile key, a guest route) took this input over. */
  replaced(profileId: string, feed: Feed): void {
    if (this.publishing.delete(`${profileId}|${feed}`)) this.changed();
  }

  /** Feed events (the bus): an input that went offline is no longer being published by anyone. */
  feedChanged(state: Pick<FeedState, 'profileId' | 'feed' | 'online'>): void {
    if (state.online) return;
    if (this.publishing.delete(`${state.profileId}|${state.feed}`)) this.changed();
  }

  /** The local OBS is publishing into at least one input right now (the supervisor's "is it on air" check). */
  anyPublishing(): boolean {
    return this.publishing.size > 0;
  }

  isPublishing(profileId: string, feed: Feed): boolean {
    return this.publishing.has(`${profileId}|${feed}`);
  }

  /** Who feeds this input (for the dashboard and reports): `ctd-obs-server` when marked while server mode is on, else null. */
  fedBy(profileId: string, feed: Feed): InputSource | null {
    return this.on && this.isMarked(profileId, feed) ? CTD_OBS_SERVER : null;
  }

  inputState(profileId: string, feed: Feed): ObsLocalInputState {
    const at = this.publishing.get(`${profileId}|${feed}`);
    return { feed, fedBy: this.fedBy(profileId, feed), publishing: at !== undefined, since: at === undefined ? null : new Date(at).toISOString() };
  }

  inputs(profileId: string): ObsLocalInputs {
    return { profileId, inputs: { landscape: this.inputState(profileId, 'landscape'), vertical: this.inputState(profileId, 'vertical') } };
  }

  /**
   * Called when the inputs linked to CTD OBS (the marks) of a profile changed: linked, unlinked.
   * CTD OBS is told through it to ask again for its addresses (main.ts). Returns the unsubscribe function.
   */
  onLinksChange(fn: (profileId: string) => void): () => void {
    this.linkListeners.add(fn);
    return () => this.linkListeners.delete(fn);
  }

  private linksChanged(profileId: string): void {
    for (const fn of this.linkListeners) {
      try {
        fn(profileId);
      } catch {
        // a listener never stops a link from changing
      }
    }
  }

  /** Called on every change of marks or publishing state. Returns the unsubscribe function. */
  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private changed(): void {
    for (const fn of this.listeners) {
      try {
        fn();
      } catch {
        // a listener's problem is its own
      }
    }
  }
}

const bound = new WeakMap<object, ObsLocal>();

/** main.ts (and tests) hand the services their ObsLocal. */
export function bindObsLocal(services: object, obsLocal: ObsLocal): void {
  bound.set(services, obsLocal);
}

export function obsLocalOf(services: object): ObsLocal | null {
  return bound.get(services) ?? null;
}

/** For reports and the dashboard: who feeds this input, or null (also when CTD OBS (server) isn't there). */
export function inputSourceOf(services: object, profileId: string, feed: Feed): InputSource | null {
  return obsLocalOf(services)?.fedBy(profileId, feed) ?? null;
}
