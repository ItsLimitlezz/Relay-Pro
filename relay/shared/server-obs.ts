// CTD OBS on this server (Relay Pro Max): CTD OBS runs headless inside the image as a child process
// Relay supervises. Shared by the server (server/src/server-obs/) and the web UI (Settings → OBS,
// the dashboard card, the "OBS" nav item).
//
// `ServerObsStatus` is the `obs` block of GET /api/v1/status (R1, additive). The supervisor owns
// the data; the web UI reads it through GET /api/obs/server with a Relay sign-in.

import type { Feed } from './types.js';

/** Product name shown where the server-OBS feature appears (working name). */
export const SERVER_OBS_PRODUCT = 'Relay Pro Max';

/** Where CTD OBS Web is reached, through Relay's sign-in. */
export const SERVER_OBS_PATH = '/obs/';

/** Environment variable that turns server mode on regardless of the setting ("1"). */
export const SERVER_OBS_ENV = 'RELAY_PRO_OBS';

export type ServerObsState = 'running' | 'starting' | 'crashed' | 'off';

/** One CTD OBS output and the profile input it feeds (null when it feeds none). */
export interface ServerObsOutput {
  /** Whether the output is sending now. */
  active: boolean;
  /** The profile whose ingest it sends to. */
  profileId: string | null;
  /** Which of that profile's inputs. */
  feed: Feed | null;
}

/** The `obs` block of GET /api/v1/status. */
export interface ServerObsStatus {
  enabled: boolean;
  state: ServerObsState;
  /** Frames per second CTD OBS renders (null while unknown). */
  fps: number | null;
  /** CTD OBS's CPU use in percent (null while unknown). */
  cpu: number | null;
  /** Frames skipped by the encoder since it started. */
  skippedFrames: number | null;
  outputs: { landscape: ServerObsOutput | null; vertical: ServerObsOutput | null };
  /** Restarts since Relay started. */
  restarts: number;
  /** Plain words; never contains addresses, keys or tokens. */
  lastError: string | null;
}

/** GET /api/obs/server [user]; PUT /api/obs/server [admin] { enabled }; POST /api/obs/restart [admin]. */
export interface ServerObsResponse {
  /** The Settings switch. */
  setting: boolean;
  /** RELAY_PRO_OBS=1: on whatever the setting says (the switch can't turn it off). */
  envForced: boolean;
  /** Whether this server can run CTD OBS at all (a supervisor is present). */
  available: boolean;
  status: ServerObsStatus;
}

export function offServerObsStatus(enabled = false): ServerObsStatus {
  return {
    enabled,
    state: 'off',
    fps: null,
    cpu: null,
    skippedFrames: null,
    outputs: { landscape: null, vertical: null },
    restarts: 0,
    lastError: null,
  };
}
