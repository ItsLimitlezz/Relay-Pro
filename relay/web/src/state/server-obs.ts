// CTD OBS on this server (Relay Pro Max): one shared, polled copy of GET /api/system/obs for the
// "CTD OBS" nav item, the dashboard card and Settings → OBS, plus the pure helpers they render with.

import { useSyncExternalStore } from 'react';
import type { Feed } from '@shared/types';
import { SERVER_OBS_HELD_PREFIX, type ServerObsOutputHealth, type ServerObsStatus } from '@shared/server-obs';
import { api } from '../api';
import type { Tone } from '../components/utils';
import { errorMessage, isApiError } from './errors';

/** How often the status is re-read while something on screen shows it (the server reads CTD OBS every 5 s). */
export const SERVER_OBS_POLL_MS = 5000;

export interface ServerObsSnapshot {
  data: ServerObsStatus | null;
  /** False when this server has no CTD OBS at all (GET answers 404). */
  available: boolean;
  /** The last read failed: its message (the old data, if any, is kept). */
  error: string | null;
  loading: boolean;
}

const INITIAL: ServerObsSnapshot = { data: null, available: true, error: null, loading: true };
let snapshot: ServerObsSnapshot = INITIAL;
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
    emit({ data: await api.serverObs(), available: true, error: null, loading: false });
  } catch (err) {
    if (isApiError(err, 404)) emit({ data: null, available: false, error: null, loading: false });
    else emit({ error: errorMessage(err), loading: false });
  } finally {
    inFlight = false;
  }
}

/** Put a response from PUT/POST in place without waiting for the next poll. */
export function setServerObs(data: ServerObsStatus): void {
  emit({ data, available: true, error: null, loading: false });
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

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** Whether the "CTD OBS" nav item and the dashboard card show: server mode is on. */
export function serverObsOn(data: ServerObsStatus | null | undefined): boolean {
  return data?.enabled === true;
}

/**
 * What the badge shows: the supervisor's state, with "crashed" when OBS inside CTD OBS crashed and
 * "held" while an admin's stop holds it stopped (as opposed to "stopped": on, but it can't run).
 */
export type ServerObsUiState = 'running' | 'starting' | 'restarting' | 'held' | 'stopped' | 'crashed' | 'off';

export function serverObsUiState(status: ServerObsStatus): ServerObsUiState {
  switch (status.state) {
    case 'disabled':
      return 'off';
    case 'running':
      return status.health?.obs === 'crashed' ? 'crashed' : 'running';
    case 'stopped':
      return status.problem?.startsWith(SERVER_OBS_HELD_PREFIX) ? 'held' : 'stopped';
    default:
      return status.state;
  }
}

export const SERVER_OBS_STATE_UI: Record<ServerObsUiState, { label: string; tone: Tone; pulse: boolean }> = {
  running: { label: 'Running', tone: 'success', pulse: false },
  starting: { label: 'Starting', tone: 'warn', pulse: true },
  restarting: { label: 'Restarting', tone: 'warn', pulse: true },
  held: { label: 'Stopped', tone: 'neutral', pulse: false },
  stopped: { label: 'Can’t start', tone: 'danger', pulse: false },
  crashed: { label: 'Crashed', tone: 'danger', pulse: false },
  off: { label: 'Off', tone: 'neutral', pulse: false },
};

/** A problem worth an alert (role="alert"): CTD OBS can't run, or OBS inside it crashed. */
export function serverObsAlert(status: ServerObsStatus): boolean {
  const ui = serverObsUiState(status);
  return ui === 'stopped' || ui === 'crashed';
}

/** Plain-words health line under the state. */
export function serverObsHealth(status: ServerObsStatus): string {
  switch (serverObsUiState(status)) {
    case 'off':
      return 'Off.';
    case 'starting':
      return 'Starting CTD OBS…';
    case 'restarting':
      return status.problem ? `CTD OBS stopped and is starting again: ${status.problem}` : 'CTD OBS stopped and is starting again.';
    case 'held':
      return 'Stopped by an administrator. Restart CTD OBS to run it again.';
    case 'stopped':
      return status.problem ? `CTD OBS can’t run: ${status.problem}` : 'CTD OBS can’t run. The server log says why.';
    case 'crashed':
      return 'OBS inside CTD OBS crashed. Restart CTD OBS to bring it back.';
    case 'running':
      if (!status.health) return 'Running. Waiting for its first health report.';
      return status.restarts > 0 ? `Running. Restarted ${restartsText(status.restarts)} since Relay started.` : 'Running.';
  }
}

function restartsText(n: number): string {
  return n === 1 ? 'once' : `${n} times`;
}

export function formatFps(fps: number | null | undefined): string {
  return fps === null || fps === undefined || !Number.isFinite(fps) ? '—' : `${Math.round(fps * 10) / 10} fps`;
}

export function formatCpu(cpu: number | null | undefined): string {
  return cpu === null || cpu === undefined || !Number.isFinite(cpu) ? '—' : `${Math.round(cpu)}%`;
}

export function formatCount(n: number | null | undefined): string {
  return n === null || n === undefined || !Number.isFinite(n) ? '—' : n.toLocaleString('en-US');
}

/** Output words that mean it isn't sending (CTD OBS reports a word or true/false). */
const IDLE_WORDS = new Set(['inactive', 'stopped', 'idle', 'off', 'disabled']);

/** Whether an output is sending now (CTD OBS says `live`; `active` from earlier builds). */
export function outputSending(v: ServerObsOutputHealth): boolean {
  return v === true || v === 'live' || v === 'active';
}

/** The badge for one output: Sending, Idle, or the state word CTD OBS reports ("Reconnecting"). */
export function outputBadge(v: ServerObsOutputHealth): { label: string; tone: Tone } {
  if (outputSending(v)) return { label: 'Sending', tone: 'live' };
  if (typeof v === 'string' && v.toLowerCase() === 'error') return { label: 'Error', tone: 'danger' };
  if (typeof v === 'string' && !IDLE_WORDS.has(v.toLowerCase())) return { label: v.charAt(0).toUpperCase() + v.slice(1).replace(/[_-]/g, ' '), tone: 'warn' };
  return { label: 'Idle', tone: 'neutral' };
}

const FEED_WORD: Record<Feed, string> = { landscape: 'landscape', vertical: 'vertical' };

/** "Main · landscape input": the profile input an output feeds. */
export function outputTarget(feed: Feed, profileId: string, profileName: (id: string) => string | null): string {
  return `${profileName(profileId) ?? profileId} · ${FEED_WORD[feed]} input`;
}

/** "the landscape output feeding Main", for each output that is sending now. */
export function sendingOutputs(status: ServerObsStatus, profileName: (id: string) => string | null): string[] {
  if (serverObsUiState(status) !== 'running' || !status.health) return [];
  const name = profileName(status.profileId) ?? status.profileId;
  return (['landscape', 'vertical'] as const).filter((f) => outputSending(status.health!.outputs[f])).map((f) => `the ${f} output feeding ${name}`);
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

/**
 * The auto go-live line for the profile CTD OBS feeds. Off is the default once server mode is on
 * (the server turns it off when CTD OBS is switched on): CTD OBS sends all the time, so auto go-live
 * would go live the moment it starts.
 */
export function autoGoLiveNote(autoGoLive: boolean | null, profileId: string, profileName: (id: string) => string | null): { text: string; tone: 'muted' | 'warn' } | null {
  if (autoGoLive === null) return null;
  const name = profileName(profileId) ?? profileId;
  return autoGoLive
    ? {
        text: `Auto go-live is on for ${name}: Relay goes live as soon as CTD OBS sends. Turn it off on the dashboard unless you want that.`,
        tone: 'warn',
      }
    : {
        text: `Auto go-live is off for ${name} (the default with CTD OBS on this server). CTD OBS sends all the time, so Relay doesn’t go live by itself: press Go live when you’re ready.`,
        tone: 'muted',
      };
}
