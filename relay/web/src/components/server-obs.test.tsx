// Relay Pro Max: CTD OBS on this server — dashboard card, Settings → OBS card, "CTD OBS" nav item,
// helpers. The status is GET /api/system/obs (R1, server/src/studio/obs.ts).

import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ServerObsHealth, ServerObsStatus } from '@shared/server-obs';
import { ServerObsSettingsView } from '../pages/settings/ServerObsSettingsCard';
import {
  autoGoLiveNote,
  formatCount,
  formatCpu,
  formatFps,
  outputBadge,
  restartQuestion,
  serverObsHealth,
  serverObsOn,
  serverObsUiState,
  turnOffQuestion,
  type ServerObsSnapshot,
} from '../state/server-obs';
import { shellNav } from '@shared/shell';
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
  problem: null,
  since: '2026-12-16T00:00:00.000Z',
  health,
  profileId: 'default',
};

const off: ServerObsStatus = { ...running, enabled: false, setting: false, state: 'disabled', restarts: 0, health: null };

function st(over: Partial<ServerObsStatus> = {}): ServerObsStatus {
  return { ...running, ...over };
}
const snap = (data: ServerObsStatus | null, error: string | null = null, available = true): ServerObsSnapshot => ({ data, available, error, loading: false });

const card = (s: ServerObsSnapshot, opts: { isAdmin?: boolean; autoGoLive?: boolean | null } = {}) =>
  renderToStaticMarkup(
    <ServerObsCardView snap={s} isAdmin={opts.isAdmin ?? true} profileName={profileName} autoGoLive={'autoGoLive' in opts ? (opts.autoGoLive ?? null) : false} onRestart={noop} />,
  );
const settings = (s: ServerObsSnapshot, opts: { initialAsk?: boolean; autoGoLive?: boolean | null } = {}) =>
  renderToStaticMarkup(
    <ServerObsSettingsView
      snap={s}
      saving={false}
      profileName={profileName}
      autoGoLive={opts.autoGoLive ?? false}
      onToggle={noop}
      onRestart={noop}
      onRetry={noop}
      initialAsk={opts.initialAsk}
    />,
  );

describe('dashboard card: CTD OBS on this server', () => {
  it('running: health, fps, CPU, skipped frames, outputs → profile inputs, Open CTD OBS at /obs/', () => {
    const out = card(snap(st()));
    expect(out).toContain('CTD OBS on this server');
    expect(out).toContain('Relay Pro Max');
    expect(out).toContain('Running');
    expect(out).toContain('Restarted 2 times since Relay started.');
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

  it('hidden while off, while never loaded, and when this server has no CTD OBS', () => {
    expect(card(snap(off))).toBe('');
    expect(card(snap(null))).toBe('');
    expect(card(snap(null, 'Network error'))).toBe('');
    expect(card(snap(null, null, false))).toBe('');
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
    expect(card(snap(st({ health: null })))).toContain('Waiting for its first health report.');
  });

  it('a failed refresh keeps the last status and says so', () => {
    expect(card(snap(st(), 'Network error'))).toContain('Couldn’t refresh: Network error. Showing the last known status.');
  });

  it('auto go-live: off is explained as the default; on is a warning', () => {
    const offOut = card(snap(st()), { autoGoLive: false });
    expect(offOut).toContain('Auto go-live is off for Main (the default with CTD OBS on this server)');
    expect(offOut).toContain('press Go live when you’re ready');
    const onOut = card(snap(st()), { autoGoLive: true });
    expect(onOut).toContain('Auto go-live is on for Main: Relay goes live as soon as CTD OBS sends.');
    expect(onOut).toContain('text-warn');
    expect(card(snap(st()), { autoGoLive: null })).not.toContain('Auto go-live');
  });
});

describe('Settings → OBS → CTD OBS on this server', () => {
  it('on: switch checked, state, restart, the link and the auto go-live line', () => {
    const out = settings(snap(st()));
    expect(out).toContain('CTD OBS on this server');
    expect(out).toContain('Relay Pro Max');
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
  });

  it('health lines', () => {
    expect(serverObsHealth(st({ restarts: 0 }))).toBe('Running.');
    expect(serverObsHealth(st({ restarts: 1 }))).toContain('once');
    expect(serverObsHealth(st({ state: 'stopped', problem: null }))).toBe('CTD OBS can’t run. The server log says why.');
    expect(serverObsHealth(off)).toBe('Off.');
  });

  it('auto go-live note uses the profile id when the name is unknown', () => {
    expect(autoGoLiveNote(false, 'gone', profileName)?.text).toContain('Auto go-live is off for gone');
    expect(autoGoLiveNote(null, 'default', profileName)).toBeNull();
  });
});
