// GET /api/system/studio (web UI, any signed-in user): Relay Pro's Studio, the overlays and shows
// that Relay runs beside itself (server/src/studio/supervisor.ts makes it). Settings › About shows
// it; a Studio that stays down is also one of Relay's issues (kind studio.down, docs/API.md §17.2).

export type StudioRunState = 'starting' | 'running' | 'restarting' | 'stopped' | 'disabled';

export interface StudioStatusResponse {
  /** `disabled`: switched off, or it could not be set up (then `problem` says why). */
  state: StudioRunState;
  pid: number | null;
  /** null when this Relay has no Studio at all. */
  port: number | null;
  /** Restarts since Relay started (not counting the first start). */
  restarts: number;
  lastExit: { code: number | null; signal: string | null; at: string; uptimeMs: number } | null;
  /** Why it is stopped or disabled when that isn't by choice; null otherwise. For the log, not for showing: it can name paths. */
  problem: string | null;
  /** When the state last changed (ISO 8601); null when this Relay has no Studio at all. */
  since: string | null;
}
