// Relay Pro MAX: with CTD OBS on the server on, auto go-live defaults to off for a profile fed by the
// local OBS; turning it on is an explicit per-profile choice (docs/SRT.md → CTD OBS on the server).

import { describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import { bindObsLocal, ObsLocal } from '../media/obs-local.js';
import { memorySecrets } from '../media/test-helpers.js';
import { bindObs, type Obs } from '../studio/obs.js';
import { dest, driver, flush, harness, prepared } from './test-helpers.js';

function setup(opts: { serverOn: boolean; marked: boolean; settings?: Record<string, unknown> }) {
  const prepare = vi.fn(async () => prepared());
  const h = harness({ dests: [dest('d1')], drivers: [driver('custom', { prepare })], ...(opts.settings ? { settings: opts.settings } : {}) });
  const obsLocal = new ObsLocal({
    secrets: memorySecrets(),
    settings: { get: (k, f) => (h.settings.has(k) ? (h.settings.get(k) as never) : f), set: (k, v) => void h.settings.set(k, v), delete: (k) => void h.settings.delete(k) },
    log: pino({ level: 'silent' }),
  });
  bindObsLocal(h.services, obsLocal);
  let on = opts.serverOn;
  bindObs(h.services, { status: () => ({ enabled: on }) } as unknown as Obs);
  return { h, prepare, obsLocal, setServer: (v: boolean) => (on = v) };
}

describe('auto go-live with CTD OBS on the server', () => {
  it('is off by default for a profile CTD OBS (server) feeds, even though the switch is on', async () => {
    const { h, prepare, obsLocal } = setup({ serverOn: true, marked: true });
    await obsLocal.setMarked('default', { landscape: true });
    await h.orch.init();
    expect(h.orch.state().autoGoLive).toBe(false);
    h.media.set('landscape', true);
    await flush();
    expect(h.orch.state().status).toBe('offline');
    expect(prepare).not.toHaveBeenCalled();
  });

  it('an explicit choice while fed by CTD OBS turns it on (and is remembered per profile)', async () => {
    const { h, prepare, obsLocal } = setup({ serverOn: true, marked: true });
    await obsLocal.setMarked('default', { landscape: true });
    await h.orch.init();
    h.orch.setAutoGoLive(true);
    expect(h.settings.get('session.autoGoLiveLocalObs')).toBe(true);
    expect(h.orch.state().autoGoLive).toBe(true);
    h.media.set('landscape', true);
    await flush();
    expect(h.orch.state().status).toBe('live');
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it('a stored "on" from before CTD OBS fed the profile does not count as that choice', async () => {
    const { h, obsLocal } = setup({ serverOn: true, marked: true, settings: { 'session.autoGoLive': true } });
    await obsLocal.setMarked('default', { vertical: true });
    await h.orch.init();
    expect(h.orch.state().autoGoLive).toBe(false);
    h.orch.setAutoGoLive(false);
    expect(h.settings.get('session.autoGoLiveLocalObs')).toBe(false);
    expect(h.orch.state().autoGoLive).toBe(false);
  });

  it('changes nothing while server mode is off or no input is marked', async () => {
    const off = setup({ serverOn: false, marked: true });
    await off.obsLocal.setMarked('default', { landscape: true });
    await off.h.orch.init();
    expect(off.h.orch.state().autoGoLive).toBe(true);

    const unmarked = setup({ serverOn: true, marked: false });
    await unmarked.h.orch.init();
    expect(unmarked.h.orch.state().autoGoLive).toBe(true);
    unmarked.h.media.set('landscape', true);
    await flush();
    expect(unmarked.h.orch.state().status).toBe('live');
  });

  it('re-reports the session when inputs are marked', async () => {
    const { h, obsLocal } = setup({ serverOn: true, marked: false });
    await h.orch.init();
    const before = h.sessionEvents.length;
    await obsLocal.setMarked('default', { landscape: true });
    expect(h.sessionEvents.length).toBeGreaterThan(before);
    expect(h.sessionEvents.at(-1)?.autoGoLive).toBe(false);
  });
});
