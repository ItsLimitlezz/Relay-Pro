// A stand-in for R1's CTD OBS supervisor (obs.ts) as the /obs/ proxy sees it: its web port, the
// real 'ctd-obs' signer over a secret file, and a status the test controls.

import type { User } from '../../../shared/types.js';
import { createObsIdentity } from './identity.js';
import type { Obs, ObsStatus } from './obs.js';

export interface FakeObsOptions {
  webPort: number;
  identityFile: string;
  users: () => readonly Pick<User, 'id' | 'role' | 'createdAt'>[];
  /** null: switched off (enabled false). Default: running. */
  status?: () => { state: string; restarts?: number } | null;
  overlayIdentityFile?: string;
}

export function fakeObs(opts: FakeObsOptions): Obs {
  const identity = createObsIdentity({ file: opts.identityFile, users: opts.users, overlayFile: opts.overlayIdentityFile });
  identity.ensure();
  const status = (): ObsStatus => {
    const s = (opts.status ?? (() => ({ state: 'running', restarts: 0 })))();
    return {
      enabled: s !== null,
      forced: false,
      setting: s !== null,
      state: (s?.state ?? 'disabled') as ObsStatus['state'],
      pid: null,
      webPort: opts.webPort,
      wsPort: 4455,
      profileId: 'default',
      restarts: s?.restarts ?? 0,
      lastExit: null,
      problem: null,
      since: new Date(0).toISOString(),
      health: null,
    };
  };
  return {
    config: { webPort: opts.webPort, identityFile: opts.identityFile } as Obs['config'],
    identity,
    start: () => {},
    stop: async () => {},
    setEnabled: async () => status(),
    startNow: async () => status(),
    stopNow: async () => status(),
    restart: async () => status(),
    status,
    apiStatus: () => ({ enabled: status().enabled, state: status().state, since: status().since, restarts: 0, problem: null, health: null }),
    addChildEnv: () => {},
    wsPassword: () => null,
  };
}
