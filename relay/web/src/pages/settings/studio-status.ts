// The "Overlays and shows" row of Settings › About: the Studio's state (GET /api/system/studio) in
// plain words. The server's own `problem` text is never shown: it can name paths and settings, and
// Relay's log has it.

import type { StudioStatusResponse } from '@shared/studio-status';
import type { Tone } from '../../components/utils';

export interface StudioStatusLine {
  tone: Tone;
  /** The state in a word or two: "Running". */
  label: string;
  /** What to know or do about it; null when there is nothing to add. */
  detail: string | null;
}

const restartsText = (n: number): string => (n === 1 ? 'Restarted once since Relay started.' : `Restarted ${n} times since Relay started.`);

export function studioStatusLine(s: Pick<StudioStatusResponse, 'state' | 'restarts' | 'problem'>): StudioStatusLine {
  switch (s.state) {
    case 'running':
      return { tone: 'success', label: 'Running', detail: s.restarts > 0 ? restartsText(s.restarts) : null };
    case 'starting':
      return { tone: 'info', label: 'Starting…', detail: s.restarts > 0 ? restartsText(s.restarts) : null };
    case 'restarting':
      return { tone: 'warn', label: 'Restarting…', detail: 'They stopped and Relay is starting them again. If this goes on, restart Relay and check its log.' };
    case 'stopped':
      return s.problem
        ? { tone: 'danger', label: 'Not running', detail: 'One of their settings is wrong. Relay’s log says which: fix it, then restart Relay.' }
        : { tone: 'neutral', label: 'Stopped', detail: null };
    default:
      return s.problem
        ? { tone: 'danger', label: 'Not running', detail: 'They couldn’t be started on this server. Relay’s log says what is missing or wrong: fix it, then restart Relay.' }
        : { tone: 'neutral', label: 'Off', detail: 'Switched off on this server (STUDIO=off).' };
  }
}

/** While it is on its way up or down, the row asks again this often. */
export const STUDIO_STATUS_POLL_MS = 3000;
export const studioStatusSettling = (s: Pick<StudioStatusResponse, 'state'> | null | undefined): boolean => s?.state === 'starting' || s?.state === 'restarting';
