// Relay Pro Max, the live-safety rule (docs/relay-pro/OBS.md → Auto go-live): CTD OBS on this
// server sends all the time, so for the profile it feeds auto go-live is OFF unless someone turned
// it on for that profile. Every profile it does not feed, and every instance without CTD OBS,
// keeps its own setting (on unless turned off) and behaves as before.
// With the real go-live engines (registry.ts, orchestrator.ts) and R1's real CTD OBS service
// (createObs: never started here, so no process, no file), bound as main() binds it.

import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, Destination } from '../../../shared/types.js';
import { parseObsHealth } from '../studio/obs-health.js';
import { bindObs, createObs, OBS_SETTINGS_KEY, serverObsFeedChanged, serverObsFeeds, type Obs } from '../studio/obs.js';
import { waitFor } from '../studio/test-helpers.js';
import { dest, driver, flush, harness, prepared, profile, type Harness } from './test-helpers.js';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

const CLUB = profile('club', 'DPRTMNT', { createdAt: '2026-02-01T00:00:00.000Z' });
const OWN = 'session.autoGoLive';
const FOR_OBS = 'session.autoGoLiveObs';
const FORCED = { RELAY_PRO_OBS: '1' };

function rig(opts: { settings?: Record<string, unknown>; profiles?: boolean } = {}) {
  const prepare = vi.fn(async (_d: Destination, _a: Account | null, _title: string) => prepared());
  const h = harness({
    dests: [dest('d1'), ...(opts.profiles ? [dest('c1', { profileId: 'club' })] : [])],
    drivers: [driver('custom', { prepare })],
    ...(opts.profiles ? { profiles: [CLUB] } : {}),
    ...(opts.settings ? { settings: opts.settings } : {}),
  });
  return { h, prepare };
}

/** R1's CTD OBS service for these services, as main() makes and binds it; never started. */
function bind(h: Harness, env: NodeJS.ProcessEnv = {}): Obs {
  const obs = createObs({ config: { dataDir: path.join(os.tmpdir(), 'relay-obs-never-made'), logLevel: 'info' }, log: pino({ level: 'silent' }), env, settings: h.services.repos.settings });
  bindObs(h.services, obs);
  return obs;
}

/**
 * The same service started, as main() starts it once Relay listens, over a child process that does
 * nothing (no program is run). For what only a start of the child decides: the profile it is told.
 */
async function bindStarted(h: Harness, env: NodeJS.ProcessEnv, dataDir: string): Promise<Obs> {
  let pid = 81_000;
  const obs = createObs({
    config: { dataDir, logLevel: 'info' },
    log: pino({ level: 'silent' }),
    env,
    settings: h.services.repos.settings,
    healthIntervalMs: 20,
    fetchHealth: async () => parseObsHealth({ ok: true, obs: 'running', outputs: { landscape: 'live', vertical: 'live' }, fps: 30, cpu: 5, skippedFrames: 0 }, '2026-12-16T00:00:00.000Z'),
    supervisor: {
      command: process.execPath,
      readyIntervalMs: 5,
      spawn: () => {
        const child = Object.assign(new EventEmitter(), { pid: pid++, stdout: new PassThrough(), stderr: new PassThrough() });
        Object.assign(child, { kill: () => (setImmediate(() => child.emit('exit', 0, null)), true) });
        return child as unknown as ChildProcess;
      },
    },
  });
  bindObs(h.services, obs);
  obs.start();
  await waitFor(() => obs.status().state === 'running', 5000, 'CTD OBS to run');
  return obs;
}

/** Relay starts again: the same saved settings, new engines, CTD OBS as `env` says. */
function restart(before: Harness, env: NodeJS.ProcessEnv, opts: { profiles?: boolean } = {}) {
  const next = rig({ settings: Object.fromEntries(before.settings), ...opts });
  const obs = bind(next.h, env);
  return { ...next, obs };
}

describe('a fresh instance with RELAY_PRO_OBS=1 (forced on, the setting never touched)', () => {
  it('auto go-live is off for the profile CTD OBS runs from the first answer, and a feed never starts the show', async () => {
    const { h, prepare } = rig();
    const obs = bind(h, FORCED);
    expect(obs.status()).toMatchObject({ enabled: true, forced: true, setting: false, profileId: 'default' });
    expect(h.orch.state().autoGoLive).toBe(false); // before init, before anything was switched
    await h.registry.init();
    expect(h.orch.state().autoGoLive).toBe(false);

    h.media.set('landscape', true); // CTD OBS starts sending
    h.media.set('vertical', true);
    await flush();
    expect(h.orch.state().status).toBe('offline');
    expect(prepare).not.toHaveBeenCalled();
    expect(h.pushes.starts).toEqual([]);
    // Nothing was written on anyone's behalf: the profile's own setting is as it was (not there).
    expect([...h.settings.keys()]).toEqual([]);
  });

  it('a feed that is already there when Relay starts does not start the show either', async () => {
    const { h, prepare } = rig();
    bind(h, FORCED);
    h.media.preset('landscape', true);
    await h.registry.init();
    await flush();
    expect(h.orch.state()).toMatchObject({ status: 'offline', autoGoLive: false });
    expect(prepare).not.toHaveBeenCalled();
  });

  it('Go live still works: off means the operator presses it', async () => {
    const { h, prepare } = rig();
    bind(h, FORCED);
    await h.registry.init();
    h.media.set('landscape', true);
    await flush();
    await h.orch.start('manual');
    await flush();
    expect(h.orch.state().status).toBe('live');
    expect(prepare).toHaveBeenCalledTimes(1);
  });
});

describe('without CTD OBS nothing changes', () => {
  it.each([
    ['no CTD OBS bound at all', null],
    ['CTD OBS bound, switched off', {}],
    ['RELAY_PRO_OBS=0', { RELAY_PRO_OBS: '0' }],
  ] as const)('%s: auto go-live is on by default and a feed starts the show', async (_name, env) => {
    const { h, prepare } = rig();
    if (env) bind(h, env);
    expect(serverObsFeeds(h.services, 'default')).toBe(env ? false : null);
    expect(h.orch.state().autoGoLive).toBe(true);
    await h.registry.init();
    h.media.set('landscape', true);
    await flush();
    expect(h.orch.state().status).toBe('live');
    expect(prepare).toHaveBeenCalledTimes(1);
    expect([...h.settings.keys()]).toEqual([]); // nothing saved
  });

  it('the profile’s own setting is saved and read exactly as before, with and without `confirm`-less callers', async () => {
    const { h } = rig({ settings: { [OWN]: false } });
    bind(h, {});
    expect(h.orch.state().autoGoLive).toBe(false);
    h.orch.setAutoGoLive(true);
    expect(h.settings.get(OWN)).toBe(true);
    expect(h.settings.has(FOR_OBS)).toBe(false);
    h.orch.setAutoGoLive(false);
    expect(h.settings.get(OWN)).toBe(false);
    expect(h.settings.has(FOR_OBS)).toBe(false);
  });
});

describe('only the profile CTD OBS runs', () => {
  it('the default profile by default; CTD_OBS_RELAY_PROFILE names another', async () => {
    const one = rig({ profiles: true });
    bind(one.h, FORCED);
    expect(one.h.orch.state().autoGoLive).toBe(false);
    expect(one.h.registry.get('club').state().autoGoLive).toBe(true);

    const two = rig({ profiles: true });
    const obs = bind(two.h, { ...FORCED, CTD_OBS_RELAY_PROFILE: ' club ' });
    expect(obs.status().profileId).toBe('club');
    expect(two.h.registry.get('club').state().autoGoLive).toBe(false);
    expect(two.h.orch.state().autoGoLive).toBe(true);
    // Each profile's own OBS still starts its own show; the fed one waits for Go live.
    await two.h.registry.init();
    two.h.media.set('landscape', true, null, 'club');
    two.h.media.set('landscape', true);
    await flush();
    expect(two.h.registry.get('club').state().status).toBe('offline');
    expect(two.h.orch.state().status).toBe('live');
  });

  it('a profile created while CTD OBS is on: off if it is the one CTD OBS runs, its own default (on) otherwise', async () => {
    const { h } = rig();
    bind(h, { ...FORCED, CTD_OBS_RELAY_PROFILE: 'club' }); // named before the profile exists
    await h.registry.init();
    expect(h.orch.state().autoGoLive).toBe(true);
    const other = profile('podcast', 'Podcast');
    for (const p of [CLUB, other]) {
      h.profiles.set(p.id, p);
      await h.registry.add(p);
    }
    expect(h.registry.get('club').state().autoGoLive).toBe(false);
    expect(h.registry.get('podcast').state().autoGoLive).toBe(true);
    h.media.set('landscape', true, null, 'club');
    await flush();
    expect(h.registry.get('club').state().status).toBe('offline');
  });

  it('the profile CTD OBS runs changes (the next lane gives it with addChildEnv; it counts from the child\u2019s next start): the new one is off, the old one has its own setting again', async () => {
    vi.useRealTimers();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-obs-auto-'));
    const { h } = rig({ profiles: true });
    const obs = await bindStarted(h, FORCED, dataDir);
    try {
      await h.registry.init();
      h.orch.setAutoGoLive(true); // turned on for the default profile while CTD OBS feeds it
      expect(h.settings.get(FOR_OBS)).toBe(true);

      let told = 'club';
      obs.addChildEnv(() => ({ CTD_OBS_RELAY_PROFILE: told }));
      // Until the child is started anew it still runs the default profile: nothing changes yet.
      serverObsFeedChanged(h.services);
      expect(obs.status().profileId).toBe('default');
      expect(h.orch.state().autoGoLive).toBe(true);
      expect(h.registry.get('club').state().autoGoLive).toBe(true);

      await obs.restart();
      serverObsFeedChanged(h.services);
      expect(obs.status().profileId).toBe('club');
      expect([obs.feedsProfile('club'), obs.feedsProfile('default')]).toEqual([true, false]);
      expect(h.registry.get('club').state().autoGoLive).toBe(false);
      expect(h.orch.state().autoGoLive).toBe(true); // its own setting (never turned off)
      expect(h.settings.has(FOR_OBS)).toBe(false); // what was chosen for CTD OBS is forgotten with it

      // And back: the default profile starts off again. The earlier choice does not come back by itself.
      told = 'default';
      await obs.restart();
      serverObsFeedChanged(h.services);
      expect(h.orch.state().autoGoLive).toBe(false);
      expect(h.registry.get('club').state().autoGoLive).toBe(true);

      // Stopped by an admin, or unable to run: it is still switched on, so the rule holds.
      await obs.stopNow();
      expect(obs.status()).toMatchObject({ enabled: true, state: 'stopped', profileId: 'default' });
      expect(h.orch.state().autoGoLive).toBe(false);
    } finally {
      await obs.stop();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe('turning it on for that profile is a choice of its own, kept across a restart', () => {
  it('saved apart from the profile’s own setting; it survives Relay restarting while CTD OBS still feeds the profile', async () => {
    const { h } = rig();
    bind(h, FORCED);
    await h.registry.init();
    h.orch.setAutoGoLive(true);
    expect(h.orch.state().autoGoLive).toBe(true);
    expect(h.settings.get(FOR_OBS)).toBe(true);
    expect(h.settings.has(OWN)).toBe(false); // the profile's own setting is not touched

    const again = restart(h, FORCED);
    expect(again.h.orch.state().autoGoLive).toBe(true); // the deliberate choice is not flipped back
    await again.h.registry.init();
    again.h.media.set('landscape', true);
    await flush();
    expect(again.h.orch.state().status).toBe('live');

    // Turned off again: also kept, and the row is gone.
    const third = restart(h, FORCED);
    third.h.orch.setAutoGoLive(false);
    expect(third.h.settings.has(FOR_OBS)).toBe(false);
    expect(restart(third.h, FORCED).h.orch.state().autoGoLive).toBe(false);
  });

  it('a restart never turns it on: off stays off, with the setting toggle as with RELAY_PRO_OBS=1', async () => {
    const { h } = rig({ settings: { [OBS_SETTINGS_KEY]: { enabled: true } } });
    bind(h, {});
    expect(h.orch.state().autoGoLive).toBe(false);
    for (const env of [{}, FORCED, {}]) expect(restart(h, env).h.orch.state().autoGoLive).toBe(false);
  });

  it('the profile’s own "on", saved before CTD OBS was there, is not that choice', async () => {
    const { h, prepare } = rig({ settings: { [OWN]: true } });
    bind(h, FORCED);
    await h.registry.init();
    expect(h.orch.state().autoGoLive).toBe(false);
    h.media.set('landscape', true);
    await flush();
    expect(prepare).not.toHaveBeenCalled();
    expect(h.settings.get(OWN)).toBe(true); // and it is left alone
  });

  it('the choice ends when CTD OBS no longer feeds the profile: a restart without it forgets it, and it is not back when CTD OBS returns', async () => {
    const { h } = rig({ settings: { [OWN]: false } });
    bind(h, FORCED);
    h.orch.setAutoGoLive(true);
    expect(h.settings.get(FOR_OBS)).toBe(true);

    const without = restart(h, {}); // RELAY_PRO_OBS removed
    expect(without.h.orch.state().autoGoLive).toBe(false); // the profile's own setting (off here)
    expect(without.h.settings.has(FOR_OBS)).toBe(false);
    expect(without.h.settings.get(OWN)).toBe(false);

    const back = restart(without.h, FORCED);
    expect(back.h.orch.state().autoGoLive).toBe(false);
  });

  it('with no CTD OBS bound (a tool, a test) nothing is known, so nothing is forgotten', async () => {
    const { h } = rig({ settings: { [FOR_OBS]: true } });
    expect(h.orch.state().autoGoLive).toBe(true); // the profile's own default
    expect(h.settings.get(FOR_OBS)).toBe(true);
  });

  it('LIVE SAFETY: turning it on while CTD OBS is already sending starts NOTHING; it arms for the next time CTD OBS starts sending', async () => {
    const { h, prepare } = rig();
    bind(h, FORCED);
    await h.registry.init();
    h.media.set('landscape', true);
    h.media.set('vertical', true);
    await flush();
    expect(h.orch.state().status).toBe('offline');

    h.orch.setAutoGoLive(true);
    await flush();
    expect(h.orch.state()).toMatchObject({ status: 'offline', autoGoLive: true, autoGoLiveWaits: true });
    expect(prepare).not.toHaveBeenCalled();

    // One input dropping and returning is not "CTD OBS starts sending": the other never stopped.
    h.media.set('vertical', false);
    await flush();
    h.media.set('vertical', true);
    await flush();
    expect(h.orch.state()).toMatchObject({ status: 'offline', autoGoLiveWaits: true });
    expect(prepare).not.toHaveBeenCalled();

    // CTD OBS stops sending altogether (a restart): armed for real now, and still nothing started.
    h.media.set('landscape', false);
    h.media.set('vertical', false);
    await flush();
    expect(h.orch.state().status).toBe('offline');
    expect(h.orch.state().autoGoLiveWaits).toBeUndefined();
    expect(prepare).not.toHaveBeenCalled();

    // It starts sending again: that is what auto go-live was turned on for.
    h.media.set('landscape', true);
    await flush();
    expect(h.orch.state().status).toBe('live');
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it('turned on while CTD OBS sends nothing: nothing to wait out, the first start of sending goes live', async () => {
    const { h, prepare } = rig();
    bind(h, FORCED);
    await h.registry.init();
    h.orch.setAutoGoLive(true);
    await flush();
    expect(h.orch.state()).toMatchObject({ status: 'offline', autoGoLive: true });
    expect(h.orch.state().autoGoLiveWaits).toBeUndefined();
    h.media.set('landscape', true);
    await flush();
    expect(h.orch.state().status).toBe('live');
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it('turning it off again while it waits forgets the wait; a profile CTD OBS does not feed is as it always was', async () => {
    const { h, prepare } = rig();
    bind(h, FORCED);
    await h.registry.init();
    h.media.set('landscape', true);
    await flush();
    h.orch.setAutoGoLive(true);
    h.orch.setAutoGoLive(false);
    await flush();
    expect(h.orch.state()).toMatchObject({ status: 'offline', autoGoLive: false });
    expect(h.orch.state().autoGoLiveWaits).toBeUndefined();
    expect(prepare).not.toHaveBeenCalled();

    // No CTD OBS on this server: turning it on while a desktop OBS streams starts the show, as before.
    const plain = rig({ settings: { [OWN]: false } });
    await plain.h.registry.init();
    plain.h.media.set('landscape', true);
    await flush();
    plain.h.orch.setAutoGoLive(true);
    await flush();
    expect(plain.h.orch.state().status).toBe('live');
    expect(plain.h.orch.state().autoGoLiveWaits).toBeUndefined();
  });
});

describe('the switch while Relay runs (PUT /api/system/obs → setEnabled, then serverObsFeedChanged)', () => {
  it('switched on: off for that profile, the dashboards are told, and nothing starts though a feed is online', async () => {
    const { h, prepare } = rig({ settings: { [OWN]: false } });
    const obs = bind(h, {});
    await h.registry.init();
    h.orch.setAutoGoLive(true); // the profile's own setting: on
    h.orch.setAutoGoLive(false);
    h.media.set('landscape', true); // a feed is there, auto go-live off: offline
    await flush();
    h.orch.setAutoGoLive(true);
    await flush();
    await h.orch.stop();
    await flush();
    expect(h.orch.state()).toMatchObject({ status: 'offline', autoGoLive: true });
    prepare.mockClear();
    const events = h.sessionEvents.length;

    await obs.setEnabled(true);
    serverObsFeedChanged(h.services);
    expect(h.orch.state().autoGoLive).toBe(false);
    expect(h.sessionEvents.length).toBe(events + 1);
    expect(h.sessionEvents.at(-1)).toMatchObject({ profileId: 'default', autoGoLive: false, status: 'offline' });
    expect(h.settings.get(OWN)).toBe(true); // the profile's own setting was not written
    h.media.set('landscape', false);
    await flush();
    h.media.set('landscape', true); // CTD OBS starts sending
    await flush();
    expect(h.orch.state().status).toBe('offline');
    expect(prepare).not.toHaveBeenCalled();
  });

  it('switched off: the profile’s own setting counts again, the dashboards are told, and nothing starts because of the switch', async () => {
    const { h, prepare } = rig({ settings: { [OBS_SETTINGS_KEY]: { enabled: true } } });
    const obs = bind(h, {});
    await h.registry.init();
    h.media.set('landscape', true);
    await flush();
    expect(h.orch.state()).toMatchObject({ status: 'offline', autoGoLive: false });
    const events = h.sessionEvents.length;

    await obs.setEnabled(false);
    serverObsFeedChanged(h.services);
    expect(h.orch.state().autoGoLive).toBe(true); // its own setting, on by default: as before CTD OBS
    expect(h.sessionEvents.length).toBe(events + 1);
    await flush();
    expect(h.orch.state().status).toBe('offline'); // the feed that is still there starts nothing
    expect(prepare).not.toHaveBeenCalled();
    // The next time OBS starts sending, it does: an instance without CTD OBS, as it always was.
    h.media.set('landscape', false);
    await flush();
    h.media.set('landscape', true);
    await flush();
    expect(h.orch.state().status).toBe('live');
  });

  it('switched off and on again: the choice made for CTD OBS is not back', async () => {
    const { h } = rig({ settings: { [OBS_SETTINGS_KEY]: { enabled: true } } });
    const obs = bind(h, {});
    h.orch.setAutoGoLive(true);
    await obs.setEnabled(false);
    serverObsFeedChanged(h.services);
    expect(h.settings.has(FOR_OBS)).toBe(false);
    await obs.setEnabled(true);
    serverObsFeedChanged(h.services);
    expect(h.orch.state().autoGoLive).toBe(false);
  });

  it('a call that is missed changes nothing about the rule: the engine looks by itself', async () => {
    const { h, prepare } = rig();
    const obs = bind(h, {});
    await h.registry.init();
    await obs.setEnabled(true); // nobody says so
    h.media.set('landscape', true);
    await flush();
    expect(h.orch.state()).toMatchObject({ status: 'offline', autoGoLive: false });
    expect(prepare).not.toHaveBeenCalled();
  });
});

describe('never changed while that profile is going live, live or ending', () => {
  it('CTD OBS switched on during a show: auto go-live stays as it is until the show has ended, then it is off', async () => {
    const end = vi.fn(async () => {});
    const prepare = vi.fn(async () => prepared({ end }));
    const h = harness({ dests: [dest('d1')], drivers: [driver('custom', { prepare })] });
    const obs = bind(h, {});
    await h.registry.init();
    h.media.set('landscape', true); // a desktop OBS: auto go-live (on) starts the show
    await flush();
    h.pushes.running('d1');
    await flush();
    expect(h.orch.state()).toMatchObject({ status: 'live', autoGoLive: true });
    const events = h.sessionEvents.length;

    await obs.setEnabled(true);
    serverObsFeedChanged(h.services);
    expect(serverObsFeeds(h.services, 'default')).toBe(true);
    expect(h.orch.state()).toMatchObject({ status: 'live', autoGoLive: true });
    expect(h.sessionEvents.length).toBe(events); // nothing to tell: nothing changed

    await h.orch.stop();
    await flush();
    const during = h.sessionEvents.slice(events);
    expect(during.filter((s) => s.status !== 'offline').every((s) => s.autoGoLive === true)).toBe(true);
    expect(during.some((s) => s.status === 'stopping')).toBe(true);
    expect(h.orch.state()).toMatchObject({ status: 'offline', autoGoLive: false });
    // The feed is still there and comes again: no show starts by itself now.
    prepare.mockClear();
    h.media.set('landscape', false);
    await flush();
    h.media.set('landscape', true);
    await flush();
    expect(h.orch.state().status).toBe('offline');
    expect(prepare).not.toHaveBeenCalled();
  });

  it('CTD OBS switched off during a show it feeds: the choice made for it holds until the show has ended', async () => {
    const { h } = rig({ settings: { [OBS_SETTINGS_KEY]: { enabled: true }, [OWN]: false } });
    const obs = bind(h, {});
    await h.registry.init();
    h.orch.setAutoGoLive(true); // chosen for CTD OBS
    h.media.set('landscape', true);
    await flush();
    expect(h.orch.state()).toMatchObject({ status: 'live', autoGoLive: true });

    await obs.setEnabled(false);
    serverObsFeedChanged(h.services);
    expect(h.orch.state()).toMatchObject({ status: 'live', autoGoLive: true });
    expect(h.settings.get(FOR_OBS)).toBe(true); // not forgotten under a live show

    await h.orch.stop();
    await flush();
    expect(h.orch.state()).toMatchObject({ status: 'offline', autoGoLive: false }); // its own setting: off
    expect(h.settings.has(FOR_OBS)).toBe(false);
  });

  it('a show started by hand while CTD OBS is pointed at another profile mid-way is not touched either', async () => {
    vi.useRealTimers();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-obs-auto-'));
    const { h } = rig({ profiles: true });
    const obs = await bindStarted(h, FORCED, dataDir);
    try {
      await h.registry.init();
      await h.orch.start('manual');
      await flush();
      expect(h.orch.state()).toMatchObject({ status: 'live', autoGoLive: false });
      obs.addChildEnv(() => ({ CTD_OBS_RELAY_PROFILE: 'club' }));
      await obs.restart();
      serverObsFeedChanged(h.services);
      expect(obs.feedsProfile('default')).toBe(false);
      expect(h.orch.state().autoGoLive).toBe(false); // would be its own "on": not under a live show
      await h.orch.stop();
      await flush();
      expect(h.orch.state().autoGoLive).toBe(true);
    } finally {
      await obs.stop();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
