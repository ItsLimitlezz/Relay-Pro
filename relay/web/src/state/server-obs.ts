// CTD OBS on this server (Relay Pro Max): one shared, polled copy of GET /api/obs/server for the
// "CTD OBS" nav item, the dashboard card and Settings → OBS, plus the pure helpers they render with.

import { useSyncExternalStore } from 'react';
import type { Feed } from '@shared/types';
import type { ServerObsOutput, ServerObsResponse, ServerObsState, ServerObsStatus } from '@shared/server-obs';
import { api } from '../api';
import type { Tone } from '../components/utils';
import { errorMessage } from './errors';

/** How often the status is re-read while something on screen shows it. */
export const SERVER_OBS_POLL_MS = 5000;

export interface ServerObsSnapshot {
  data: ServerObsResponse | null;
  /** The last read failed: its message (the old data, if any, is kept). */
  error: string | null;
  loading: boolean;
}

let snapshot: ServerObsSnapshot = { data: null, error: null, loading: true };
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let inFlight = false;

function emit(next: Partial<ServerObsSnapshot>): void {
  snapshot = { ...snapshot, ...next };
  for (const l of listeners) l();
}

/** Re-read now (after a change, or "Try again"). */
export async function refreshServerObs(): Promise<void> {
  if (inFlight) return;
  inFlight = true;
  try {
    emit({ data: await api.serverObs(), error: null, loading: false });
  } catch (err) {
    emit({ error: errorMessage(err), loading: false });
  } finally {
    inFlight = false;
  }
}

/** Put a response from PUT/POST in place without waiting for the next poll. */
export function setServerObs(data: ServerObsResponse): void {
  emit({ data, error: null, loading: false });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1 && typeof window !== 'undefined') {
    void refreshServerObs();
    timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') void refreshServerObs();
    }, SERVER_OBS_POLL_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

const getSnapshot = () => snapshot;

/** The shared status; polls while at least one component uses it. */
export function useServerObs(): ServerObsSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Tests: start from a clean store. */
export function resetServerObsForTests(next: ServerObsSnapshot = { data: null, error: null, loading: true }): void {
  snapshot = next;
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** Whether the "CTD OBS" nav item and the dashboard card show: server mode is on. */
export function serverObsOn(data: ServerObsResponse | null | undefined): boolean {
  return data?.status.enabled === true;
}

export const SERVER_OBS_STATE_UI: Record<ServerObsState, { label: string; tone: Tone; pulse: boolean }> = {
  running: { label: 'Running', tone: 'success', pulse: false },
  starting: { label: 'Starting', tone: 'warn', pulse: true },
  crashed: { label: 'Crashed', tone: 'danger', pulse: false },
  off: { label: 'Off', tone: 'neutral', pulse: false },
};

/** Plain-words health line under the state. */
export function serverObsHealth(status: ServerObsStatus, available: boolean): string {
  if (!available) return 'This server can’t run CTD OBS (no CTD OBS in this image).';
  switch (status.state) {
    case 'running':
      return status.restarts > 0 ? `Running. Restarted ${restartsText(status.restarts)} since Relay started.` : 'Running.';
    case 'starting':
      return 'Starting CTD OBS…';
    case 'crashed':
      return status.lastError ? `CTD OBS stopped: ${status.lastError}` : 'CTD OBS stopped unexpectedly.';
    case 'off':
      return status.enabled ? 'On, but CTD OBS isn’t running yet.' : 'Off.';
  }
}

function restartsText(n: number): string {
  return n === 1 ? 'once' : `${n} times`;
}

export function formatFps(fps: number | null): string {
  return fps === null || !Number.isFinite(fps) ? '—' : `${Math.round(fps * 10) / 10} fps`;
}

export function formatCpu(cpu: number | null): string {
  return cpu === null || !Number.isFinite(cpu) ? '—' : `${Math.round(cpu)}%`;
}

export function formatCount(n: number | null): string {
  return n === null || !Number.isFinite(n) ? '—' : n.toLocaleString('en-US');
}

const FEED_WORD: Record<Feed, string> = { landscape: 'landscape', vertical: 'vertical' };

/** "Main profile · landscape input", "Not feeding a profile", with whether it is sending. */
export function outputTarget(output: ServerObsOutput | null, profileName: (id: string) => string | null): { text: string; active: boolean } {
  // A live output with no profile still reads as sending, never idle.
  if (!output || !output.profileId || !output.feed) return { text: 'Not feeding a profile', active: output?.active === true };
  const name = profileName(output.profileId) ?? output.profileId;
  return { text: `${name} · ${FEED_WORD[output.feed]} input`, active: output.active };
}

/** "the landscape output feeding Main", for each output that is sending now (CTD OBS running). */
export function sendingOutputs(status: ServerObsStatus, profileName: (id: string) => string | null): string[] {
  if (status.state !== 'running') return [];
  const out: string[] = [];
  for (const feed of ['landscape', 'vertical'] as const) {
    const o = status.outputs[feed];
    if (!o?.active) continue;
    const name = o.profileId ? (profileName(o.profileId) ?? o.profileId) : null;
    out.push(name ? `the ${feed} output feeding ${name}` : `the ${feed} output`);
  }
  return out;
}

/** The question before turning server mode off, only while an output is sending (else null: one click). */
export function turnOffQuestion(status: ServerObsStatus, profileName: (id: string) => string | null): string | null {
  const sending = sendingOutputs(status, profileName);
  if (sending.length === 0) return null;
  return `Turn off CTD OBS? It stops ${sending.join(' and ')} now.`;
}

/** The restart button's armed label: says what a restart drops while an output is sending. */
export function restartQuestion(status: ServerObsStatus): string {
  return sendingOutputs(status, () => null).length > 0 ? 'Restart CTD OBS? Its outputs stop for a few seconds.' : 'Restart CTD OBS now?';
}
