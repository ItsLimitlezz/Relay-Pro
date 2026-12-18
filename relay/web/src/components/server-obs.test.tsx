// Relay Max: CTD OBS on this server — dashboard card, Settings → OBS card, "CTD OBS" nav item,
// helpers. The status is GET /api/system/obs (R1, server/src/studio/obs.ts). In a browser, against
// Relay's real app: server/src/http/routes/server-obs.ui.test.ts.

import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AUTO_GO_LIVE_CONFIRM_MEANING, NO_GPU_BOTH_FORMATS_WARNING, NO_GPU_SUPPORTED_SETUP, VERTICAL_FROM_LANDSCAPE_TEXT, type ServerObsHealth, type ServerObsStatus } from '@shared/server-obs';
import type { SessionStatus } from '@shared/types';
import { ApiRequestError } from '../api';
import { AutoGoLiveConfirm, SERVER_OBS_UNLINK_WARNING, ServerObsLink, type ServerObsLinkProps } from '../pages/DashboardPage';
import { ServerObsSettingsView } from '../pages/settings/ServerObsSettingsCard';
import {
  atStake,
  profileWords,
  sendingOutputs,
  outputTarget,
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
  VERTICAL_MADE_BADGE,
  verticalOutputBadge,
  softwareRenderingTitle,
  serverObsOn,
  serverObsUiState,
  serverObsWarning,
  turnOffQuestion,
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
  initialAsk?: boolean;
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
    <ServerObsSettingsView
      snap={s}
      saving={false}
      profileName={profileName}
      autoGoLive={opts.autoGoLive ?? false}
      fedStatus={opts.fedStatus}
      onToggle={noop}
      onRestart={noop}
      onRetry={noop}
      initialAsk={opts.initialAsk}
      now={opts.now ?? NOW}
    />,
  );

describe('dashboard card: CTD OBS on this server', () => {
  it('running: health, fps, CPU, skipped frames, outputs → profile inputs, Open CTD OBS at /obs/', () => {
    const out = card(snap(st()));
    expect(out).toContain('CTD OBS on this server');
    expect(out).toContain('Relay Max');
    expect(out).toContain('Running');
    expect(out).toContain('Restarted 2 times since Relay started; CTD OBS crashed once.');
    expect(out).toContain('2 (1 crash)'); // the Restarts row: an admin's restart counts, crashes apart
    expect(out).toContain('59.9 fps');
    expect(out).toContain('23%');
    expect(out).toContain('1,234');
    expect(out).toContain('Main · landscape input');
    expect(out).toContain('Main · vertical input');
    expect(out).toContain('Sending');
    expect(out).toContain('Idle');
    expect(out).toContain('href="/obs/"');
    expect(out).toContain('Open CTD OBS');
    expect(out).toContain('Restart CTD OBS');
  });

  it('follows the profile CTD OBS feeds (CTD_OBS_RELAY_PROFILE)', () => {
    expect(card(snap(st({ profileId: 'p2' })))).toContain('Podcast · landscape input');
  });

  it('hidden while off, and when this server has no CTD OBS', () => {
    expect(card(snap(off))).toBe('');
    expect(card(snap(null, null, false))).toBe('');
    // What the shell says comes first: while it says off there is no card, whatever was read before.
    for (const s of [snap(null), snap(null, 'Network error'), snap(off), snap(st()), { data: null, available: true, error: null, loading: true }]) expect(card(s, { on: false })).toBe('');
  });

  it('on, its status not read yet: the card is there at its size and claims nothing', () => {
    const waiting = card({ data: null, available: true, error: null, loading: true });
    expect(waiting).toContain('CTD OBS on this server');
    expect(waiting).toContain('aria-busy="true"');
    expect(waiting).toContain('>Checking<');
    expect(waiting).toContain('Checking CTD OBS…');
    expect(waiting).toContain('href="/obs/"');
    // The same rows as the loaded card, with nothing said about them: no "Running", no "Idle", no "Sending".
    for (const row of ['Frame rate', 'CPU', 'Skipped frames', 'Restarts', 'Landscape output', 'Vertical output']) expect(waiting).toContain(row);
    expect(waiting.match(/>Unknown</g)).toHaveLength(2);
    // What is shown and read out (the room kept for the auto go-live line is neither: aria-hidden, not visible).
    const shown = (out: string) => out.replace(/<p class="[^"]*server-obs-reserve" aria-hidden="true">[^<]*<\/p>/g, '');
    expect(waiting).toContain('server-obs-reserve" aria-hidden="true"');
    for (const claim of ['Running', 'Idle', 'Sending', 'Auto go-live', 'fps']) expect(shown(waiting)).not.toContain(claim);
    // The admin's row has its place too, with nothing to press yet.
    expect(waiting).toMatch(/<button[^>]*disabled=""[^>]*>Restart CTD OBS<\/button>/);
    expect(card({ data: null, available: true, error: null, loading: true }, { isAdmin: false })).not.toContain('Restart CTD OBS');
    // A read that failed before anything was known says so, and that it is tried again.
    const failed = card(snap(null, 'Network error'));
    expect(failed).toContain('Couldn’t read CTD OBS’s status: Network error. Trying again.');
    expect(failed).not.toContain('aria-busy');
  });

  it('OBS inside CTD OBS crashed: an alert, numbers blanked, restart offered to admins only', () => {
    const crashed = st({ health: { ...health, obs: 'crashed' } });
    const out = card(snap(crashed));
    expect(out).toContain('Crashed');
    expect(out).toContain('role="alert"');
    expect(out).toContain('OBS inside CTD OBS crashed');
    expect(out).not.toContain('59.9 fps');
    expect(out).toContain('Restart CTD OBS');
    expect(card(snap(crashed), { isAdmin: false })).not.toContain('Restart CTD OBS</span></button>');
  });

  it('can’t start: the problem as an alert', () => {
    const out = card(snap(st({ state: 'stopped', health: null, problem: 'the CTD OBS program is missing' })));
    expect(out).toContain('Can’t start');
    expect(out).toContain('role="alert"');
    expect(out).toContain('CTD OBS can’t run: the CTD OBS program is missing');
  });

  it('an admin’s stop reads Stopped (not an alert), with how to run it again', () => {
    const out = card(snap(st({ state: 'stopped', health: null, problem: 'stopped by an administrator; start CTD OBS to run it again' })));
    expect(out).toContain('>Stopped<');
    expect(out).not.toContain('Can’t start');
    expect(out).not.toContain('role="alert"');
    expect(out).toContain('Stopped by an administrator. Restart CTD OBS to run it again.');
  });

  it('starting and restarting say so plainly; outputs read idle', () => {
    expect(card(snap(st({ state: 'starting', health: null })))).toContain('Starting CTD OBS…');
    const out = card(snap(st({ state: 'restarting', health: null })));
    expect(out).toContain('Restarting');
    expect(out).toContain('CTD OBS stopped and is starting again.');
    expect(out).not.toContain('Sending');
  });

  it('running with no health report yet', () => {
    const justUp = Date.parse(running.since) + 4000;
    const out = card(snap(st({ health: null })), { now: justUp });
    expect(out).toContain('Waiting for its first health report.');
    expect(out).toContain('>Running<');
    // Its outputs are not known yet either: not "Idle".
    expect(out.match(/>Unknown</g)).toHaveLength(2);
    expect(out).not.toContain('>Idle<');
  });

  it('running, but it has stopped answering its health check: said so, as a warning, with nothing claimed about its outputs', () => {
    const out = card(snap(st({ health: null })));
    expect(out).toContain('>Not answering<');
    expect(out).toContain('CTD OBS runs but is not answering its health check, so its numbers and outputs are unknown. It may still be sending.');
    expect(out).toContain('text-warn');
    expect(out).not.toContain('role="alert"');
    expect(out).not.toContain('>Running<');
    expect(out.match(/>Unknown</g)).toHaveLength(2);
    expect(out).not.toContain('59.9 fps');
    expect(settings(snap(st({ health: null })))).toContain('>Not answering<');
  });

  it('its health check says "not OK" while it runs: a problem, in words, with its own numbers still shown', () => {
    const error = card(snap(st({ health: { ...health, ok: false, outputs: { landscape: 'live', vertical: 'error' } } })));
    expect(error).toContain('>Problem<');
    expect(error).not.toContain('>Running<');
    expect(error).toContain('CTD OBS reports a problem: the vertical output has an error. Open CTD OBS to see it.');
    expect(error).toContain('text-warn');
    expect(error).toContain('59.9 fps');
    expect(error).toContain('>Error<');
    expect(error).toContain('Sending'); // the landscape output still is
    const both = serverObsHealth(st({ health: { ...health, ok: false, outputs: { landscape: 'error', vertical: 'ERROR' } } }), NOW);
    expect(both).toBe('CTD OBS reports a problem: the landscape and vertical outputs have an error. Open CTD OBS to see it.');
    // A low frame rate, or anything else its report doesn't name.
    expect(serverObsHealth(st({ health: { ...health, ok: false, fps: 4 } }), NOW)).toBe('CTD OBS reports a problem: its health check says it is not OK. Open CTD OBS to see it.');
    // OBS inside it still starting, and an answer Relay couldn't read (R1: ok false, obs unknown, the rest null).
    expect(serverObsHealth(st({ health: { ...health, ok: false, obs: 'starting', outputs: { landscape: 'off', vertical: 'off' } } }), NOW)).toBe('CTD OBS is up, but OBS inside it is still starting. Its outputs are not sending yet.');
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
    expect(out).toContain('CTD OBS can’t run: CTD OBS stopped with a configuration error (exit code 78) and is not restarted.');
    expect(out).toContain('then restart CTD OBS');
    expect(out).toContain('Restart CTD OBS</span></button>'); // the way to try again
    expect(out).not.toContain('Sending');
  });

  it('the profile CTD OBS is told to run is not one of this server’s: said so', () => {
    const out = card(snap(st({ profileId: 'gone' })), { profileMissing: true, autoGoLive: null });
    expect(out).toContain('CTD OBS is set to run the profile “gone”, which is not a profile of this server');
    expect(out).toContain('CTD_OBS_RELAY_PROFILE');
    expect(card(snap(st()))).not.toContain('not a profile of this server');
  });

  it('a failed refresh keeps the last status and says so', () => {
    expect(card(snap(st(), 'Network error'))).toContain('Couldn’t refresh: Network error. Showing the last known status.');
  });

  it('auto go-live: off is explained as the default; on is a warning', () => {
    const offOut = card(snap(st()), { autoGoLive: false });
    expect(offOut).toContain('Auto go-live is off for Main (the default with CTD OBS on this server)');
    expect(offOut).toContain('press Go live when you’re ready');
    // Why it is off, and how to turn it on.
    expect(offOut).toContain('CTD OBS sends all the time, so Relay doesn’t go live by itself');
    expect(offOut).toContain('To have it go live by itself, turn on Auto go-live in the stream status card on the dashboard (Main); you are asked to confirm.');
    const onOut = card(snap(st()), { autoGoLive: true });
    expect(onOut).toContain('Auto go-live is on for Main: Relay goes live the next time CTD OBS starts sending (after a restart of CTD OBS, for example). Turning it on did not start a show.');
    expect(onOut).toContain('text-warn');
    // Not known yet: nothing is said, and the line's room is kept so the card does not grow when it is.
    const unknown = card(snap(st()), { autoGoLive: null });
    expect(unknown.replace(/<p class="[^"]*server-obs-reserve" aria-hidden="true">[^<]*<\/p>/g, '')).not.toContain('Auto go-live');
    expect(unknown).toContain('server-obs-reserve" aria-hidden="true"');
    expect(offOut).not.toContain('server-obs-reserve');
  });
});

describe('Settings → OBS → CTD OBS on this server', () => {
  it('on: switch checked, state, restart, the link and the auto go-live line', () => {
    const out = settings(snap(st()));
    expect(out).toContain('CTD OBS on this server');
    expect(out).toContain('Relay Max');
    expect(out).toContain('role="switch"');
    expect(out).toContain('aria-checked="true"');
    expect(out).toContain('Run CTD OBS on this server');
    expect(out).toContain('Running');
    expect(out).toContain('Restart CTD OBS');
    expect(out).toContain('href="/obs/"');
    expect(out).toContain('Auto go-live is off for Main');
  });

  it('off (the default): switch unchecked, no restart, says turning it on turns auto go-live off', () => {
    const out = settings(snap(off));
    expect(out).toContain('aria-checked="false"');
    expect(out).toContain('Off unless you turn it on.');
    expect(out).toContain('auto go-live for Main is turned off');
    expect(out).not.toContain('Restart CTD OBS');
    expect(out).not.toContain('Auto go-live is off for Main (the default');
  });

  it('RELAY_PRO_OBS=1: the switch is on and can’t be turned off here', () => {
    const out = settings(snap(st({ setting: false, forced: true })));
    expect(out).toContain('aria-checked="true"');
    expect(out).toMatch(/role="switch"[^>]*disabled=""/);
    expect(out).toContain('RELAY_PRO_OBS=1');
  });

  it('no CTD OBS on this server: the section is hidden', () => {
    expect(settings(snap(null, null, false))).toBe('');
  });

  it('loading and error states', () => {
    expect(settings({ data: null, available: true, error: null, loading: true })).toContain('Loading…');
    const err = settings(snap(null, 'Network error'));
    expect(err).toContain('Couldn’t load CTD OBS on this server: Network error');
    expect(err).toContain('Try again');
  });

  it('never shows addresses: only the /obs/ path', () => {
    expect(settings(snap(st()))).not.toMatch(/https?:\/\//);
    expect(card(snap(st()))).not.toMatch(/https?:\/\//);
  });
});

describe('live safety: turning off and restarting while sending', () => {
  it('asks before turning off only while an output is sending, naming it', () => {
    expect(turnOffQuestion(running, profileName)).toBe('Turn off CTD OBS? It stops the landscape output feeding Main now.');
    const both = st({ health: { ...health, outputs: { landscape: true, vertical: 'active' } } });
    expect(turnOffQuestion(both, profileName)).toBe('Turn off CTD OBS? It stops the landscape output feeding Main and the vertical output feeding Main now.');
    expect(turnOffQuestion(st({ health: { ...health, outputs: { landscape: false, vertical: 'inactive' } } }), profileName)).toBeNull();
    expect(turnOffQuestion(st({ health: { ...health, obs: 'crashed' } }), profileName)).toBeNull();
    expect(turnOffQuestion(st({ state: 'restarting', health: null }), profileName)).toBeNull();
  });

  it('the turn-off question renders as an alertdialog with Turn off / Cancel', () => {
    const out = settings(snap(st()), { initialAsk: true });
    expect(out).toContain('role="alertdialog"');
    expect(out).toContain('It stops the landscape output feeding Main now.');
    expect(out).toContain('Turn off');
    expect(out).toContain('Cancel');
    expect(settings(snap(st()))).not.toContain('role="alertdialog"');
  });

  it('restart says what it drops while sending', () => {
    expect(restartQuestion(running)).toBe('Restart CTD OBS? Its outputs stop for a few seconds.');
    expect(restartQuestion(st({ health: { ...health, outputs: { landscape: 'inactive', vertical: null } } }))).toBe('Restart CTD OBS now?');
  });
});

describe('"CTD OBS" nav item and helpers', () => {
  it('the menu has a "CTD OBS" item (a full-page link to /obs/) only while CTD OBS on this server is on', () => {
    const on = renderToStaticMarkup(<MainNav items={shellNav('operator', true, true)} currentPath="/" open={false} />);
    expect(on).toContain('<a href="/obs/" class="nav-link">CTD OBS</a>');
    // After the Studio's items, before Chat.
    expect(on.indexOf('>Media<')).toBeLessThan(on.indexOf('>CTD OBS<'));
    expect(on.indexOf('>CTD OBS<')).toBeLessThan(on.indexOf('>Chat<'));
    expect(renderToStaticMarkup(<MainNav items={shellNav('admin', true, false)} currentPath="/" open={false} />)).not.toContain('CTD OBS');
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
    expect(serverObsHealth(st({ restarts: 1, crashes: 1 }))).toBe('Running. Restarted once since Relay started; CTD OBS crashed once.');
    // An admin pressed Restart: it reads 1, not 0, and says it was no crash.
    expect(serverObsHealth(st({ restarts: 1, crashes: 0 }))).toBe('Running. Restarted once since Relay started; no crash.');
    expect(serverObsHealth(st({ restarts: 5, crashes: 2 }))).toBe('Running. Restarted 5 times since Relay started; CTD OBS crashed 2 times.');
    // It crashed while being stopped and was started again: a crash without a restart.
    expect(serverObsHealth(st({ restarts: 0, crashes: 1 }))).toBe('Running. CTD OBS crashed once since Relay started.');
    expect(restartsValue({ restarts: 0, crashes: 1 })).toBe('0 (1 crash)');
    expect(restartsValue({ restarts: 1, crashes: 0 })).toBe('1 (0 crashes)');
    expect(restartsValue({ restarts: 4, crashes: 1 })).toBe('4 (1 crash)');
    expect(serverObsHealth(st({ state: 'stopped', problem: null }))).toBe('CTD OBS can’t run. The server log says why.');
    expect(serverObsHealth(off)).toBe('Off.');
  });

  it('a profile with no name here is "this profile" in every sentence, never its raw id', () => {
    const nameless = () => null;
    const id = 'p-7f3a9c';
    const sending = st({ profileId: id, health: { ...st().health!, outputs: { landscape: 'live', vertical: 'live' } } });
    const texts = [
      autoGoLiveNote(false, id, nameless)?.text ?? '',
      autoGoLiveNote(true, id, nameless)?.text ?? '',
      outputTarget('landscape', id, nameless),
      sendingOutputs(sending, nameless).join(' '),
      atStake(sending, nameless, 'live') ?? '',
      atStake(st({ profileId: id, health: null, state: 'starting' }), nameless, 'live') ?? '',
      turnOffQuestion(sending, nameless, 'live') ?? '',
    ];
    for (const text of texts) expect(text).not.toContain(id);
    expect(texts[0]).toContain('Auto go-live is off for this profile');
    expect(texts[2]).toBe('this profile · landscape input');
    expect(texts[3]).toContain('feeding this profile');
    // A sentence that starts with it starts with a capital.
    expect(texts[5]).toBe('This profile is live, and CTD OBS is what feeds it.');
    expect(profileWords('default', (i) => (i === 'default' ? 'Main' : null))).toBe('Main');
    // An empty name is no name: the sentence never loses its subject.
    expect(profileWords('default', () => '')).toBe('this profile');
    expect(profileWords('default', () => '   ')).toBe('this profile');
    expect(autoGoLiveNote(false, id, () => '')?.text).toContain('off for this profile');
    expect(atStake(st({ profileId: id, health: null, state: 'starting' }), () => '', 'live')).toBe('This profile is live, and CTD OBS is what feeds it.');
    expect(autoGoLiveNote(null, 'default', profileName)).toBeNull();
  });
});

describe('live safety: what is at stake when CTD OBS is turned off or restarted', () => {
  it('the profile it feeds is live or going live: asked, whatever its outputs report', () => {
    const idle = st({ health: { ...health, outputs: { landscape: 'off', vertical: 'off' } } });
    expect(turnOffQuestion(idle, profileName)).toBeNull();
    expect(turnOffQuestion(idle, profileName, 'offline')).toBeNull();
    expect(turnOffQuestion(idle, profileName, 'stopping')).toBeNull();
    for (const live of ['live', 'starting'] as const) {
      expect(turnOffQuestion(idle, profileName, live)).toBe('Turn off CTD OBS? Main is live, and CTD OBS is what feeds it.');
      expect(restartQuestion(idle, live)).toBe('Restart CTD OBS? The live show loses its picture until it is back, and ends on every platform if that takes more than 15 seconds.');
    }
    expect(turnOffQuestion(running, profileName, 'live')).toBe('Turn off CTD OBS? It stops the landscape output feeding Main now, and Main is live.');
    expect(turnOffQuestion(st({ state: 'starting', health: null }), profileName, 'live')).toBe('Turn off CTD OBS? Main is live, and CTD OBS is what feeds it.');
    // Not running at all: there is nothing of its own to take off air.
    expect(turnOffQuestion(st({ state: 'stopped', health: null, problem: 'x' }), profileName, 'live')).toBeNull();
  });

  it('it runs but gives no report: it may be sending, so it is asked', () => {
    const silent = st({ health: null });
    expect(atStake(silent, profileName)).toBe('CTD OBS is not answering its health check, so it may be sending now.');
    expect(turnOffQuestion(silent, profileName)).toBe('Turn off CTD OBS? CTD OBS is not answering its health check, so it may be sending now.');
    expect(restartQuestion(silent)).toBe('Restart CTD OBS? Its outputs stop for a few seconds.');
    const out = settings(snap(silent), { initialAsk: true });
    expect(out).toContain('role="alertdialog"');
    expect(out).toContain('it may be sending now');
  });

  it('a report that says "not OK" with an output still sending is still something to ask about', () => {
    const half = st({ health: { ...health, ok: false, outputs: { landscape: 'live', vertical: 'error' } } });
    expect(turnOffQuestion(half, profileName)).toBe('Turn off CTD OBS? It stops the landscape output feeding Main now.');
  });

  it('the question is a dialog with a name and a description, and the answer that changes nothing has the focus', () => {
    const out = settings(snap(st()), { initialAsk: true });
    expect(out).toMatch(/role="alertdialog" aria-label="Confirm turning off CTD OBS on this server" aria-describedby="server-obs-off-question"/);
    expect(out).toContain('<p id="server-obs-off-question">Turn off CTD OBS? It stops the landscape output feeding Main now.</p>');
    expect(out).toMatch(/<button[^>]*autofocus=""[^>]*>(<[^>]+>)*Cancel/i);
    expect(out).not.toMatch(/<button[^>]*autofocus=""[^>]*>(<[^>]+>)*Turn off/i);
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
    expect(autoGoLiveHelp(true, false)).toBe('Off because CTD OBS on this server feeds this profile and sends all the time. Turn it on to go live the next time CTD OBS starts sending; turning it on never starts a show by itself');
    // On while CTD OBS is sending: the switch says that nothing starts now.
    expect(autoGoLiveHelp(true, true, true)).toBe('On. CTD OBS on this server is sending now, so nothing starts: the show goes live the next time CTD OBS starts sending');
    expect(autoGoLiveHelp(true, true)).toBe('On: the show goes live the next time CTD OBS on this server starts sending');
  });

  it('turning it on asks first, saying what it means; Cancel has the focus', () => {
    const out = renderToStaticMarkup(<AutoGoLiveConfirm name="Main" busy={false} onConfirm={noop} onCancel={noop} />);
    expect(out).toContain('role="alertdialog"');
    expect(out).toMatch(/aria-labelledby="[^"]+" aria-describedby="[^"]+"/);
    expect(out).toContain('<strong>Turn on auto go-live for Main?</strong>');
    expect(out).toContain(AUTO_GO_LIVE_CONFIRM_MEANING.replace(/'/g, '&#x27;'));
    expect(AUTO_GO_LIVE_CONFIRM_MEANING).toMatch(/goes live to every enabled destination the next time CTD OBS starts sending.*never starts a show by itself/);
    expect(out).toContain('>Turn on auto go-live</button>');
    expect(out).toMatch(/<button[^>]*autofocus=""[^>]*>(<[^>]+>)*Cancel/i);
    expect(out).not.toMatch(/<button[^>]*autofocus=""[^>]*>(<[^>]+>)*Turn on/i);
  });

  it('Settings says before it is switched on what that does to auto go-live, and where to turn it on', () => {
    const out = settings(snap(off));
    expect(out).toContain('auto go-live for Main is turned off so Relay doesn’t go live the moment CTD OBS starts');
    expect(out).toContain('You can turn it on for Main on the dashboard; you are asked to confirm.');
    // On: the same line as the dashboard card, with the way to turn it on.
    expect(settings(snap(st()))).toContain('To have it go live by itself, turn on Auto go-live in the stream status card on the dashboard (Main)');
    expect(settings(snap(st()), { autoGoLive: true })).toContain('Auto go-live is on for Main: Relay goes live the next time CTD OBS starts sending (after a restart of CTD OBS, for example). Turning it on did not start a show.');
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
  throw new ApiRequestError(404, 'CTD OBS is not part of this server', 'not_found');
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
  it('is defined once, in the shared menu: after Media, before Chat, labelled "CTD OBS", a page load to /obs/', () => {
    const ids = SHELL_NAV.map((i) => i.id);
    expect(ids.indexOf('obs')).toBe(ids.indexOf('media') + 1);
    expect(ids.indexOf('chat')).toBe(ids.indexOf('obs') + 1);
    expect(SHELL_NAV.filter((i) => i.obs)).toEqual([{ id: 'obs', label: 'CTD OBS', href: '/obs/', adminOnly: false, studio: false, obs: true }]);
    // Both halves get the same item: Relay's web UI from shellNav, the Studio from GET /api/pro/shell.
    for (const role of ['admin', 'operator'] as const) {
      const item = { id: 'obs', label: 'CTD OBS', href: '/obs/' };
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
        expect(menu).not.toContain('CTD OBS');
        expect(menu).not.toContain('/obs');
      }
    }
  });
});

describe('the input card of the profile CTD OBS on this server feeds: linked or not', () => {
  const line = (o: Partial<ServerObsLinkProps>) => renderToStaticMarkup(<ServerObsLink feed="landscape" serverObs={{ linked: true, isAdmin: true, live: false, busy: false, onLink: noop, ...o }} />);

  it('linked: says another OBS is refused here and how to change that; an admin gets Unlink', () => {
    const out = line({});
    expect(out).toContain('Linked to CTD OBS on this server.');
    expect(out).toContain('unlink to send from another OBS');
    expect(out).toContain('>Unlink<');
    expect(out).toContain(SERVER_OBS_UNLINK_WARNING);
    expect(line({ isAdmin: false })).not.toContain('<button'); // someone who can't change it gets the sentence only
  });

  it('not linked: says so, and an admin can link it, but not while a show runs', () => {
    const out = line({ linked: false });
    expect(out).toContain('Not linked to CTD OBS on this server');
    expect(out).toContain('>Link to CTD OBS<');
    expect(out).not.toContain('disabled');
    const live = line({ linked: false, live: true });
    expect(live).toContain('disabled');
    expect(live).toContain('Not while a show runs');
    expect(line({ linked: true, live: true })).not.toContain('disabled'); // unlinking is never refused
  });
});

describe('dashboard card: how CTD OBS draws its picture', () => {
  it('says "Software rendering (no GPU)" when CTD OBS reports it, with the renderer\'s name behind it; nothing when it is a GPU or not reported', () => {
    const withRenderer = (renderer?: 'software' | 'gpu', rendererName?: string) =>
      card(snap({ ...running, health: { ...running.health!, ...(renderer ? { renderer } : {}), ...(rendererName ? { rendererName } : {}) } }));
    const soft = withRenderer('software', 'llvmpipe (LLVM 19.1.7, 256 bits)');
    expect(soft).toContain('Rendering');
    expect(soft).toContain(SOFTWARE_RENDERING_TEXT);
    expect(SOFTWARE_RENDERING_TEXT).toBe('Software rendering (no GPU)');
    expect(soft).toContain('llvmpipe (LLVM 19.1.7, 256 bits)');
    expect(softwareRenderingTitle(undefined)).toBe('CTD OBS draws its picture on the CPU: there is no graphics card it can use. Frame rate and the number of scenes it can hold depend on the CPU alone.');
    expect(withRenderer('software')).toContain(SOFTWARE_RENDERING_TEXT);
    expect(withRenderer('gpu', 'NVIDIA')).not.toContain('Software rendering');
    expect(withRenderer()).not.toContain('Software rendering');
    expect(withRenderer()).not.toContain('>Rendering<');
  });
});

describe('dashboard card: a server without a graphics card', () => {
  const noGpu = (health: Partial<NonNullable<ServerObsStatus['health']>>, made?: ServerObsStatus['verticalFromLandscape']) =>
    card(snap({ ...running, health: { ...running.health!, renderer: 'software', ...health }, ...(made ? { verticalFromLandscape: made } : {}) }));

  it('vertical canvas off: says "Vertical made by Relay from landscape (no graphics card)", and the Vertical output reads how Relay’s picture is doing', () => {
    expect(VERTICAL_FROM_LANDSCAPE_TEXT).toBe('Vertical made by Relay from landscape (no graphics card)');
    const off = { verticalCanvas: false, outputs: { landscape: 'live', vertical: 'off' } };
    const out = noGpu(off, { state: 'running', message: null });
    expect(out).toContain(`>${VERTICAL_FROM_LANDSCAPE_TEXT}<`);
    expect(out).toContain('server-obs-vertical-made');
    expect(out.match(/>Sending</g)).toHaveLength(2); // landscape by CTD OBS, vertical by Relay
    expect(out).not.toContain(NO_GPU_BOTH_FORMATS_WARNING);
    expect(noGpu(off, { state: 'starting', message: null })).toContain('>Starting<');
    const waiting = noGpu({ ...off, outputs: { landscape: 'stopped', vertical: 'off' } }, { state: 'waiting', message: 'Waiting for the landscape input: Relay makes the vertical picture from it.' });
    expect(waiting).toContain('>Waiting<');
    expect(waiting).toContain(`${VERTICAL_FROM_LANDSCAPE_TEXT}. Waiting for the landscape input: Relay makes the vertical picture from it.`);
    const failed = noGpu(off, { state: 'failed', message: 'Relay’s encode of the vertical picture keeps stopping. Relay keeps trying.' });
    expect(failed).toContain('>Error<');
    expect(failed).toContain('text-danger');
    expect(Object.keys(VERTICAL_MADE_BADGE).sort()).toEqual(['failed', 'running', 'starting', 'waiting']);
  });

  it('vertical canvas off and Relay is not making the input (unlinked, or a graphics card): the Vertical output reads "Canvas off", with no claim', () => {
    const out = noGpu({ verticalCanvas: false, outputs: { landscape: 'live', vertical: 'off' } });
    expect(out).toContain('>Canvas off<');
    expect(out).not.toContain(VERTICAL_FROM_LANDSCAPE_TEXT);
    expect(verticalOutputBadge(undefined, { verticalCanvas: false })).toEqual({ label: 'Canvas off', tone: 'neutral' });
    expect(verticalOutputBadge(undefined, { verticalCanvas: true })).toBeNull();
    expect(verticalOutputBadge(undefined, {})).toBeNull();
    expect(verticalOutputBadge(undefined, null)).toBeNull();
  });

  it('vertical canvas on without a graphics card: CTD OBS’s own warning, in its words', () => {
    expect(NO_GPU_BOTH_FORMATS_WARNING).toBe('Without a graphics card, a 720p camera is the supported setup. Both formats at once also need 24 fps and use most of this server.');
    expect(noGpu({ verticalCanvas: true })).toContain(NO_GPU_BOTH_FORMATS_WARNING);
    expect(noGpu({})).toContain(NO_GPU_BOTH_FORMATS_WARNING); // a build that does not report the canvas has it on
    expect(noGpu({ verticalCanvas: false })).not.toContain(NO_GPU_BOTH_FORMATS_WARNING);
    expect(card(snap({ ...running, health: { ...running.health!, renderer: 'gpu', verticalCanvas: true } }))).not.toContain(NO_GPU_BOTH_FORMATS_WARNING);
    expect(card(snap(running))).not.toContain(NO_GPU_BOTH_FORMATS_WARNING); // not reported: no claim
    expect(bothFormatsWarning(null)).toBeNull();
  });
});

describe('dashboard card: the camera a server without a graphics card supports', () => {
  const soft = (health: Partial<NonNullable<ServerObsStatus['health']>> = {}) => card(snap({ ...running, health: { ...running.health!, renderer: 'software', ...health } }));

  it('software rendering, vertical canvas off: says a 720p camera is the supported setup', () => {
    expect(NO_GPU_SUPPORTED_SETUP).toBe('A 720p camera is the supported setup without a graphics card.');
    const out = soft({ verticalCanvas: false, outputs: { landscape: 'live', vertical: 'off' } });
    expect(out).toContain(`>${NO_GPU_SUPPORTED_SETUP}<`);
    expect(out).not.toContain(NO_GPU_BOTH_FORMATS_WARNING);
  });

  it('both canvases on: CTD OBS’s own warning says the supported camera already, so the line is not shown beside it', () => {
    expect(NO_GPU_BOTH_FORMATS_WARNING).toBe('Without a graphics card, a 720p camera is the supported setup. Both formats at once also need 24 fps and use most of this server.');
    for (const out of [soft({ verticalCanvas: true }), soft()]) {
      expect(out).toContain(`>${NO_GPU_BOTH_FORMATS_WARNING}<`);
      expect(out).not.toContain(NO_GPU_SUPPORTED_SETUP);
      expect(out).not.toContain('server-obs-setup-note');
    }
  });

  it('a graphics card, or nothing reported: no line', () => {
    expect(card(snap({ ...running, health: { ...running.health!, renderer: 'gpu', verticalCanvas: false } }))).not.toContain(NO_GPU_SUPPORTED_SETUP);
    expect(card(snap(running))).not.toContain(NO_GPU_SUPPORTED_SETUP);
    expect(supportedSetupNote(null)).toBeNull();
  });
});

describe('dashboard card: CTD OBS draws fewer frames than it sends', () => {
  const at = (fps: number, landscapeFps: number | null) => card(snap({ ...running, health: { ...running.health!, fps } }), { landscapeFps });

  it('26.3 drawn against 30 sent: both numbers in the Frame rate row, and the line that says about 1 frame in 8 is a repeat', () => {
    const out = at(26.3, 30);
    expect(out).toContain('26.3 fps drawn, 30 fps sent');
    expect(out).toContain('CTD OBS draws 26.3 frames a second but sends 30: about 1 frame in 8 is a repeat. Relay counts the frames sent, so the frame rates on its feed and destination cards still read 30.');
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
    expect(repeatedFramesText(slow)).toContain('CTD OBS draws 8.4 frames a second but sends 30: more than half of the frames are repeats.');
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

