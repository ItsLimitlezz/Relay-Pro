// Relay Pro Max: CTD OBS on this server — dashboard card, Settings → OBS card, "CTD OBS" nav item, helpers.

import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { offServerObsStatus, type ServerObsResponse, type ServerObsStatus } from '@shared/server-obs';
import { ServerObsSettingsView } from '../pages/settings/ServerObsSettingsCard';
import { formatCount, formatCpu, formatFps, outputTarget, restartQuestion, serverObsHealth, serverObsOn, turnOffQuestion, type ServerObsSnapshot } from '../state/server-obs';
import { ObsNavLink } from './AppShell';
import { ServerObsCardView } from './ServerObsCard';

const noop = () => undefined;
const names: Record<string, string> = { default: 'Main', p2: 'Podcast' };
const profileName = (id: string) => names[id] ?? null;

const running: ServerObsStatus = {
  enabled: true,
  state: 'running',
  fps: 59.94,
  cpu: 23.4,
  skippedFrames: 1234,
  outputs: {
    landscape: { active: true, profileId: 'default', feed: 'landscape' },
    vertical: { active: false, profileId: 'p2', feed: 'vertical' },
  },
  restarts: 2,
  lastError: null,
};

function resp(status: Partial<ServerObsStatus> = {}, over: Partial<ServerObsResponse> = {}): ServerObsResponse {
  return { setting: true, envForced: false, available: true, status: { ...running, ...status }, ...over };
}
const snap = (data: ServerObsResponse | null, error: string | null = null): ServerObsSnapshot => ({ data, error, loading: false });

const card = (s: ServerObsSnapshot, isAdmin = true) =>
  renderToStaticMarkup(<ServerObsCardView snap={s} isAdmin={isAdmin} profileName={profileName} onRestart={noop} />);
const settings = (s: ServerObsSnapshot, initialAsk = false) =>
  renderToStaticMarkup(
    <ServerObsSettingsView snap={s} saving={false} profileName={profileName} onToggle={noop} onRestart={noop} onRetry={noop} initialAsk={initialAsk} />,
  );

describe('dashboard card: CTD OBS on this server', () => {
  it('running: health, fps, CPU, skipped frames, outputs → profile inputs, Open CTD OBS at /obs/', () => {
    const out = card(snap(resp()));
    expect(out).toContain('CTD OBS on this server');
    expect(out).toContain('Relay Pro Max');
    expect(out).toContain('Running');
    expect(out).toContain('Restarted 2 times since Relay started.');
    expect(out).toContain('59.9 fps');
    expect(out).toContain('23%');
    expect(out).toContain('1,234');
    expect(out).toContain('Main · landscape input');
    expect(out).toContain('Podcast · vertical input');
    expect(out).toContain('Sending');
    expect(out).toContain('Idle');
    expect(out).toContain('href="/obs/"');
    expect(out).toContain('Open CTD OBS');
    expect(out).toContain('Restart CTD OBS');
  });

  it('hidden while off, and while the status has never loaded', () => {
    expect(card(snap(resp({ ...offServerObsStatus(false) }, { setting: false })))).toBe('');
    expect(card(snap(null))).toBe('');
    expect(card(snap(null, 'Network error'))).toBe('');
  });

  it('crashed: the error as an alert, numbers blanked, restart offered to admins only', () => {
    const out = card(snap(resp({ state: 'crashed', lastError: 'the GPU driver is missing' })));
    expect(out).toContain('Crashed');
    expect(out).toContain('role="alert"');
    expect(out).toContain('CTD OBS stopped: the GPU driver is missing');
    expect(out).not.toContain('59.9 fps');
    expect(out).toContain('Restart CTD OBS');
    expect(card(snap(resp({ state: 'crashed' })), false)).not.toContain('Restart CTD OBS');
  });

  it('starting and no outputs: says so plainly', () => {
    const out = card(snap(resp({ state: 'starting', outputs: { landscape: null, vertical: null } })));
    expect(out).toContain('Starting CTD OBS…');
    expect(out).toContain('Not feeding a profile');
  });

  it('a failed refresh keeps the last status and says so', () => {
    expect(card(snap(resp(), 'Network error'))).toContain('Couldn’t refresh: Network error. Showing the last known status.');
  });

  it('on but no CTD OBS in the image: no stats, no link', () => {
    const out = card(snap(resp({ ...offServerObsStatus(true) }, { available: false })));
    expect(out).toContain('can’t run CTD OBS');
    expect(out).not.toContain('href="/obs/"');
    expect(out).not.toContain('Frame rate');
  });
});

describe('live safety: turning off and restarting while sending', () => {
  it('asks before turning off only while an output is sending, naming it', () => {
    expect(turnOffQuestion(running, profileName)).toBe('Turn off CTD OBS? It stops the landscape output feeding Main now.');
    const both = { ...running, outputs: { ...running.outputs, vertical: { active: true, profileId: 'p2', feed: 'vertical' as const } } };
    expect(turnOffQuestion(both, profileName)).toBe('Turn off CTD OBS? It stops the landscape output feeding Main and the vertical output feeding Podcast now.');
    const idle = { ...running, outputs: { landscape: { ...running.outputs.landscape!, active: false }, vertical: null } };
    expect(turnOffQuestion(idle, profileName)).toBeNull();
    expect(turnOffQuestion({ ...running, state: 'crashed' }, profileName)).toBeNull();
  });

  it('the turn-off question renders as an alertdialog with Turn off / Cancel', () => {
    const out = settings(snap(resp()), true);
    expect(out).toContain('role="alertdialog"');
    expect(out).toContain('It stops the landscape output feeding Main now.');
    expect(out).toContain('Turn off');
    expect(out).toContain('Cancel');
    expect(settings(snap(resp()))).not.toContain('role="alertdialog"');
  });

  it('restart says what it drops while sending', () => {
    expect(restartQuestion(running)).toBe('Restart CTD OBS? Its outputs stop for a few seconds.');
    expect(restartQuestion({ ...running, outputs: { landscape: null, vertical: null } })).toBe('Restart CTD OBS now?');
  });

  it('an active output feeding no profile reads Sending on the card', () => {
    const out = card(snap(resp({ outputs: { landscape: { active: true, profileId: null, feed: null }, vertical: null } })));
    expect(out).toContain('Not feeding a profile');
    expect(out).toContain('Sending');
  });
});

describe('Settings → OBS → CTD OBS on this server', () => {
  it('on: switch checked, state, restart and the link', () => {
    const out = settings(snap(resp()));
    expect(out).toContain('CTD OBS on this server');
    expect(out).toContain('Relay Pro Max');
    expect(out).toContain('role="switch"');
    expect(out).toContain('aria-checked="true"');
    expect(out).toContain('Run CTD OBS on this server');
    expect(out).toContain('Running');
    expect(out).toContain('Restart CTD OBS');
    expect(out).toContain('href="/obs/"');
  });

  it('off (the default): switch unchecked, no restart', () => {
    const out = settings(snap(resp({ ...offServerObsStatus(false) }, { setting: false })));
    expect(out).toContain('aria-checked="false"');
    expect(out).toContain('Off unless you turn it on.');
    expect(out).not.toContain('Restart CTD OBS');
  });

  it('RELAY_PRO_OBS=1: the switch is on and can’t be turned off here', () => {
    const out = settings(snap(resp({}, { setting: false, envForced: true })));
    expect(out).toContain('aria-checked="true"');
    expect(out).toMatch(/role="switch"[^>]*disabled=""/);
    expect(out).toContain('RELAY_PRO_OBS=1');
  });

  it('loading and error states', () => {
    expect(settings({ data: null, error: null, loading: true })).toContain('Loading…');
    const err = settings(snap(null, 'Network error'));
    expect(err).toContain('Couldn’t load CTD OBS on this server: Network error');
    expect(err).toContain('Try again');
  });

  it('never shows addresses: only the /obs/ path', () => {
    expect(settings(snap(resp()))).not.toMatch(/https?:\/\//);
    expect(card(snap(resp()))).not.toMatch(/https?:\/\//);
  });
});

describe('"CTD OBS" nav item and helpers', () => {
  it('nav item is a full-page link to /obs/', () => {
    const out = renderToStaticMarkup(<ObsNavLink />);
    expect(out).toContain('href="/obs/"');
    expect(out).toContain('>CTD OBS<');
  });

  it('serverObsOn follows the effective on/off', () => {
    expect(serverObsOn(resp())).toBe(true);
    expect(serverObsOn(resp({ enabled: false }))).toBe(false);
    expect(serverObsOn(null)).toBe(false);
  });

  it('formats unknown numbers as a dash', () => {
    expect(formatFps(null)).toBe('—');
    expect(formatCpu(Number.NaN)).toBe('—');
    expect(formatCount(null)).toBe('—');
    expect(formatFps(30)).toBe('30 fps');
  });

  it('health and output lines', () => {
    expect(serverObsHealth({ ...running, restarts: 0 }, true)).toBe('Running.');
    expect(serverObsHealth({ ...running, restarts: 1 }, true)).toContain('once');
    expect(serverObsHealth({ ...running, state: 'crashed', lastError: null }, true)).toBe('CTD OBS stopped unexpectedly.');
    expect(serverObsHealth(offServerObsStatus(true), true)).toContain('isn’t running yet');
    expect(outputTarget({ active: true, profileId: 'gone', feed: 'vertical' }, profileName).text).toBe('gone · vertical input');
    // A live output with no profile is still sending, never idle.
    expect(outputTarget({ active: true, profileId: null, feed: null }, profileName)).toEqual({ text: 'Not feeding a profile', active: true });
    expect(outputTarget(null, profileName)).toEqual({ text: 'Not feeding a profile', active: false });
  });
});
