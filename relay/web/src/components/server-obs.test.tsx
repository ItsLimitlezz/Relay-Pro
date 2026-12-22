// Relay Max: CTD OBS on this server — dashboard card, Settings → OBS card, "CTD OBS" nav item,
// helpers. The status is GET /api/system/obs (R1, server/src/studio/obs.ts). In a browser, against
// Relay's real app: server/src/http/routes/server-obs.ui.test.ts.

import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AUTO_GO_LIVE_CONFIRM_MEANING, NO_GPU_BOTH_FORMATS_WARNING, NO_GPU_SUPPORTED_SETUP, type ServerObsHealth, type ServerObsStatus } from '@shared/server-obs';
import type { SessionStatus } from '@shared/types';
import { ApiRequestError } from '../api';
import { AutoGoLiveConfirm, FeedCard, FeedSource, type FeedSourceProps } from '../pages/DashboardPage';
import { VideoStateCard } from '../pages/settings/VideoTab';
import {
  atStake,
  profileWords,
  sendingOutputs,
  feedHint,
  feedSource,
  autoGoLiveHelp,
  autoGoLiveNote,
  createServerObsStore,
  FED_PROFILE_STORAGE_KEY,
  fedByServerObs,
  formatCount,
  formatCpu,
  formatFps,
  outputBadge,
  rememberedFedProfile,
  rememberFedProfile,
  restartQuestion,
  SERVER_OBS_POLL_MS,
  SERVER_OBS_STALE_MS,
  serverObsAlert,
  restartsValue,
  serverObsHealth,
  SOFTWARE_RENDERING_TEXT,
  bothFormatsWarning,
  repeatedFrames,
  repeatedFramesText,
  repeatedFramesValue,
  supportedSetupNote,
  softwareRenderingTitle,
  serverObsOn,
  serverObsUiState,
  serverObsWarning,
  type ServerObsSnapshot,
} from '../state/server-obs';
import { SHELL_NAV, SHELL_OBS_ROLES, shellHasObs, shellNav, shellResponse } from '@shared/shell';
import type { Role } from '@shared/types';
import { createStudioStateStore, OBS_STORAGE_KEY, STUDIO_STORAGE_KEY } from '../state/shell';
import { MainNav } from './AppShell';
import { ServerObsCardView } from './ServerObsCard';

const noop = () => undefined;
const names: Record<string, string> = { default: 'Main', p2: 'Podcast' };
const profileName = (id: string) => names[id] ?? null;

const health: ServerObsHealth = {
  ok: true,
  obs: 'running',
  outputs: { landscape: 'live', vertical: 'off' },
  fps: 59.94,
  cpu: 23.4,
  skippedFrames: 1234,
  at: '2026-12-16T00:00:05.000Z',
};

const running: ServerObsStatus = {
  enabled: true,
  forced: false,
  setting: true,
  state: 'running',
  restarts: 2,
  crashes: 1,
  problem: null,
  since: '2026-12-16T00:00:00.000Z',
  health,
  profileId: 'default',
};

const off: ServerObsStatus = { ...running, enabled: false, setting: false, state: 'disabled', restarts: 0, crashes: 0, health: null };

function st(over: Partial<ServerObsStatus> = {}): ServerObsStatus {
  return { ...running, ...over };
}
const snap = (data: ServerObsStatus | null, error: string | null = null, available = true): ServerObsSnapshot => ({ data, available, error, loading: false });

/** A minute after the fixtures' `since`: a running CTD OBS with no health report has stopped answering by then. */
const NOW = Date.parse(running.since) + 60_000;
interface ViewOpts {
  /** What the shell says (the menu's CTD OBS item): the card is there only while it says on. */
  on?: boolean;
  isAdmin?: boolean;
  autoGoLive?: boolean | null;
  landscapeFps?: number | null;
  fedStatus?: SessionStatus | null;
  profileMissing?: boolean;
  now?: number;
}
const card = (s: ServerObsSnapshot, opts: ViewOpts = {}) =>
  renderToStaticMarkup(
    <ServerObsCardView
      on={opts.on ?? true}
      snap={s}
      isAdmin={opts.isAdmin ?? true}
      profileName={profileName}
      autoGoLive={'autoGoLive' in opts ? (opts.autoGoLive ?? null) : false}
      landscapeFps={opts.landscapeFps}
      fedStatus={opts.fedStatus}
      profileMissing={opts.profileMissing}
      onRestart={noop}
      now={opts.now ?? NOW}
    />,
  );
const settings = (s: ServerObsSnapshot, opts: ViewOpts = {}) =>
  renderToStaticMarkup(
    <VideoStateCard snap={s} profileName={profileName} fedStatus={opts.fedStatus} onRestart={noop} onRetry={noop} now={opts.now ?? NOW} />,
  );

describe('dashboard card: CTD OBS on this server', () => {
  it('running: health, fps, CPU, skipped frames; no outputs list (the feed cards say where their picture comes from) and no button to open the Switcher', () => {
    const out = card(snap(st()));
    expect(out).toContain('Video');
    expect(out).toContain('Relay Max');
    expect(out).toContain('Running');
    expect(out).toContain('Restarted 2 times since Relay started; Video crashed once.');
    expect(out).toContain('2 (1 crash)'); // the Restarts row: an admin's restart counts, crashes apart
    expect(out).toContain('59.9 fps');
    expect(out).toContain('23%');
    expect(out).toContain('1,234');
    // The outputs are not listed here any more: each feed card of the profile says its source.
    expect(out).not.toContain('Outputs');
    expect(out).not.toMatch(/landscape input|vertical input|>Sending<|>Idle</);
    // No "Open" button: the menu's Switcher item is the way in.
    expect(out).not.toContain('href="/obs/"');
    expect(out).not.toMatch(/<a [^>]*>Open the Switcher/);
    expect(out).toContain('Restart video');
  });

  it('follows the profile the Switcher feeds (CTD_OBS_RELAY_PROFILE): the auto go-live line names it', () => {
    expect(card(snap(st({ profileId: 'p2' })))).toContain('Auto go-live is off for Podcast');
  });

  it('hidden while off, and when this server has no CTD OBS', () => {
    expect(card(snap(off))).toBe('');
    expect(card(snap(null, null, false))).toBe('');
    // What the shell says comes first: while it says off there is no card, whatever was read before.
    for (const s of [snap(null), snap(null, 'Network error'), snap(off), snap(st()), { data: null, available: true, error: null, loading: true }]) expect(card(s, { on: false })).toBe('');
  });

  it('on, its status not read yet: the card is there at its size and claims nothing', () => {
    const waiting = card({ data: null, available: true, error: null, loading: true });
    expect(waiting).toContain('Video');
    expect(waiting).toContain('aria-busy="true"');
    expect(waiting).toContain('>Checking<');
    expect(waiting).toContain('Checking video…');
    expect(waiting).not.toContain('href="/obs/"');
    // The same rows as the loaded card, with nothing said about them: no "Running", no "Idle", no "Sending".
    for (const row of ['Frame rate', 'CPU', 'Skipped frames', 'Restarts']) expect(waiting).toContain(row);
    expect(waiting).not.toContain('>Unknown<'); // no outputs to be unknown about
    // What is shown and read out (the room kept for the auto go-live line is neither: aria-hidden, not visible).
    const shown = (out: string) => out.replace(/<p class="[^"]*server-obs-reserve" aria-hidden="true">[^<]*<\/p>/g, '');
    expect(waiting).toContain('server-obs-reserve" aria-hidden="true"');
    for (const claim of ['Running', 'Idle', 'Sending', 'Auto go-live', 'fps']) expect(shown(waiting)).not.toContain(claim);
    // The admin's row has its place too, with nothing to press yet.
    expect(waiting).toMatch(/<button[^>]*disabled=""[^>]*>Restart video<\/button>/);
    expect(card({ data: null, available: true, error: null, loading: true }, { isAdmin: false })).not.toContain('Restart video');
    // A read that failed before anything was known says so, and that it is tried again.
    const failed = card(snap(null, 'Network error'));
    expect(failed).toContain('Couldn’t read the video status: Network error. Trying again.');
    expect(failed).not.toContain('aria-busy');
  });

  it('OBS inside CTD OBS crashed: an alert, numbers blanked, restart offered to admins only', () => {
    const crashed = st({ health: { ...health, obs: 'crashed' } });
    const out = card(snap(crashed));
    expect(out).toContain('Crashed');
    expect(out).toContain('role="alert"');
    expect(out).toContain('Video crashed');
    expect(out).not.toContain('59.9 fps');
    expect(out).toContain('Restart video');
    expect(card(snap(crashed), { isAdmin: false })).not.toContain('Restart video</span></button>');
  });

  it('can’t start: the problem as an alert', () => {
    const out = card(snap(st({ state: 'stopped', health: null, problem: 'the CTD OBS program is missing' })));
    expect(out).toContain('Can’t start');
    expect(out).toContain('role="alert"');
    expect(out).toContain('Video can’t run: the CTD OBS program is missing');
  });

  it('an admin’s stop reads Stopped (not an alert), with how to run it again', () => {
    const out = card(snap(st({ state: 'stopped', health: null, problem: 'stopped by an administrator; start video to run it again' })));
    expect(out).toContain('>Stopped<');
    expect(out).not.toContain('Can’t start');
    expect(out).not.toContain('role="alert"');
    expect(out).toContain('Stopped by an administrator. Restart video to run it again.');
  });

  it('starting and restarting say so plainly; outputs read idle', () => {
    expect(card(snap(st({ state: 'starting', health: null })))).toContain('Starting video…');
    const out = card(snap(st({ state: 'restarting', health: null })));
    expect(out).toContain('Restarting');
    expect(out).toContain('Video stopped and is starting again.');
    expect(out).not.toContain('Sending');
  });

  it('running with no health report yet', () => {
    const justUp = Date.parse(running.since) + 4000;
    const out = card(snap(st({ health: null })), { now: justUp });
    expect(out).toContain('Waiting for its first health report.');
    expect(out).toContain('>Running<');
    expect(out).not.toContain('>Idle<');
  });

  it('running, but it has stopped answering its health check: said so, as a warning, with nothing claimed about its outputs', () => {
    const out = card(snap(st({ health: null })));
    expect(out).toContain('>Not answering<');
    expect(out).toContain('Video runs but is not answering its health check, so its numbers and outputs are unknown. It may still be sending.');
    expect(out).toContain('text-warn');
    expect(out).not.toContain('role="alert"');
    expect(out).not.toContain('>Running<');
    expect(out).not.toContain('59.9 fps');
    expect(settings(snap(st({ health: null })))).toContain('>Not answering<');
  });

  it('its health check says "not OK" while it runs: a problem, in words, with its own numbers still shown', () => {
    const error = card(snap(st({ health: { ...health, ok: false, outputs: { landscape: 'live', vertical: 'error' } } })));
    expect(error).toContain('>Problem<');
    expect(error).not.toContain('>Running<');
    expect(error).toContain('Video reports a problem: the vertical output has an error. Open the Switcher to see it.');
    expect(error).toContain('text-warn');
    expect(error).toContain('59.9 fps');
    // Which output: in the sentence above, and on that feed card's source line.
    expect(feedSource('vertical', st({ health: { ...health, ok: false, outputs: { landscape: 'live', vertical: 'error' } } }), true, NOW).text).toBe('From the Switcher. Its vertical output reports an error.');
    const both = serverObsHealth(st({ health: { ...health, ok: false, outputs: { landscape: 'error', vertical: 'ERROR' } } }), NOW);
    expect(both).toBe('Video reports a problem: the landscape and vertical outputs have an error. Open the Switcher to see it.');
    // A low frame rate, or anything else its report doesn't name.
    expect(serverObsHealth(st({ health: { ...health, ok: false, fps: 4 } }), NOW)).toBe('Video reports a problem: its health check says it is not OK. Open the Switcher to see it.');
    // OBS inside it still starting, and an answer Relay couldn't read (R1: ok false, obs unknown, the rest null).
    expect(serverObsHealth(st({ health: { ...health, ok: false, obs: 'starting', outputs: { landscape: 'off', vertical: 'off' } } }), NOW)).toBe('Video is starting. Its outputs are not sending yet.');
    const unread = st({ health: { ok: false, obs: 'unknown', outputs: { landscape: null, vertical: null }, fps: null, cpu: null, skippedFrames: null, at: health.at } });
    expect(serverObsUiState(unread, NOW)).toBe('problem');
    expect(serverObsHealth(unread, NOW)).toContain('something Relay couldn’t read, so its state is unknown');
    expect([serverObsAlert(unread, NOW), serverObsWarning(unread, NOW)]).toEqual([false, true]);
    expect(settings(snap(unread))).toContain('>Problem<');
  });

  it('a configuration error (exit code 78): can’t start, with what to do, as an alert', () => {
    // R1's words (server/src/studio/obs.ts: OBS_CONFIG_PROBLEM).
    const problem = 'CTD OBS stopped with a configuration error (exit code 78) and is not restarted. Its log says which setting; fix it (the CTD_OBS_* variables on the container), then restart CTD OBS';
    const out = card(snap(st({ state: 'stopped', health: null, problem })));
    expect(out).toContain('Can’t start');
    expect(out).toContain('role="alert"');
    expect(out).toContain('Video can’t run: CTD OBS stopped with a configuration error (exit code 78) and is not restarted.');
    expect(out).toContain('then restart CTD OBS');
    expect(out).toContain('Restart video</span></button>'); // the way to try again
    expect(out).not.toContain('Sending');
  });

  it('the profile CTD OBS is told to run is not one of this server’s: said so', () => {
    const out = card(snap(st({ profileId: 'gone' })), { profileMissing: true, autoGoLive: null });
    expect(out).toContain('The Switcher is set to feed the profile “gone”, which is not a profile of this server');
    expect(out).toContain('Fix the profile named in the container’s settings, then restart video.');
    expect(out).not.toContain('CTD_OBS');
    expect(card(snap(st()))).not.toContain('not a profile of this server');
  });

  it('a failed refresh keeps the last status and says so', () => {
    expect(card(snap(st(), 'Network error'))).toContain('Couldn’t refresh: Network error. Showing the last known status.');
  });

  it('auto go-live: off is explained as the default; on is a warning', () => {
    const offOut = card(snap(st()), { autoGoLive: false });
    expect(offOut).toContain('Auto go-live is off for Main (the default for the profile the Switcher feeds)');
    expect(offOut).toContain('press Go live when you’re ready');
    // Why it is off, and how to turn it on.
    expect(offOut).toContain('Video is sent all the time, so Relay doesn’t go live by itself');
    expect(offOut).toContain('To have it go live by itself, turn on Auto go-live in the stream status card on the dashboard (Main); you are asked to confirm.');
    const onOut = card(snap(st()), { autoGoLive: true });
    expect(onOut).toContain('Auto go-live is on for Main: Relay goes live the next time video starts being sent (after video is restarted, for example). Turning it on did not start a show.');
    expect(onOut).toContain('text-warn');
    // Not known yet: nothing is said, and the line's room is kept so the card does not grow when it is.
    const unknown = card(snap(st()), { autoGoLive: null });
    expect(unknown.replace(/<p class="[^"]*server-obs-reserve" aria-hidden="true">[^<]*<\/p>/g, '')).not.toContain('Auto go-live');
    expect(unknown).toContain('server-obs-reserve" aria-hidden="true"');
    expect(offOut).not.toContain('server-obs-reserve');
  });
});

describe('Settings › Video: the state card', () => {
  it('running: the state, the profile the Switcher feeds, Restart video and the way to the Switcher; no on/off switch', () => {
    const out = settings(snap(st()));
    expect(out).toContain('Video');
    expect(out).toContain('Relay Max');
    expect(out).toContain('Running');
    expect(out).toContain('The Switcher feeds Main’s landscape and vertical inputs.');
    expect(out).toContain('Restart video');
    expect(out).toContain('href="/obs/"');
    // Relay Max runs video always: nothing here turns it off.
    expect(out).not.toContain('role="switch"');
    expect(out).not.toContain('Run video on this server');
  });

  it('off (RELAY_PRO_OBS=0, the one way): says why and the way back; nothing to press', () => {
    const out = settings(snap(off));
    expect(out).toContain('Video is switched off for this server: RELAY_PRO_OBS=0 is set in its environment.');
    expect(out).toContain('Take that setting away and start Relay Max again to have video back.');
    expect(out).not.toContain('Restart video');
    expect(out).not.toContain('role="switch"');
  });

  it('no engine on this server: the card is not there', () => {
    expect(settings(snap(null, null, false))).toBe('');
  });

  it('loading and error states', () => {
    expect(settings({ data: null, available: true, error: null, loading: true })).toContain('Loading…');
    const err = settings(snap(null, 'Network error'));
    expect(err).toContain('Couldn’t read the video status: Network error');
    expect(err).toContain('Try again');
  });

  it('never shows addresses: only the /obs/ path', () => {
    expect(settings(snap(st()))).not.toMatch(/https?:\/\//);
    expect(card(snap(st()))).not.toMatch(/https?:\/\//);
  });
});

describe('live safety: restarting while sending', () => {
  it('something is at stake only while an output is sending, and it is named', () => {
    expect(atStake(running, profileName)).toBe('It stops the landscape output feeding Main now.');
    const both = st({ health: { ...health, outputs: { landscape: true, vertical: 'active' } } });
    expect(atStake(both, profileName)).toBe('It stops the landscape output feeding Main and the vertical output feeding Main now.');
    expect(atStake(st({ health: { ...health, outputs: { landscape: false, vertical: 'inactive' } } }), profileName)).toBeNull();
    expect(atStake(st({ health: { ...health, obs: 'crashed' } }), profileName)).toBeNull();
    expect(atStake(st({ state: 'restarting', health: null }), profileName)).toBeNull();
  });

  it('restart says what it drops while sending', () => {
    expect(restartQuestion(running)).toBe('Restart video? Its outputs stop for a few seconds.');
    expect(restartQuestion(st({ health: { ...health, outputs: { landscape: 'inactive', vertical: null } } }))).toBe('Restart video now?');
  });
});

describe('"CTD OBS" nav item and helpers', () => {
  it('the menu has a "CTD OBS" item (a full-page link to /obs/) only while CTD OBS on this server is on', () => {
    const on = renderToStaticMarkup(<MainNav items={shellNav('operator', true, true)} currentPath="/" open={false} />);
    expect(on).toContain('<a href="/obs/" class="nav-link">Switcher</a>');
    // After the Studio's items.
    expect(on.indexOf('>Media<')).toBeLessThan(on.indexOf('>Switcher<'));
    expect(on.indexOf('>Switcher<')).toBeLessThan(on.indexOf('>Reports<'));
    expect(renderToStaticMarkup(<MainNav items={shellNav('admin', true, false)} currentPath="/" open={false} />)).not.toContain('Switcher');
    expect(shellNav('admin', false).map((i) => i.id)).not.toContain('obs'); // the default: off
    expect(shellNav('operator', false, true).map((i) => i.id)).toContain('obs'); // independent of the Studio
  });

  it('serverObsOn follows the effective on/off', () => {
    expect(serverObsOn(running)).toBe(true);
    expect(serverObsOn(off)).toBe(false);
    expect(serverObsOn(null)).toBe(false);
  });

  it('maps the supervisor’s states to the badge', () => {
    expect(serverObsUiState(off)).toBe('off');
    expect(serverObsUiState(running)).toBe('running');
    expect(serverObsUiState(st({ health: { ...health, obs: 'crashed' } }))).toBe('crashed');
    expect(serverObsUiState(st({ state: 'stopped' }))).toBe('stopped');
    expect(serverObsUiState(st({ state: 'restarting' }))).toBe('restarting');
  });

  it('formats unknown numbers as a dash', () => {
    expect(formatFps(null)).toBe('—');
    expect(formatCpu(Number.NaN)).toBe('—');
    expect(formatCount(undefined)).toBe('—');
    expect(formatFps(30)).toBe('30 fps');
  });

  it('output badges: sending, idle, or CTD OBS’s own word', () => {
    expect(outputBadge('active')).toEqual({ label: 'Sending', tone: 'live' });
    expect(outputBadge(true)).toEqual({ label: 'Sending', tone: 'live' });
    expect(outputBadge('inactive')).toEqual({ label: 'Idle', tone: 'neutral' });
    expect(outputBadge(false)).toEqual({ label: 'Idle', tone: 'neutral' });
    expect(outputBadge(null)).toEqual({ label: 'Idle', tone: 'neutral' });
    expect(outputBadge('reconnecting')).toEqual({ label: 'Reconnecting', tone: 'warn' });
    // CTD OBS's contract words: off, starting, live, error.
    expect(outputBadge('live')).toEqual({ label: 'Sending', tone: 'live' });
    expect(outputBadge('off')).toEqual({ label: 'Idle', tone: 'neutral' });
    expect(outputBadge('starting')).toEqual({ label: 'Starting', tone: 'warn' });
    expect(outputBadge('error')).toEqual({ label: 'Error', tone: 'danger' });
    // The supervised CTD OBS's own words: stopped by a person is not "Idle", and an output Relay gave no address is said so.
    expect(outputBadge('stopped')).toEqual({ label: 'Stopped', tone: 'neutral' });
    expect(outputBadge('unset')).toEqual({ label: 'Not set up', tone: 'warn' });
  });

  it('health lines', () => {
    expect(serverObsHealth(st({ restarts: 0, crashes: 0 }))).toBe('Running.');
    expect(serverObsHealth(st({ restarts: 1, crashes: 1 }))).toBe('Running. Restarted once since Relay started; Video crashed once.');
    // An admin pressed Restart: it reads 1, not 0, and says it was no crash.
    expect(serverObsHealth(st({ restarts: 1, crashes: 0 }))).toBe('Running. Restarted once since Relay started; no crash.');
    expect(serverObsHealth(st({ restarts: 5, crashes: 2 }))).toBe('Running. Restarted 5 times since Relay started; Video crashed 2 times.');
    // It crashed while being stopped and was started again: a crash without a restart.
    expect(serverObsHealth(st({ restarts: 0, crashes: 1 }))).toBe('Running. Video crashed once since Relay started.');
    expect(restartsValue({ restarts: 0, crashes: 1 })).toBe('0 (1 crash)');
    expect(restartsValue({ restarts: 1, crashes: 0 })).toBe('1 (0 crashes)');
    expect(restartsValue({ restarts: 4, crashes: 1 })).toBe('4 (1 crash)');
    expect(serverObsHealth(st({ state: 'stopped', problem: null }))).toBe('Video can’t run. The server log says why.');
    expect(serverObsHealth(off)).toBe('Video is switched off for this server: RELAY_PRO_OBS=0 is set in its environment. Take that setting away and start Relay Max again to have video back.');
  });

  it('a profile with no name here is "this profile" in every sentence, never its raw id', () => {
    const nameless = () => null;
    const id = 'p-7f3a9c';
    const sending = st({ profileId: id, health: { ...st().health!, outputs: { landscape: 'live', vertical: 'live' } } });
    const texts = [
      autoGoLiveNote(false, id, nameless)?.text ?? '',
      autoGoLiveNote(true, id, nameless)?.text ?? '',
      sendingOutputs(sending, nameless).join(' '),
      atStake(sending, nameless, 'live') ?? '',
      atStake(st({ profileId: id, health: null, state: 'starting' }), nameless, 'live') ?? '',
    ];
    for (const text of texts) expect(text).not.toContain(id);
    expect(texts[0]).toContain('Auto go-live is off for this profile');
    expect(texts[2]).toContain('feeding this profile');
    // A sentence that starts with it starts with a capital.
    expect(texts[4]).toBe('This profile is live, and video is what feeds it.');
    expect(profileWords('default', (i) => (i === 'default' ? 'Main' : null))).toBe('Main');
    // An empty name is no name: the sentence never loses its subject.
    expect(profileWords('default', () => '')).toBe('this profile');
    expect(profileWords('default', () => '   ')).toBe('this profile');
    expect(autoGoLiveNote(false, id, () => '')?.text).toContain('off for this profile');
    expect(atStake(st({ profileId: id, health: null, state: 'starting' }), () => '', 'live')).toBe('This profile is live, and video is what feeds it.');
    expect(autoGoLiveNote(null, 'default', profileName)).toBeNull();
  });
});

describe('live safety: what is at stake when CTD OBS is turned off or restarted', () => {
  it('the profile it feeds is live or going live: asked, whatever its outputs report', () => {
    const idle = st({ health: { ...health, outputs: { landscape: 'off', vertical: 'off' } } });
    expect(atStake(idle, profileName)).toBeNull();
    expect(atStake(idle, profileName, 'offline')).toBeNull();
    expect(atStake(idle, profileName, 'stopping')).toBeNull();
    for (const live of ['live', 'starting'] as const) {
      expect(atStake(idle, profileName, live)).toBe('Main is live, and video is what feeds it.');
      expect(restartQuestion(idle, live)).toBe('Restart video? The live show loses its picture until it is back, and ends on every platform if that takes more than 15 seconds.');
    }
    expect(atStake(running, profileName, 'live')).toBe('It stops the landscape output feeding Main now, and Main is live.');
    expect(atStake(st({ state: 'starting', health: null }), profileName, 'live')).toBe('Main is live, and video is what feeds it.');
    // Not running at all: there is nothing of its own to take off air.
    expect(atStake(st({ state: 'stopped', health: null, problem: 'x' }), profileName, 'live')).toBeNull();
  });

  it('it runs but gives no report: it may be sending, so it is asked', () => {
    const silent = st({ health: null });
    expect(atStake(silent, profileName)).toBe('Video is not answering its health check, so it may be sending now.');
    expect(restartQuestion(silent)).toBe('Restart video? Its outputs stop for a few seconds.');
  });

  it('a report that says "not OK" with an output still sending is still something to ask about', () => {
    const half = st({ health: { ...health, ok: false, outputs: { landscape: 'live', vertical: 'error' } } });
    expect(atStake(half, profileName)).toBe('It stops the landscape output feeding Main now.');
  });
});

describe('auto go-live for the profile CTD OBS feeds: the dashboard’s switch', () => {
  it('for every other profile, and with CTD OBS off, the help is the words it always had', () => {
    expect(autoGoLiveHelp(false, true)).toBe('Start automatically when OBS starts streaming');
    expect(autoGoLiveHelp(false, false)).toBe('Start automatically when OBS starts streaming');
    expect(fedByServerObs(null, 'default')).toBe(false);
    expect(fedByServerObs(off, 'default')).toBe(false); // off: its profileId is only where it would send
    expect(fedByServerObs(running, 'p2')).toBe(false);
    expect(fedByServerObs(running, 'default')).toBe(true);
    expect(fedByServerObs(st({ profileId: 'p2' }), 'p2')).toBe(true);
  });

  it('which profile it feeds is remembered in this browser for the first paint, and forgotten when it is off', () => {
    const data = new Map<string, string>();
    const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) };
    expect(rememberedFedProfile(storage)).toBeNull();
    rememberFedProfile(st({ profileId: 'p2' }), storage);
    expect([rememberedFedProfile(storage), data.get(FED_PROFILE_STORAGE_KEY)]).toEqual(['p2', 'p2']);
    rememberFedProfile(off, storage); // off: its profileId is only where it would send
    expect(rememberedFedProfile(storage)).toBeNull();
    rememberFedProfile(running, storage);
    rememberFedProfile(null, storage); // no CTD OBS on this server
    expect(data.size).toBe(0);
    const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); }, removeItem: () => { throw new Error('blocked'); } };
    expect(() => rememberFedProfile(running, blocked)).not.toThrow();
    expect(rememberedFedProfile(blocked)).toBeNull();
    expect(rememberedFedProfile(null)).toBeNull();
  });

  it('for that profile it says why it is off, and what on means', () => {
    expect(autoGoLiveHelp(true, false)).toBe('Off because the Switcher feeds this profile and video is sent all the time. Turn it on to go live the next time video starts being sent; turning it on never starts a show by itself');
    // On while CTD OBS is sending: the switch says that nothing starts now.
    expect(autoGoLiveHelp(true, true, true)).toBe('On. Video is being sent now, so nothing starts: the show goes live the next time video starts being sent');
    expect(autoGoLiveHelp(true, true)).toBe('On: the show goes live the next time video starts being sent');
  });

  it('turning it on asks first, saying what it means; Cancel has the focus', () => {
    const out = renderToStaticMarkup(<AutoGoLiveConfirm name="Main" busy={false} onConfirm={noop} onCancel={noop} />);
    expect(out).toContain('role="alertdialog"');
    expect(out).toMatch(/aria-labelledby="[^"]+" aria-describedby="[^"]+"/);
    expect(out).toContain('<strong>Turn on auto go-live for Main?</strong>');
    expect(out).toContain(AUTO_GO_LIVE_CONFIRM_MEANING.replace(/'/g, '&#x27;'));
    expect(AUTO_GO_LIVE_CONFIRM_MEANING).toMatch(/goes live to every enabled destination the next time video starts being sent.*never starts a show by itself/);
    expect(out).toContain('>Turn on auto go-live</button>');
    expect(out).toMatch(/<button[^>]*autofocus=""[^>]*>(<[^>]+>)*Cancel/i);
    expect(out).not.toMatch(/<button[^>]*autofocus=""[^>]*>(<[^>]+>)*Turn on/i);
  });

  it('the Video card says where auto go-live is turned on, and what turning it on did not do', () => {
    expect(card(snap(st()))).toContain('To have it go live by itself, turn on Auto go-live in the stream status card on the dashboard (Main)');
    expect(card(snap(st()), { autoGoLive: true })).toContain('Auto go-live is on for Main: Relay goes live the next time video starts being sent (after video is restarted, for example). Turning it on did not start a show.');
  });
});

// ---------------------------------------------------------------------------
// What it asks the server, and when (state/server-obs.ts, state/shell.ts)
// ---------------------------------------------------------------------------

/** The status store with a clock, an interval and a tab the test moves by hand. */
function rig(answers: (() => Promise<ServerObsStatus>)[] | (() => Promise<ServerObsStatus>)) {
  let calls = 0;
  const fetch = () => {
    const next = Array.isArray(answers) ? answers[Math.min(calls, answers.length - 1)]! : answers;
    calls += 1;
    return next();
  };
  let tick: (() => void) | null = null;
  let shown: (() => void) | null = null;
  const state = { visible: true, now: 1_000_000, intervals: 0, cleared: 0, stoppedShown: 0 };
  const enabled: boolean[] = [];
  const store = createServerObsStore({
    fetch,
    onEnabled: (e) => enabled.push(e),
    interval: {
      set: (fn, ms) => {
        expect(ms).toBe(SERVER_OBS_POLL_MS);
        tick = fn;
        state.intervals += 1;
        return state.intervals;
      },
      clear: () => {
        tick = null;
        state.cleared += 1;
      },
    },
    visible: () => state.visible,
    onShown: (fn) => {
      shown = fn;
      return () => {
        shown = null;
        state.stoppedShown += 1;
      };
    },
    now: () => state.now,
  });
  const settle = () => new Promise<void>((r) => setTimeout(r, 0));
  return {
    store,
    state,
    enabled,
    calls: () => calls,
    /** Five seconds pass. */
    async pass(times = 1) {
      for (let i = 0; i < times; i++) {
        state.now += SERVER_OBS_POLL_MS;
        (tick as (() => void) | null)?.();
        await settle();
      }
    },
    async show() {
      state.visible = true;
      (shown as (() => void) | null)?.();
      await settle();
    },
    ticking: () => tick !== null,
    settle,
  };
}
const notFound = async (): Promise<ServerObsStatus> => {
  throw new ApiRequestError(404, 'This server has no video engine', 'not_found');
};

describe('what the status costs: asked only while something shows it, and only while there is something to follow', () => {
  it('nothing on screen shows it: nothing is asked, no timer runs', async () => {
    const r = rig(async () => running);
    await r.pass(5);
    expect(r.calls()).toBe(0);
    expect(r.ticking()).toBe(false);
    expect(r.store.get()).toEqual({ data: null, available: true, error: null, loading: true });
  });

  it('CTD OBS off: the one read that asks, and no more however long the page stays open or however often the tab is shown', async () => {
    const r = rig(async () => off);
    const stop = r.store.subscribe(noop);
    await r.settle();
    expect(r.calls()).toBe(1);
    expect(r.store.get()).toMatchObject({ data: off, loading: false });
    await r.pass(24); // two minutes
    await r.show();
    await r.pass(3);
    expect(r.calls()).toBe(1);
    expect(r.enabled).toEqual([false]);
    stop();
    expect(r.ticking()).toBe(false);
  });

  it('no CTD OBS on this server (404): the same, and the section is not available', async () => {
    const r = rig(notFound);
    r.store.subscribe(noop);
    await r.settle();
    await r.pass(6);
    await r.show();
    expect(r.calls()).toBe(1);
    expect(r.store.get()).toEqual({ data: null, available: false, error: null, loading: false });
    expect(r.enabled).toEqual([false]);
  });

  it('CTD OBS on: read every 5 s; not while the tab is hidden; at once when it is shown again; not once nothing shows it', async () => {
    const r = rig(async () => ({ ...running }));
    const stopA = r.store.subscribe(() => undefined);
    const stopB = r.store.subscribe(() => undefined); // the card and the stream status card share one read
    await r.settle();
    expect(r.calls()).toBe(1);
    expect(r.state.intervals).toBe(1);
    await r.pass(3);
    expect(r.calls()).toBe(4);

    r.state.visible = false;
    await r.pass(12);
    expect(r.calls()).toBe(4);
    await r.show();
    expect(r.calls()).toBe(5);
    await r.pass();
    expect(r.calls()).toBe(6);

    // Another page, or signed out (the pages that show it are gone): the timer is gone with them.
    stopA();
    expect(r.ticking()).toBe(true);
    stopB();
    expect(r.ticking()).toBe(false);
    expect([r.state.cleared, r.state.stoppedShown]).toEqual([1, 1]);
    await r.pass(6);
    await r.show();
    expect(r.calls()).toBe(6);
  });

  it('switched off while it is being read: the menu and the dashboard are told, and the reads stop', async () => {
    const r = rig([async () => running, async () => running, async () => off]);
    r.store.subscribe(noop);
    await r.settle();
    await r.pass(2);
    expect(r.enabled).toEqual([true, true, false]);
    await r.pass(6);
    expect(r.calls()).toBe(3);
    // Switched on from this page (the answer of the PUT): told at once, and followed again.
    r.store.set(running);
    expect(r.enabled.at(-1)).toBe(true);
    await r.pass();
    expect(r.calls()).toBe(4);
  });

  it('a read that fails keeps what was known, says so, and is tried again', async () => {
    const fail = async (): Promise<ServerObsStatus> => {
      throw new ApiRequestError(0, 'Could not reach the server', 'network');
    };
    const r = rig([async () => running, fail, async () => running]);
    r.store.subscribe(noop);
    await r.settle();
    await r.pass();
    expect(r.store.get()).toMatchObject({ data: running, error: 'Could not reach the server', available: true });
    await r.pass();
    expect(r.store.get()).toMatchObject({ data: running, error: null });
  });

  it('back on screen after a while: what was read then is not shown as the present', async () => {
    const r = rig(async () => running);
    const stop = r.store.subscribe(noop);
    await r.settle();
    stop();
    r.state.now += SERVER_OBS_STALE_MS + 1;
    r.store.subscribe(noop);
    // Before the new answer: no old "Running" on the card.
    expect(r.store.get()).toMatchObject({ data: null, loading: true });
    await r.settle();
    expect(r.store.get()).toMatchObject({ data: running, loading: false });
    // Soon after (another page and back within the 15 s): the last status is shown until the new one is there.
    const again = rig(async () => running);
    const stop2 = again.store.subscribe(noop);
    await again.settle();
    stop2();
    again.state.now += 2000;
    again.store.subscribe(noop);
    expect(again.store.get().data).toBe(running);
  });

  it('another person signs in: nothing of the one before is shown', async () => {
    const r = rig(async () => running);
    r.store.forUser('u1');
    const stop = r.store.subscribe(noop);
    await r.settle();
    expect(r.calls()).toBe(1); // the first person's sign-in asks once, not twice
    stop();
    r.store.forUser('u1');
    expect(r.store.get().data).toBe(running);
    r.store.forUser('u2');
    expect(r.store.get()).toEqual({ data: null, available: true, error: null, loading: true });
    expect(r.calls()).toBe(1);
  });
});

describe('whether CTD OBS is on comes with the shell’s answer (no request of its own)', () => {
  const memory = (initial: Record<string, string> = {}) => {
    const data = new Map(Object.entries(initial));
    return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data };
  };
  const answer = (role: Role, studio: boolean, obs: boolean) => shellResponse({ username: 'alex', role }, studio, undefined, obs, 'max');

  it('the answer with CTD OBS off is what it was before: no CTD OBS item, no new field', () => {
    for (const role of ['admin', 'operator'] as const) {
      for (const studio of [true, false]) {
        expect(answer(role, studio, false)).toEqual(shellResponse({ username: 'alex', role }, studio, undefined, false, 'max'));
        // Relay Pro has no CTD OBS: the answer is the same whatever is asked for, and it is Relay Pro's.
        const pro = shellResponse({ username: 'alex', role }, studio, undefined, true);
        expect(pro).toEqual(shellResponse({ username: 'alex', role }, studio));
        expect(shellHasObs(pro)).toBe(false);
        expect([pro.brand, pro.edition]).toEqual(['Relay Pro', 'pro']);
        expect([answer(role, studio, true).brand, answer(role, studio, true).edition]).toEqual(['Relay Max', 'max']);
        expect(shellHasObs(answer(role, studio, false))).toBe(false);
        expect(shellHasObs(answer(role, studio, true))).toBe(true);
      }
    }
    expect(Object.keys(answer('admin', true, true)).sort()).toEqual(Object.keys(answer('admin', true, false)).sort());
    expect(shellHasObs(null)).toBe(false);
    expect(shellHasObs({})).toBe(false);
  });

  it('one answer sets the Studio and CTD OBS together: the menu is drawn once, complete', async () => {
    let answerNow: (r: ReturnType<typeof answer>) => void = noop;
    const storage = memory();
    const store = createStudioStateStore(() => new Promise((resolve) => (answerNow = resolve)), storage);
    let changes = 0;
    store.subscribe(() => changes++);
    expect([store.state(), store.obs()]).toEqual([{ enabled: false, known: false }, false]);
    const loading = store.load('u1');
    answerNow(answer('operator', true, true));
    await loading;
    expect([store.state(), store.obs()]).toEqual([{ enabled: true, known: true }, true]);
    expect(changes).toBe(1);
    expect([storage.data.get(STUDIO_STORAGE_KEY), storage.data.get(OBS_STORAGE_KEY)]).toEqual(['1', '1']);
  });

  it('remembered in this browser: the item is there as soon as a page loads, and gone when the answer says off', async () => {
    const storage = memory({ [STUDIO_STORAGE_KEY]: '1', [OBS_STORAGE_KEY]: '1' });
    const store = createStudioStateStore(async () => answer('admin', true, false), storage);
    expect([store.state(), store.obs()]).toEqual([{ enabled: true, known: true }, true]);
    let changes = 0;
    store.subscribe(() => changes++);
    await store.load('u1');
    expect(store.obs()).toBe(false);
    expect(changes).toBe(1);
    expect(storage.data.get(OBS_STORAGE_KEY)).toBe('0');
    // Nothing remembered, junk, blocked storage: off.
    expect(createStudioStateStore(async () => answer('admin', true, true), memory({ [OBS_STORAGE_KEY]: 'yes' })).obs()).toBe(false);
    expect(createStudioStateStore(async () => answer('admin', true, true), null).obs()).toBe(false);
  });

  it('this page switched it (Settings), or read that it changed: the menu follows at once, and it is remembered', () => {
    const storage = memory({ [STUDIO_STORAGE_KEY]: '0' });
    const store = createStudioStateStore(async () => answer('admin', false, false), storage);
    let changes = 0;
    store.subscribe(() => changes++);
    const before = store.state();
    store.setObs(true);
    expect([store.obs(), changes, storage.data.get(OBS_STORAGE_KEY)]).toEqual([true, 1, '1']);
    expect(store.state()).toBe(before); // the Studio's part is the same object: nothing of it is drawn again
    store.setObs(true);
    expect(changes).toBe(1);
    store.setObs(false);
    expect([store.obs(), changes, storage.data.get(OBS_STORAGE_KEY)]).toEqual([false, 2, '0']);
  });
});

describe('one menu: the CTD OBS item', () => {
  it('is defined once, in the shared menu: after Media, before the set-up pages, labelled "Switcher", a page load to /obs/', () => {
    const ids = SHELL_NAV.map((i) => i.id);
    expect(ids.indexOf('obs')).toBe(ids.indexOf('media') + 1);
    expect(ids.indexOf('destinations')).toBe(ids.indexOf('obs') + 1);
    expect(SHELL_NAV.filter((i) => i.obs)).toEqual([{ id: 'obs', label: 'Switcher', href: '/obs/', adminOnly: false, studio: false, obs: true }]);
    // Both halves get the same item: Relay's web UI from shellNav, the Studio from GET /api/pro/shell.
    for (const role of ['admin', 'operator'] as const) {
      const item = { id: 'obs', label: 'Switcher', href: '/obs/' };
      expect(shellNav(role, true, true)).toContainEqual(item);
      expect(shellResponse({ username: 'alex', role }, true, undefined, true, 'max').nav).toEqual(shellNav(role, true, true));
      expect(shellNav(role, true, false).map((i) => i.id)).not.toContain('obs');
      expect(shellNav(role, false, true).map((i) => i.id)).toContain('obs'); // with the Studio off too
    }
  });

  it('only for those its proxy lets in: admins and operators', () => {
    expect(SHELL_OBS_ROLES).toEqual(['admin', 'operator']);
    // A role Relay may get later (the proxy answers it 403): no item for a page it can't open.
    expect(shellNav('viewer' as Role, true, true).map((i) => i.id)).not.toContain('obs');
    expect(shellHasObs(shellResponse({ username: 'v', role: 'viewer' as Role }, true, undefined, true, 'max'))).toBe(false);
  });

  it('with CTD OBS off the menu is the one it was: the same items, in the same order, for both roles', () => {
    for (const role of ['admin', 'operator'] as const) {
      for (const studio of [true, false]) {
        const menu = renderToStaticMarkup(<MainNav items={shellNav(role, studio, false)} currentPath="/" open={false} />);
        expect(menu).toBe(renderToStaticMarkup(<MainNav items={shellNav(role, studio)} currentPath="/" open={false} />));
        expect(menu).not.toContain('Switcher');
        expect(menu).not.toContain('/obs');
      }
    }
  });
});

describe('the input cards of the profile the Switcher feeds: where each picture comes from', () => {
  const src = (feed: 'landscape' | 'vertical', status: ServerObsStatus | null = running, linked = true) => feedSource(feed, status, linked, NOW);
  const line = (o: Partial<FeedSourceProps> = {}, feed: 'landscape' | 'vertical' = 'landscape') =>
    renderToStaticMarkup(<FeedSource feed={feed} source={{ ui: src(feed), isAdmin: true, live: false, busy: false, onRelink: noop, ...o }} />);

  it('"From the Switcher." on both cards; nothing to link, nothing to press', () => {
    expect(src('landscape')).toEqual({ text: 'From the Switcher.', tone: 'muted', unlinked: false, waiting: 'Waiting for the picture from the Switcher.' });
    expect(src('vertical')).toEqual({ text: 'From the Switcher.', tone: 'muted', unlinked: false, waiting: 'Waiting for the vertical picture from the Switcher.' });
    // Before the status is read, and while video is not running: the same, it claims nothing more.
    expect(src('landscape', null).text).toBe('From the Switcher.');
    expect(src('vertical', st({ state: 'restarting', health: null })).text).toBe('From the Switcher.');
    const out = line();
    expect(out).toContain('data-testid="feed-from-landscape"');
    expect(out).toContain('From the Switcher.');
    expect(out).not.toContain('<button');
    expect(out).not.toMatch(/[Uu]nlink|Linked|stream key/);
  });

  it('the vertical made by Relay (no graphics card): said in the screen list\'s words, with what it waits for or why it fails', () => {
    const made = (m: NonNullable<ServerObsStatus['verticalFromLandscape']>) => src('vertical', { ...running, verticalFromLandscape: m });
    expect(made({ state: 'running', message: null })).toEqual({ text: 'Made by Relay from the landscape picture (no graphics card).', tone: 'muted', unlinked: false, waiting: 'Waiting for the vertical picture Relay makes from the landscape.' });
    expect(made({ state: 'waiting', message: 'Waiting for the landscape input: Relay makes the vertical picture from it.' }).text).toBe(
      'Made by Relay from the landscape picture (no graphics card). Waiting for the landscape input: Relay makes the vertical picture from it.',
    );
    expect(made({ state: 'failed', message: 'Relay’s encode of the vertical picture keeps stopping. Relay keeps trying.' }).tone).toBe('danger');
    // Only the vertical is ever made by Relay: the landscape card of the same server says the Switcher.
    expect(src('landscape', { ...running, verticalFromLandscape: { state: 'running', message: null } }).text).toBe('From the Switcher.');
  });

  it('the vertical canvas off and Relay not making it either: says so, and where it is turned on', () => {
    const off = st({ health: { ...health, verticalCanvas: false, outputs: { landscape: 'live', vertical: 'off' } } });
    expect(src('vertical', off)).toEqual({ text: 'From the Switcher, whose vertical canvas is off. Turn on the vertical canvas in Settings › Video.', tone: 'muted', unlinked: false, waiting: 'No vertical picture while the vertical canvas is off.' });
    expect(src('landscape', off).text).toBe('From the Switcher.');
  });

  it('what the Switcher says of its output is added only when it is neither sending nor idle', () => {
    const out = (landscape: string, vertical: string) => st({ health: { ...health, outputs: { landscape, vertical } } });
    expect(src('landscape', out('error', 'live'))).toMatchObject({ text: 'From the Switcher. Its landscape output reports an error.', tone: 'danger', unlinked: false });
    expect(src('vertical', out('live', 'reconnecting'))).toMatchObject({ text: 'From the Switcher. Its vertical output says: reconnecting.', tone: 'warn', unlinked: false });
    for (const idle of ['live', 'off', 'inactive']) expect(src('landscape', out(idle, 'off')).text, idle).toBe('From the Switcher.');
    // Stopped by a person in the Switcher is not idle: it does not start again by itself.
    expect(src('landscape', out('stopped', 'off'))).toEqual({ text: 'From the Switcher. Its landscape output is stopped.', tone: 'warn', unlinked: false, waiting: 'The Switcher’s landscape output is stopped.' });
    // A report that is too old to go by (not answering): nothing is added from it.
    expect(src('landscape', st({ health: null })).text).toBe('From the Switcher.');
  });

  it('an input that was unlinked (an earlier version, or the API): said, and an admin can give it back, not while a show runs', () => {
    expect(src('landscape', running, false)).toEqual({ text: 'Not fed by the Switcher: this input was unlinked from it.', tone: 'warn', unlinked: true, waiting: 'Nothing is sending to this input.' });
    const out = line({ ui: src('landscape', running, false) });
    expect(out).toContain('Not fed by the Switcher: this input was unlinked from it.');
    expect(out).toContain('>Feed it from the Switcher<');
    expect(out).not.toContain('disabled');
    expect(line({ ui: src('landscape', running, false), isAdmin: false })).not.toContain('<button');
    const live = line({ ui: src('landscape', running, false), live: true });
    expect(live).toContain('disabled');
    expect(live).toContain('Not while a show runs');
  });

  it('an offline card says what it waits for; on a profile the Switcher does not feed, that', () => {
    expect(feedHint('landscape', true)).toBe('Waiting for the picture from the Switcher.');
    expect(feedHint('vertical', true)).toBe('Waiting for the vertical picture from the Switcher.');
    expect(feedHint('landscape', false)).toBe('The Switcher does not feed this profile.');
    const card = (hint?: string) => renderToStaticMarkup(<FeedCard feed="vertical" state={{ feed: 'vertical', online: false } as never} loading={false} {...(hint ? { hint } : {})} />);
    expect(card(feedHint('vertical', true))).toContain('Waiting for the vertical picture from the Switcher.');
    // Relay Pro's card (no hint given): its own words, for an OBS on a person's computer.
    expect(card()).toContain('Start the vertical stream in CTD OBS.');
    expect(card()).not.toContain('Switcher');
  });
});

describe('dashboard card: how Video draws its picture', () => {
  it('says "Software rendering (no GPU)" when CTD OBS reports it, with the renderer\'s name behind it; nothing when it is a GPU or not reported', () => {
    const withRenderer = (renderer?: 'software' | 'gpu', rendererName?: string) =>
      card(snap({ ...running, health: { ...running.health!, ...(renderer ? { renderer } : {}), ...(rendererName ? { rendererName } : {}) } }));
    const soft = withRenderer('software', 'llvmpipe (LLVM 19.1.7, 256 bits)');
    expect(soft).toContain('Rendering');
    expect(soft).toContain(SOFTWARE_RENDERING_TEXT);
    expect(SOFTWARE_RENDERING_TEXT).toBe('Software rendering (no GPU)');
    expect(soft).toContain('llvmpipe (LLVM 19.1.7, 256 bits)');
    expect(softwareRenderingTitle(undefined)).toBe('The picture is drawn on the CPU: this server has no graphics card that can be used. Frame rate and the number of scenes the Switcher can hold depend on the CPU alone.');
    expect(withRenderer('software')).toContain(SOFTWARE_RENDERING_TEXT);
    expect(withRenderer('gpu', 'NVIDIA')).not.toContain('Software rendering');
    expect(withRenderer()).not.toContain('Software rendering');
    expect(withRenderer()).not.toContain('>Rendering<');
  });
});

describe('a server without a graphics card: the notes are at the vertical switch in Settings › Video, not on the Video card', () => {
  const soft = (h: Partial<NonNullable<ServerObsStatus['health']>> = {}, made?: ServerObsStatus['verticalFromLandscape']) =>
    card(snap({ ...running, health: { ...running.health!, renderer: 'software', ...h }, ...(made ? { verticalFromLandscape: made } : {}) }));

  it('the Video card keeps "Software rendering" and has no outputs, no made-by-Relay line and no camera note', () => {
    for (const out of [soft({ verticalCanvas: false, outputs: { landscape: 'live', vertical: 'off' } }, { state: 'running', message: null }), soft({ verticalCanvas: true }), soft()]) {
      expect(out).toContain(SOFTWARE_RENDERING_TEXT);
      expect(out).not.toContain('Outputs');
      expect(out).not.toMatch(/Landscape output|Vertical output/);
      expect(out).not.toContain('made by Relay');
      expect(out).not.toContain(NO_GPU_BOTH_FORMATS_WARNING);
      expect(out).not.toContain(NO_GPU_SUPPORTED_SETUP);
    }
  });

  it('both canvases on: the engine\'s own warning, in its words; the canvas off: the camera it supports', () => {
    expect(NO_GPU_BOTH_FORMATS_WARNING).toBe('Without a graphics card, a 720p camera is the supported setup. Both formats at once also need 24 fps and use most of this server.');
    expect(NO_GPU_SUPPORTED_SETUP).toBe('A 720p camera is the supported setup without a graphics card.');
    expect(bothFormatsWarning({ renderer: 'software', verticalCanvas: true })).toBe(NO_GPU_BOTH_FORMATS_WARNING);
    expect(bothFormatsWarning({ renderer: 'software' })).toBe(NO_GPU_BOTH_FORMATS_WARNING); // a build that does not report the canvas has it on
    expect(bothFormatsWarning({ renderer: 'software', verticalCanvas: false })).toBeNull();
    expect(bothFormatsWarning({ renderer: 'gpu', verticalCanvas: true })).toBeNull();
    expect(bothFormatsWarning({})).toBeNull(); // not reported: no claim
    expect(bothFormatsWarning(null)).toBeNull();
    expect(supportedSetupNote({ renderer: 'software', verticalCanvas: false })).toBe(NO_GPU_SUPPORTED_SETUP);
    // The warning says the supported camera already, so the note is not shown beside it.
    expect(supportedSetupNote({ renderer: 'software', verticalCanvas: true })).toBeNull();
    expect(supportedSetupNote({ renderer: 'gpu', verticalCanvas: false })).toBeNull();
    expect(supportedSetupNote(null)).toBeNull();
  });
});

describe('dashboard card: Video draws fewer frames than it sends', () => {
  const at = (fps: number, landscapeFps: number | null) => card(snap({ ...running, health: { ...running.health!, fps } }), { landscapeFps });

  it('26.3 drawn against 30 sent: both numbers in the Frame rate row, and the line that says about 1 frame in 8 is a repeat', () => {
    const out = at(26.3, 30);
    expect(out).toContain('26.3 fps drawn, 30 fps sent');
    expect(out).toContain('Video draws 26.3 frames a second but sends 30: about 1 frame in 8 is a repeat. Relay counts the frames sent, so the frame rates on its feed and destination cards still read 30.');
    expect(out).toContain('server-obs-repeats');
  });

  it('it keeps up, or a number is missing: the row reads its own frame rate and nothing is claimed', () => {
    for (const out of [at(30, 30), at(29.6, 30), at(29.97, 29.97), at(60, 30), at(26.3, null), card(snap(running))]) {
      expect(out).not.toContain('server-obs-repeats');
      expect(out).not.toContain('fps drawn');
    }
    expect(at(29.6, 30)).toContain('>29.6 fps<');
    expect(repeatedFrames(null, 30)).toBeNull();
    expect(repeatedFrames(26, undefined)).toBeNull();
    expect(repeatedFrames(0, 30)).toBeNull();
    expect(repeatedFrames(26, 0)).toBeNull();
    expect(repeatedFrames(Number.NaN, 30)).toBeNull();
  });

  it('the share in words: 1 in 8, 1 in 4, 1 in 2, and "more than half" below that', () => {
    expect(repeatedFrames(26.3, 30)).toEqual({ drawn: 26.3, sent: 30, oneIn: 8 });
    expect(repeatedFrames(22.5, 30)?.oneIn).toBe(4);
    expect(repeatedFrames(15, 30)?.oneIn).toBe(2);
    const slow = repeatedFrames(8.4, 30)!;
    expect(slow.oneIn).toBeNull();
    expect(repeatedFramesText(slow)).toContain('Video draws 8.4 frames a second but sends 30: more than half of the frames are repeats.');
    expect(repeatedFramesValue(slow)).toBe('8.4 fps drawn, 30 fps sent');
    expect(repeatedFrames(29.2, 30)).toBeNull(); // within 3 %: measuring noise
    expect(repeatedFrames(29, 30)?.oneIn).toBe(30);
  });

  it('the rate CTD OBS is set to send (fpsTarget) is what it is compared with when it reports it; the measured rate is the fallback', () => {
    const withTarget = (fps: number, fpsTarget: number, landscapeFps: number | null) => card(snap({ ...running, health: { ...running.health!, fps, fpsTarget } }), { landscapeFps });
    // Known from CTD OBS itself: said also where Relay has measured nothing (another profile on screen, the input just came online).
    expect(withTarget(26.3, 30, null)).toContain('26.3 fps drawn, 30 fps sent');
    // Its own word wins over the measured one.
    expect(withTarget(26.3, 30, 60)).toContain('26.3 fps drawn, 30 fps sent');
    expect(withTarget(59.9, 60, 30)).not.toContain('server-obs-repeats');
    expect(withTarget(29.97, 29.97, null)).not.toContain('server-obs-repeats');
  });

  it('nothing is said while CTD OBS’s numbers are not current (crashed, starting, no report)', () => {
    const crashed = card(snap({ ...running, health: { ...running.health!, ok: false, obs: 'crashed', fps: 12 } }), { landscapeFps: 30 });
    expect(crashed).not.toContain('server-obs-repeats');
    expect(card(snap({ ...running, health: null }), { landscapeFps: 30 })).not.toContain('server-obs-repeats');
  });
});

