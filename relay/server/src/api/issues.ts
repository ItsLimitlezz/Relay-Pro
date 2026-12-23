// Issues (docs/API.md §17, v1.16): the CTD suite's one alert contract. The event hub feeds this
// tracker what it already sees — sessions, ingest feeds, destinations, OBS events from the CTD OBS
// plugin, connected apps — and the tracker decides which problems are open:
//
//   feed.offline      a running session's ingest feed went offline (and OBS didn't stop on purpose)
//   destination.down  a destination's `down` flag held 5 s (critical once Relay gave up)
//   stream.down       every counted destination of a running session is down
//   obs.output.down   an OBS output reconnecting (when no Relay feed already tells the story)
//   obs.issue         the plugin's obs.issue.raised / obs.issue.cleared, as they are
//   guest.feed.offline  a running session's guest feed stopped (not because an admin rotated/revoked it)
//   guest.feed.codec    a guest sends video that isn't H.264 (docs/API.md §18.5)
//   studio.down       Relay Pro's Studio (overlays and shows) should run and doesn't (studio/health.ts
//                     decides when; server-wide, so it is open in every profile, §17.2)
//   record.stuck      Relay Max: the recording runs and nothing is added to it, or it did not stop
//                     (studio/obs-record-watch.ts decides when; server-wide like studio.down)
//
// Each open issue has one stable id (`<kind>|<subject key>`); hold times keep blips from becoming
// alerts; a raise of an open id is an update; clears carry a resolution. Pure logic plus timers:
// the hub turns raised()/cleared() into issue.raised / issue.cleared envelopes.

import { FEEDS, type Feed, type PlatformId } from '../../../shared/types.js';
import type {
  ApiDestination,
  ApiIssue,
  ApiIssueCleared,
  ApiIssueRaised,
  ApiIssueSubject,
  IssueKind,
  IssueResolution,
  IssueSeverity,
} from './types.js';
import { SWITCHER, VIDEO, VIDEO_CAP, wordsAreMax } from '../../../shared/words.js';

export const ISSUE_HOLDS = {
  /** feed.offline: long enough for the plugin's clean-stop report to arrive first. */
  feed: 5_000,
  destination: 5_000,
  /** destination.down while it only waits for a feed that hasn't come yet (a show being set up). */
  waiting: 30_000,
  stream: 5_000,
  output: 3_000,
};
export type IssueHolds = typeof ISSUE_HOLDS;

/** A clean OBS stop (obs.output stopped, no error) this close to a feed going offline = on purpose. */
export const CLEAN_STOP_WINDOW_MS = 15_000;
/** Most open (or pending) OBS issues, and reconnecting outputs, kept per app: what the OBS state store keeps too. */
export const MAX_OBS_ISSUES_PER_APP = 100;
/** Ids and names from the plugin are cut like the OBS state store cuts them (obs.ts). */
const NAME_MAX = 120;
/** A plugin issue's firstSeen is kept when it is at most this far ahead of, or behind, Relay's clock. */
const FIRST_SEEN_AHEAD_MS = 5 * 60_000;
const FIRST_SEEN_MAX_AGE_MS = 7 * 24 * 3600_000;
const TITLE_MAX = 120;
const MESSAGE_MAX = 300;

/** The one id of studio.down (one Studio per server, so the subject has no key). */
export const STUDIO_ISSUE_ID = 'studio.down';

/**
 * Why the Studio isn't running, as studio/health.ts reports it: it doesn't come up (`starting`), it
 * keeps exiting and being restarted (`restarting`), it stopped on a wrong setting and won't be
 * restarted (`failed`), or it should run and could not even be set up (`setup`).
 */
export type StudioDownReason = 'starting' | 'restarting' | 'failed' | 'setup';

// What a person reads. Never the supervisor's own problem text: that can name paths and settings.
const STUDIO_TITLE = "Overlays and shows aren't running";
const STUDIO_MESSAGE: Record<StudioDownReason, string> = {
  starting: "They are taking too long to start. Overlays in OBS stay empty and shows can't run until they are up; streaming goes on. If this doesn't clear in a minute, restart Relay and check its log.",
  restarting: "They keep stopping and Relay keeps restarting them. Overlays in OBS stay empty and shows can't run meanwhile; streaming goes on. Restart Relay; if it happens again, Relay's log says why.",
  failed: "They stopped because one of their settings is wrong and won't start again by themselves. Streaming goes on. Relay's log says which setting: fix it, then restart Relay.",
  setup: "They couldn't be started on this server. Streaming goes on. Relay's log says what is missing or wrong at start-up: fix it, then restart Relay.",
};

/** studio.down in words, for the issue and for the notice that goes with it (studio/health.ts). */
export function studioDownText(reason: StudioDownReason): { title: string; message: string } {
  // In Relay Max there is one place they are shown in: the picture.
  const message = STUDIO_MESSAGE[reason];
  return { title: STUDIO_TITLE, message: wordsAreMax() ? message.replace('Overlays in OBS stay', 'Overlays in the picture stay') : message };
}

/** The one id of record.stuck (one video engine per server, one recording at a time). */
export const RECORD_ISSUE_ID = 'record.stuck';

/**
 * What is wrong with the recording, as studio/obs-record-watch.ts reports it: it runs and nothing
 * is added to it (`not-writing`), or a stop was taken and it still runs (`not-stopped`).
 */
export type RecordStuckReason = 'not-writing' | 'not-stopped';

// What a person reads. No file and no folder: the engine's log has those.
const RECORD_TEXT: Record<RecordStuckReason, { title: string; message: string }> = {
  'not-writing': {
    title: "The recording isn't being saved",
    message: `${VIDEO_CAP} says it is recording, but nothing is being added to the recording, so it may be empty or cut short. Streaming goes on. Stop recording on the dashboard; if it won't stop, an admin can restart ${VIDEO} in Settings › ${VIDEO_CAP} (a live show loses its picture meanwhile).`,
  },
  'not-stopped': {
    title: "The recording didn't stop",
    message: `Stop was pressed and the recording is still running. Streaming goes on. An admin can end it by restarting ${VIDEO} in Settings › ${VIDEO_CAP} (a live show loses its picture meanwhile).`,
  },
};

/** record.stuck in words. */
export function recordStuckText(reason: RecordStuckReason): { title: string; message: string } {
  return RECORD_TEXT[reason];
}

export interface IssueSource {
  connection: string;
  platform: PlatformId | 'core' | 'obs';
}

/** What is wrong right now, without its times. */
export interface IssueDraft {
  id: string;
  kind: IssueKind;
  rule: string | null;
  severity: IssueSeverity;
  title: string;
  message: string | null;
  subject: ApiIssueSubject;
  onProgram: boolean | null;
  scene: string | null;
  src: IssueSource;
  /** When the problem started, if the reporter says (the plugin's firstSeen); default: now. */
  firstSeen?: number;
}

export interface IssueTrackerDeps {
  now(): number;
  raised(profileId: string, src: IssueSource, data: ApiIssueRaised): void;
  cleared(profileId: string, src: IssueSource, data: ApiIssueCleared): void;
  /** Runs timer callbacks (the hub's guard: nothing may throw out of a timer). */
  run(fn: () => void): void;
  /**
   * An OBS app's issues were cleared because it went offline ('stale') or unregistered ('removed'). The hub
   * drops them from the OBS state store too, so the app's next report of a problem that is still there is a
   * change again and raises it afresh — and one that isn't there any more never comes back.
   */
  obsAppForgotten?(profileId: string, appId: string, resolution: 'stale' | 'removed'): void;
  holds?: Partial<IssueHolds>;
}

/** Just what the tracker needs of a connected app. */
export interface IssueApp {
  id: string;
  online: boolean;
}

interface OpenIssue {
  issue: ApiIssue;
  src: IssueSource;
}

interface Pending {
  timer: ReturnType<typeof setTimeout>;
  compute: () => IssueDraft | null;
}

interface Reconnecting {
  appId: string;
  output: string;
  feed: Feed | null;
  error: string | null;
}

/** What the tracker knows of one profile. */
interface ProfileState {
  running: boolean;
  feeds: Map<Feed, boolean>;
  /** Feeds that were online in this session and went offline, and when (until they return or it ends). */
  lostAt: Map<Feed, number>;
  /** Latest destination item per id (from the hub's refreshes). */
  destinations: Map<string, ApiDestination>;
  /** Canvas → when OBS last stopped that stream cleanly. */
  cleanStop: Map<Feed, number>;
  /** obs.output.down id → the output that is reconnecting. */
  reconnecting: Map<string, Reconnecting>;
  /** obs.output.down id → that output's last reported state (a clean stop is live → stopped). */
  outputs: Map<string, string>;
  /** OBS apps that reported on this profile and are online (apps() takes the others out). */
  obsApps: Set<string>;
  open: Map<string, OpenIssue>;
  pending: Map<string, Pending>;
  /** Guest feeds (docs/API.md §18): slot → what the tracker last heard. */
  guests: Map<string, GuestSeen>;
}

/** Just what the tracker needs of a guest feed (shared/guest-feeds.ts GuestFeed). */
export interface IssueGuestFeed {
  slot: string;
  name: string;
  online: boolean;
  problem: { blocking: boolean; label: string; message: string } | null;
}

interface GuestSeen {
  online: boolean;
  name: string;
  problem: IssueGuestFeed['problem'];
}

function text(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (t === '') return null;
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function severityOf(v: unknown): IssueSeverity {
  if (v === 'critical' || v === 'error') return 'critical';
  if (v === 'info') return 'info';
  return 'warning';
}

const RANK: Record<IssueSeverity, number> = { info: 0, warning: 1, critical: 2 };

const FEED_NAME: Record<Feed, string> = { landscape: 'Landscape', vertical: 'Vertical' };

/** The Relay feed an OBS output streams, or null (recordings, replay buffer, unknown outputs). */
export function outputFeed(data: Record<string, unknown>): Feed | null {
  const output = text(data.output, TITLE_MAX);
  if (!output || /record|replay|virtual/i.test(output)) return null;
  const canvas = text(data.canvas, TITLE_MAX);
  if (canvas === 'landscape' || canvas === 'vertical') return canvas;
  if (output === 'main') return 'landscape';
  if (output === 'vertical') return 'vertical';
  return null;
}

function sameContent(a: ApiIssue, d: IssueDraft): boolean {
  return (
    a.severity === d.severity &&
    a.title === d.title &&
    a.message === d.message &&
    a.onProgram === d.onProgram &&
    a.scene === d.scene &&
    a.rule === d.rule &&
    JSON.stringify(a.subject) === JSON.stringify(d.subject)
  );
}

export class IssueTracker {
  private readonly deps: IssueTrackerDeps;
  private readonly holds: IssueHolds;
  private readonly profiles = new Map<string, ProfileState>();
  private closed = false;
  /** Why the Studio is down; null = it runs, or isn't meant to. Server-wide: the same for every profile. */
  private studioDown: StudioDownReason | null = null;
  /** What is wrong with the engine's recording (Relay Max); null = nothing. Server-wide too. */
  private recordStuck: RecordStuckReason | null = null;

  constructor(deps: IssueTrackerDeps) {
    this.deps = deps;
    this.holds = { ...ISSUE_HOLDS, ...deps.holds };
  }

  /** Open issues of a profile, oldest first. */
  list(profileId: string): ApiIssue[] {
    const st = this.profiles.get(profileId);
    if (!st) return [];
    return [...st.open.values()].map((o) => o.issue).sort((a, b) => a.firstSeen - b.firstSeen || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  close(): void {
    this.closed = true;
    for (const st of this.profiles.values()) {
      for (const p of st.pending.values()) clearTimeout(p.timer);
      st.pending.clear();
    }
  }

  // -------------------------------------------------------------------------
  // Inputs (called by the event hub)
  // -------------------------------------------------------------------------

  /** The session started or stopped. Stopping ends every feed, destination and stream issue. */
  session(profileId: string, running: boolean): void {
    const st = this.state(profileId);
    const was = st.running;
    st.running = running;
    if (was !== running) st.lostAt.clear();
    // studio.down is critical only while this profile is live: its severity follows the session.
    if (was !== running) this.refreshStudio(st, profileId);
    if (was && !running) {
      this.dropWhere(
        st,
        profileId,
        (i) => i.subject.type === 'feed' || i.subject.type === 'destination' || i.subject.type === 'stream' || i.id.startsWith('guest.feed.offline|'),
        'ended',
      );
    }
  }

  /** A profile exists (the hub says so for every profile): what is wrong server-wide is open in it too. */
  profile(profileId: string): void {
    this.state(profileId);
  }

  /**
   * The Studio is down (why), or fine again (null). It is one Studio for the whole server, so the
   * issue is open in every profile, each with its own severity: critical where a session runs
   * (overlays in OBS are on air), a warning elsewhere. No hold here: studio/health.ts already waited.
   */
  studio(down: StudioDownReason | null): void {
    this.studioDown = down;
    for (const [profileId, st] of this.profiles) {
      if (down) this.refreshStudio(st, profileId);
      else this.drop(st, profileId, STUDIO_ISSUE_ID, 'recovered');
    }
  }

  /**
   * The engine's recording is stuck (how), or fine again (null). One engine and one recording for
   * the whole server, so the issue is open in every profile, a warning in each: a recording never
   * changes a show. No hold here: studio/obs-record-watch.ts already waited.
   */
  recording(stuck: RecordStuckReason | null): void {
    this.recordStuck = stuck;
    for (const [profileId, st] of this.profiles) {
      if (stuck) this.refreshRecording(st, profileId);
      else this.drop(st, profileId, RECORD_ISSUE_ID, 'recovered');
    }
  }

  private refreshRecording(st: ProfileState, profileId: string): void {
    if (this.recordStuck) this.want(st, profileId, RECORD_ISSUE_ID, 0, () => this.recordingDraft());
  }

  private recordingDraft(): IssueDraft | null {
    const stuck = this.recordStuck;
    if (!stuck) return null;
    return {
      id: RECORD_ISSUE_ID,
      kind: 'record.stuck',
      rule: null,
      severity: 'warning',
      ...RECORD_TEXT[stuck],
      subject: { type: 'recording' },
      onProgram: null,
      scene: null,
      src: { connection: 'core', platform: 'core' },
    };
  }

  private refreshStudio(st: ProfileState, profileId: string): void {
    if (this.studioDown) this.want(st, profileId, STUDIO_ISSUE_ID, 0, () => this.studioDraft(profileId));
  }

  private studioDraft(profileId: string): IssueDraft | null {
    const st = this.profiles.get(profileId);
    const down = this.studioDown;
    if (!st || !down) return null;
    return {
      id: STUDIO_ISSUE_ID,
      kind: 'studio.down',
      rule: null,
      severity: st.running ? 'critical' : 'warning',
      title: STUDIO_TITLE,
      message: studioDownText(down).message,
      subject: { type: 'studio' },
      onProgram: null,
      scene: null,
      src: { connection: 'core', platform: 'core' },
    };
  }

  /**
   * A guest feed's state (docs/API.md §18.5). `expectedOffline`: it went offline because an admin
   * rotated or revoked its key, which is on purpose and raises nothing.
   */
  guestFeed(profileId: string, feed: IssueGuestFeed, expectedOffline = false): void {
    const st = this.state(profileId);
    const prev = st.guests.get(feed.slot);
    st.guests.set(feed.slot, { online: feed.online, name: feed.name, problem: feed.problem });
    const offId = `guest.feed.offline|${feed.slot}`;
    if (feed.online) this.drop(st, profileId, offId, 'recovered');
    else if (expectedOffline) this.drop(st, profileId, offId, 'removed');
    else if (prev?.online === true && st.running) this.want(st, profileId, offId, this.holds.feed, () => this.guestOfflineDraft(profileId, feed.slot));
    else if (this.hasIssue(st, offId)) this.want(st, profileId, offId, this.holds.feed, () => this.guestOfflineDraft(profileId, feed.slot)); // a rename

    const codecId = `guest.feed.codec|${feed.slot}`;
    if (feed.online && feed.problem?.blocking) this.want(st, profileId, codecId, 0, () => this.guestCodecDraft(profileId, feed.slot));
    else this.drop(st, profileId, codecId, feed.online ? 'recovered' : 'ended');
  }

  /** A guest slot was removed, or its key rotated or revoked: its issues go (`removed`). */
  guestRemoved(profileId: string, slot: string, slotGone: boolean): void {
    const st = this.profiles.get(profileId);
    if (!st) return;
    this.drop(st, profileId, `guest.feed.offline|${slot}`, 'removed');
    if (slotGone) {
      this.drop(st, profileId, `guest.feed.codec|${slot}`, 'removed');
      st.guests.delete(slot);
    }
  }

  /** An ingest feed's online flag (repeats are fine). */
  feed(profileId: string, feed: Feed, online: boolean): void {
    const st = this.state(profileId);
    const was = st.feeds.get(feed);
    st.feeds.set(feed, online);
    if (was === online) return;
    const id = `feed.offline|${feed}`;
    if (online) {
      st.lostAt.delete(feed);
      st.cleanStop.delete(feed); // a new stream: an old clean stop says nothing about its next loss
      this.drop(st, profileId, id, 'recovered');
    } else if (was === true && st.running) {
      st.lostAt.set(feed, this.deps.now());
      this.want(st, profileId, id, this.holds.feed, () => this.feedDraft(profileId, feed));
    }
    this.refreshFeeds(st, profileId);
  }

  /** A destination's current API item (every refresh of it). */
  destination(profileId: string, item: ApiDestination): void {
    const st = this.state(profileId);
    st.destinations.set(item.id, item);
    const id = `destination.down|${item.id}`;
    // A destination that only waits for a feed that hasn't come yet gets longer: a show being set up
    // (the session started by hand, or the vertical output a few seconds behind) is not a problem yet.
    const hold = item.phase === 'waiting-for-feed' ? this.holds.waiting : this.holds.destination;
    if (item.down && st.running) this.want(st, profileId, id, hold, () => this.destinationDraft(profileId, item.id));
    else this.drop(st, profileId, id, 'recovered');
    this.checkStream(st, profileId);
  }

  destinationRemoved(profileId: string, destinationId: string): void {
    const st = this.profiles.get(profileId);
    if (!st) return;
    st.destinations.delete(destinationId);
    this.drop(st, profileId, `destination.down|${destinationId}`, 'removed');
    this.checkStream(st, profileId);
  }

  /** An OBS event the hub re-emitted (only changes reach it: the store drops unchanged resends). */
  obsEvent(profileId: string, appId: string, type: string, data: Record<string, unknown>): void {
    const st = this.state(profileId);
    st.obsApps.add(appId);
    switch (type) {
      case 'obs.issue.raised':
        this.obsIssueRaised(st, profileId, appId, data);
        break;
      case 'obs.issue.cleared': {
        const pid = text(data.id, NAME_MAX);
        if (pid) this.drop(st, profileId, `obs.issue|${appId}|${pid}`, 'recovered');
        break;
      }
      case 'obs.output':
        this.obsOutput(st, profileId, appId, data);
        break;
    }
  }

  /** The connected apps changed: issues of apps that left are removed, of apps gone quiet stale. */
  apps(list: readonly IssueApp[]): void {
    const byId = new Map(list.map((a) => [a.id, a]));
    for (const [profileId, st] of this.profiles) {
      const appIds = new Set<string>(st.obsApps);
      for (const o of st.open.values()) {
        const s = o.issue.subject;
        if (s.type === 'obs.output' || s.type === 'obs.source') appIds.add(s.appId);
      }
      for (const appId of appIds) {
        const app = byId.get(appId);
        // When it returns, its own next report raises whatever is still wrong (the hub drops what the
        // OBS state store remembered, so that report counts as a change): nothing is revived from memory.
        if (!app) this.forgetApp(st, profileId, appId, 'removed');
        else if (!app.online) this.forgetApp(st, profileId, appId, 'stale');
      }
    }
  }

  /** A profile was deleted. */
  forgetProfile(profileId: string): void {
    const st = this.profiles.get(profileId);
    if (!st) return;
    this.dropWhere(st, profileId, () => true, 'removed');
    this.profiles.delete(profileId);
  }

  // -------------------------------------------------------------------------
  // Drafts: what each kind says right now (null = nothing wrong)
  // -------------------------------------------------------------------------

  private feedDraft(profileId: string, feed: Feed): IssueDraft | null {
    const st = this.profiles.get(profileId);
    if (!st || !st.running || st.feeds.get(feed) !== false) return null;
    const clean = st.cleanStop.get(feed);
    const lost = st.lostAt.get(feed);
    // OBS stopped this stream on purpose, right around the moment the feed went away
    if (clean !== undefined && lost !== undefined && Math.abs(lost - clean) <= CLEAN_STOP_WINDOW_MS) return null;
    const other = FEEDS.find((f) => f !== feed && st.feeds.get(f) === true);
    const rec = [...st.reconnecting.values()].find((r) => r.feed === feed);
    // A CTD OBS app that reports on this profile is online: had OBS stopped on purpose, it would have said so
    const watched = st.obsApps.size > 0;
    let severity: IssueSeverity = 'critical';
    let message: string;
    // Relay Max: the feed may come from the Switcher or from a program on another computer.
    const max = wordsAreMax();
    if (rec) message = `${max ? VIDEO_CAP : 'OBS'} is reconnecting to Relay${rec.error ? `: ${rec.error}` : '.'}`;
    else if (other) message = max ? `The ${feed} feed stopped coming in; the ${other} feed is still live.` : `OBS stopped sending the ${feed} feed; the ${other} feed is still live.`;
    else if (watched) message = max ? 'The feed stopped coming in without its stream being stopped: check what sends it, and its network.' : 'OBS stopped sending without stopping its stream: check OBS and its network.';
    else {
      severity = 'warning';
      message = max
        ? "The feed stopped coming in. If that wasn't on purpose, check what sends it: the session ends soon unless it returns."
        : "OBS stopped sending to Relay. If that wasn't on purpose, check OBS: the session ends soon unless the feed returns.";
    }
    return {
      id: `feed.offline|${feed}`,
      kind: 'feed.offline',
      rule: null,
      severity,
      title: `${FEED_NAME[feed]} feed lost`,
      message: text(message, MESSAGE_MAX),
      subject: { type: 'feed', feed },
      onProgram: null,
      scene: null,
      src: { connection: 'core', platform: 'core' },
    };
  }

  private guestOfflineDraft(profileId: string, slot: string): IssueDraft | null {
    const st = this.profiles.get(profileId);
    const g = st?.guests.get(slot);
    if (!st || !g || g.online || !st.running) return null;
    return {
      id: `guest.feed.offline|${slot}`,
      kind: 'guest.feed.offline',
      rule: null,
      severity: 'warning',
      title: text(`Extra feed "${g.name}" lost`, TITLE_MAX) ?? 'Extra feed lost',
      message: `Nothing is being sent to this extra feed any more. ${wordsAreMax() ? `The ${SWITCHER}` : 'CTD OBS'} shows its source as lost until it is sent again.`,
      subject: { type: 'guest.feed', slot, name: g.name },
      onProgram: null,
      scene: null,
      src: { connection: 'core', platform: 'core' },
    };
  }

  private guestCodecDraft(profileId: string, slot: string): IssueDraft | null {
    const g = this.profiles.get(profileId)?.guests.get(slot);
    if (!g || !g.online || !g.problem?.blocking) return null;
    return {
      id: `guest.feed.codec|${slot}`,
      kind: 'guest.feed.codec',
      rule: null,
      severity: 'warning',
      title: text(`Extra feed "${g.name}" is ${g.problem.label}`, TITLE_MAX) ?? 'Extra feed codec',
      message: text(g.problem.message, MESSAGE_MAX),
      subject: { type: 'guest.feed', slot, name: g.name },
      onProgram: null,
      scene: null,
      src: { connection: 'core', platform: 'core' },
    };
  }

  /**
   * A destination that only waits for a feed this session lost adds nothing: feed.offline is the
   * alert for it — or, when OBS stopped on purpose, there is deliberately none. (Waiting for a feed
   * that never came is the destination's own problem and is raised.)
   */
  private coveredByFeed(st: ProfileState, item: ApiDestination): boolean {
    return item.phase === 'waiting-for-feed' && item.waitingFor.some((f) => st.lostAt.has(f));
  }

  private destinationDraft(profileId: string, destinationId: string): IssueDraft | null {
    const st = this.profiles.get(profileId);
    const item = st?.destinations.get(destinationId);
    if (!st || !item || !item.down || !st.running) return null;
    const id = `destination.down|${item.id}`;
    if (!st.open.has(id) && this.coveredByFeed(st, item)) return null;
    return {
      id,
      kind: 'destination.down',
      rule: null,
      severity: item.phase === 'error' ? 'critical' : 'warning',
      title: text(`${item.name} is down`, TITLE_MAX) ?? 'A destination is down',
      message: text(item.message, MESSAGE_MAX),
      subject: { type: 'destination', destinationId: item.id, platform: item.platform, name: item.name },
      onProgram: null,
      scene: null,
      src: { connection: item.id, platform: item.platform },
    };
  }

  /** Counted destinations: enabled and not skipped (test mode marks skipped ones disabled). */
  private counted(st: ProfileState): ApiDestination[] {
    return [...st.destinations.values()].filter((d) => d.enabled && d.phase !== 'disabled');
  }

  private checkStream(st: ProfileState, profileId: string): void {
    const counted = this.counted(st);
    if (st.running && counted.length > 0 && counted.every((d) => d.down)) this.want(st, profileId, 'stream.down', this.holds.stream, () => this.streamDraft(profileId));
    else this.drop(st, profileId, 'stream.down', 'recovered');
  }

  private streamDraft(profileId: string): IssueDraft | null {
    const st = this.profiles.get(profileId);
    if (!st || !st.running) return null;
    const counted = this.counted(st);
    if (counted.length === 0 || !counted.every((d) => d.down)) return null;
    // Every one only waits for a feed: a lost feed has its own alert (or OBS stopped on purpose), and a feed
    // that hasn't come yet is a show being set up. "Down on every platform" is for platforms failing.
    if (!st.open.has('stream.down') && counted.every((d) => d.phase === 'waiting-for-feed')) return null;
    const only = counted.length === 1 ? counted[0] : undefined;
    return {
      id: 'stream.down',
      kind: 'stream.down',
      rule: null,
      severity: 'critical',
      title: 'Stream down on every platform',
      message: text(only ? `${only.name} is the only destination and it is down.` : `None of the ${counted.length} destinations is reaching its platform.`, MESSAGE_MAX),
      subject: { type: 'stream' },
      onProgram: null,
      scene: null,
      src: { connection: 'core', platform: 'core' },
    };
  }

  private outputDraft(profileId: string, id: string): IssueDraft | null {
    const st = this.profiles.get(profileId);
    const rec = st?.reconnecting.get(id);
    if (!st || !rec) return null;
    // OBS streams this to Relay, Relay is live and lost that feed: feed.offline already tells it (and says
    // "reconnecting"). A feed that never came this session raises no feed.offline, so the output is the alert.
    if (!st.open.has(id) && rec.feed && st.running && st.feeds.get(rec.feed) !== true && (this.hasIssue(st, `feed.offline|${rec.feed}`) || st.lostAt.has(rec.feed))) return null;
    const name = wordsAreMax() ? VIDEO_CAP : 'OBS';
    return {
      id,
      kind: 'obs.output.down',
      rule: null,
      severity: 'warning',
      title: text(rec.feed ? `${name} ${rec.feed} stream reconnecting` : `${name} output "${rec.output}" reconnecting`, TITLE_MAX) ?? `${name} output reconnecting`,
      message: rec.error,
      subject: { type: 'obs.output', appId: rec.appId, output: rec.output, canvas: rec.feed },
      onProgram: null,
      scene: null,
      src: { connection: rec.appId, platform: 'obs' },
    };
  }

  // -------------------------------------------------------------------------
  // OBS
  // -------------------------------------------------------------------------

  private obsIssueRaised(st: ProfileState, profileId: string, appId: string, data: Record<string, unknown>): void {
    const pid = text(data.id, NAME_MAX);
    if (!pid) return;
    const id = `obs.issue|${appId}|${pid}`;
    // A plugin gone wrong (or a hostile token) can't fill memory or GET /status: new ids beyond the cap are dropped.
    if (!this.hasIssue(st, id) && this.countFor(st, `obs.issue|${appId}|`) >= MAX_OBS_ISSUES_PER_APP) return;
    const rule = text(data.rule, 64) ?? pid.split('|')[0] ?? null;
    const path = text(data.path, 200);
    const source = text(data.source, TITLE_MAX) ?? path ?? pid.split('|').slice(1).join('|');
    // The plugin's own start time, unless it is from the future or implausibly old (a wrong clock).
    const now = this.deps.now();
    const firstSeen = typeof data.firstSeen === 'number' && Number.isFinite(data.firstSeen) && data.firstSeen <= now + FIRST_SEEN_AHEAD_MS && data.firstSeen >= now - FIRST_SEEN_MAX_AGE_MS ? data.firstSeen : undefined;
    const onProgram = typeof data.onProgram === 'boolean' ? data.onProgram : null;
    const unnamed = wordsAreMax() ? 'Problem in the picture' : 'OBS issue';
    const draft: IssueDraft = {
      id,
      kind: 'obs.issue',
      rule,
      severity: severityOf(data.severity),
      title: text(data.title, TITLE_MAX) ?? text(source ? `${rule}: ${source}` : (rule ?? unnamed), TITLE_MAX) ?? unnamed,
      message: text(data.cause, MESSAGE_MAX),
      subject: { type: 'obs.source', appId, source, path },
      onProgram,
      scene: onProgram ? text(data.scene, TITLE_MAX) : null,
      src: { connection: appId, platform: 'obs' },
      ...(firstSeen !== undefined ? { firstSeen } : {}),
    };
    this.want(st, profileId, draft.id, 0, () => draft);
  }

  private obsOutput(st: ProfileState, profileId: string, appId: string, data: Record<string, unknown>): void {
    const output = text(data.output, TITLE_MAX);
    if (!output) return;
    const id = `obs.output.down|${appId}|${output}`;
    const feed = outputFeed(data);
    const state = typeof data.state === 'string' ? data.state : '';
    const error = text(data.error, MESSAGE_MAX);
    const previous = st.outputs.get(id);
    if (previous !== undefined || this.countFor(st, `obs.output.down|${appId}|`, st.outputs.keys()) < MAX_OBS_ISSUES_PER_APP) st.outputs.set(id, state);
    if (state === 'reconnecting') {
      if (st.reconnecting.has(id) || this.countFor(st, `obs.output.down|${appId}|`, st.reconnecting.keys()) < MAX_OBS_ISSUES_PER_APP) {
        st.reconnecting.set(id, { appId, output, feed, error });
        this.want(st, profileId, id, this.holds.output, () => this.outputDraft(profileId, id));
      }
    } else {
      st.reconnecting.delete(id);
      // A clean stop: this output was live and now reports stopped, without an error. Not any "stopped"
      // (an OBS started again after a crash reports its idle outputs as stopped too).
      if (feed && state === 'stopped' && !error && (previous === 'live' || previous === 'starting')) {
        const now = this.deps.now();
        st.cleanStop.set(feed, now);
        // Reported after the feed went away: still on purpose, if it is about that same moment.
        const lost = st.lostAt.get(feed);
        if (lost !== undefined && now - lost <= CLEAN_STOP_WINDOW_MS) this.drop(st, profileId, `feed.offline|${feed}`, 'ended');
      }
      if (state === 'live' || state === 'stopped') this.drop(st, profileId, id, state === 'live' ? 'recovered' : 'ended');
    }
    this.refreshFeeds(st, profileId);
  }

  /** Clear an app's OBS issues (it left or went quiet); true if it had any open or pending. */
  private forgetApp(st: ProfileState, profileId: string, appId: string, resolution: 'stale' | 'removed'): boolean {
    st.obsApps.delete(appId);
    for (const [id, r] of st.reconnecting) if (r.appId === appId) st.reconnecting.delete(id);
    for (const id of [...st.outputs.keys()]) if (id.startsWith(`obs.output.down|${appId}|`)) st.outputs.delete(id);
    this.deps.obsAppForgotten?.(profileId, appId, resolution);
    const prefixes = [`obs.issue|${appId}|`, `obs.output.down|${appId}|`];
    const mine = (id: string) => prefixes.some((p) => id.startsWith(p));
    let had = false;
    for (const [id, p] of [...st.pending]) {
      if (!mine(id)) continue;
      clearTimeout(p.timer);
      st.pending.delete(id);
      had = true;
    }
    for (const id of [...st.open.keys()]) {
      if (!mine(id)) continue;
      this.drop(st, profileId, id, resolution);
      had = true;
    }
    this.refreshFeeds(st, profileId);
    return had;
  }

  // -------------------------------------------------------------------------
  // Core: want / drop
  // -------------------------------------------------------------------------

  private state(profileId: string): ProfileState {
    let st = this.profiles.get(profileId);
    if (!st) {
      st = {
        running: false,
        feeds: new Map(),
        lostAt: new Map(),
        destinations: new Map(),
        cleanStop: new Map(),
        reconnecting: new Map(),
        outputs: new Map(),
        obsApps: new Set(),
        open: new Map(),
        pending: new Map(),
        guests: new Map(),
      };
      this.profiles.set(profileId, st);
      this.refreshStudio(st, profileId); // a profile made while the Studio is down has the issue too
      this.refreshRecording(st, profileId); // and so with a recording that is stuck
    }
    return st;
  }

  private hasIssue(st: ProfileState, id: string): boolean {
    return st.open.has(id) || st.pending.has(id);
  }

  /** How many ids start with `prefix`: among the open and pending issues, or among `keys`. */
  private countFor(st: ProfileState, prefix: string, keys?: Iterable<string>): number {
    let n = 0;
    for (const id of keys ?? [...st.open.keys(), ...st.pending.keys()]) if (id.startsWith(prefix)) n++;
    return n;
  }

  /** Feed issues' text depends on the other feed and on OBS's reports: re-evaluate the open/pending ones. */
  private refreshFeeds(st: ProfileState, profileId: string): void {
    for (const feed of FEEDS) {
      const id = `feed.offline|${feed}`;
      if (this.hasIssue(st, id)) this.want(st, profileId, id, this.holds.feed, () => this.feedDraft(profileId, feed));
    }
  }

  /**
   * The condition holds: raise `id` once it has held `holdMs` (compute() re-checks at that moment;
   * null = it went away). An open issue is updated at once when compute() says something else.
   */
  private want(st: ProfileState, profileId: string, id: string, holdMs: number, compute: () => IssueDraft | null): void {
    if (this.closed) return;
    const open = st.open.get(id);
    if (open) {
      const draft = compute();
      if (draft && !sameContent(open.issue, draft)) this.update(profileId, open, draft);
      return;
    }
    const pending = st.pending.get(id);
    if (pending) {
      pending.compute = compute; // keep the original hold
      return;
    }
    if (holdMs <= 0) {
      const draft = compute();
      if (draft) this.raise(st, profileId, draft);
      return;
    }
    const timer = setTimeout(() => {
      this.deps.run(() => {
        const p = st.pending.get(id);
        if (!p || p.timer !== timer) return;
        st.pending.delete(id);
        if (this.profiles.get(profileId) !== st) return; // profile deleted meanwhile
        const draft = p.compute();
        if (draft) this.raise(st, profileId, draft);
      });
    }, holdMs);
    timer.unref?.();
    st.pending.set(id, { timer, compute });
  }

  private raise(st: ProfileState, profileId: string, draft: IssueDraft): void {
    const now = this.deps.now();
    const { src, firstSeen, ...fields } = draft;
    const issue: ApiIssue = { ...fields, firstSeen: firstSeen ?? now, updatedAt: now };
    st.open.set(issue.id, { issue, src });
    this.deps.raised(profileId, src, { ...issue, update: false });
  }

  private update(profileId: string, open: OpenIssue, draft: IssueDraft): void {
    const { src, firstSeen: _f, ...fields } = draft;
    const issue: ApiIssue = { ...fields, firstSeen: open.issue.firstSeen, updatedAt: this.deps.now() };
    open.issue = issue;
    open.src = src;
    this.deps.raised(profileId, src, { ...issue, update: true });
  }

  private drop(st: ProfileState, profileId: string, id: string, resolution: IssueResolution): void {
    const pending = st.pending.get(id);
    if (pending) {
      clearTimeout(pending.timer);
      st.pending.delete(id);
    }
    const open = st.open.get(id);
    if (!open) return;
    st.open.delete(id);
    const { issue } = open;
    this.deps.cleared(profileId, open.src, {
      id: issue.id,
      kind: issue.kind,
      rule: issue.rule,
      subject: issue.subject,
      title: issue.title,
      firstSeen: issue.firstSeen,
      durationMs: Math.max(0, this.deps.now() - issue.firstSeen),
      resolution,
    });
  }

  private dropWhere(st: ProfileState, profileId: string, match: (issue: Pick<ApiIssue, 'id' | 'subject'>) => boolean, resolution: IssueResolution): void {
    for (const [id, p] of [...st.pending]) {
      const subject = this.pendingSubject(id);
      if (subject && !match({ id, subject })) continue;
      clearTimeout(p.timer);
      st.pending.delete(id);
    }
    for (const o of [...st.open.values()]) if (match(o.issue)) this.drop(st, profileId, o.issue.id, resolution);
  }

  /** The subject type a pending id will have (from its kind prefix); null = unknown, match it. */
  private pendingSubject(id: string): ApiIssueSubject | null {
    const kind = id.split('|')[0];
    switch (kind) {
      case 'feed.offline':
        return { type: 'feed', feed: (id.split('|')[1] as Feed) ?? 'landscape' };
      case 'destination.down':
        return { type: 'destination', destinationId: id.slice('destination.down|'.length), platform: 'custom', name: '' };
      case 'stream.down':
        return { type: 'stream' };
      case 'obs.output.down':
        return { type: 'obs.output', appId: id.split('|')[1] ?? '', output: '', canvas: null };
      case 'obs.issue':
        return { type: 'obs.source', appId: id.split('|')[1] ?? '', source: '', path: null };
      case 'guest.feed.offline':
      case 'guest.feed.codec':
        return { type: 'guest.feed', slot: id.split('|')[1] ?? '', name: '' };
      case 'studio.down':
        return { type: 'studio' };
      case 'record.stuck':
        return { type: 'recording' };
      default:
        return null;
    }
  }
}
