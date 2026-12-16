// Whether the Studio (overlays and shows, CTD Overlay under /studio/) is on, for the menu and the
// Settings page (Relay Pro §9, one interface). Asked from GET /api/pro/shell once per signed-in
// person. The last answer is remembered in this browser, so the menu has its final shape as soon
// as a page loads: coming back from a Studio page is a full page load. With nothing remembered the
// menu waits for the answer (createStudioStateStore).

import { useEffect, useSyncExternalStore } from 'react';
import type { ShellResponse } from '@shared/shell';
import { api } from '../api';
import { useAuth } from './auth';

/** localStorage key of the last answer ('1' on, '0' off). */
export const STUDIO_STORAGE_KEY = 'relaypro.studio';

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function browserStorage(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null; // blocked storage throws on access
  }
}

/** The last answer in this browser, or null when there is none (nothing stored, blocked storage, junk). */
export function readStoredStudioAnswer(storage: StorageLike | null = browserStorage()): boolean | null {
  try {
    const v = storage?.getItem(STUDIO_STORAGE_KEY);
    return v === '1' ? true : v === '0' ? false : null;
  } catch {
    return null;
  }
}

/** The last answer in this browser; off when there is none. */
export function readStoredStudio(storage: StorageLike | null = browserStorage()): boolean {
  return readStoredStudioAnswer(storage) === true;
}

export function storeStudio(enabled: boolean, storage: StorageLike | null = browserStorage()): void {
  try {
    storage?.setItem(STUDIO_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    /* blocked storage: the menu waits for the server's answer on every page load */
  }
}

/** Whether the Studio is on, and whether that is known yet (remembered, answered, or given up on). */
export interface StudioState {
  enabled: boolean;
  known: boolean;
}

export interface StudioStateStore {
  get(): boolean;
  /** One object until something changes (useSyncExternalStore compares by identity). */
  state(): StudioState;
  subscribe(listener: () => void): () => void;
  /** Ask the server, once per signed-in person (again after a failed request). */
  load(userId: string): Promise<void>;
}

/** How long the menu waits for the first answer before it is drawn without the Studio's items. */
export const STUDIO_HOLD_MS = 4000;

type Timers = { set: (fn: () => void, ms: number) => unknown; clear: (id: unknown) => void };
const browserTimers: Timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>) };

/**
 * With nothing remembered (a first visit, blocked storage) the answer is not known until the
 * server gives it: the menu is held until then, so it is drawn once, complete, instead of growing
 * from Relay's items to all of them. A request that fails, or takes longer than `holdMs`, ends the
 * wait with the Studio off; a late answer still counts.
 */
export function createStudioStateStore(
  fetchShell: () => Promise<ShellResponse>,
  storage: StorageLike | null = browserStorage(),
  { holdMs = STUDIO_HOLD_MS, timers = browserTimers }: { holdMs?: number; timers?: Timers } = {},
): StudioStateStore {
  const remembered = readStoredStudioAnswer(storage);
  let current: StudioState = { enabled: remembered === true, known: remembered !== null };
  let askedFor: string | null = null;
  const listeners = new Set<() => void>();
  const set = (next: StudioState) => {
    if (next.enabled === current.enabled && next.known === current.known) return;
    current = next;
    for (const l of listeners) l();
  };
  return {
    get: () => current.enabled,
    state: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    load: async (userId) => {
      if (askedFor === userId) return;
      askedFor = userId;
      const giveUp = current.known ? null : timers.set(() => set({ enabled: current.enabled, known: true }), holdMs);
      try {
        const next = (await fetchShell()).studio.enabled === true;
        storeStudio(next, storage);
        set({ enabled: next, known: true });
      } catch {
        askedFor = null; // keep the last answer; the next page asks again
        set({ enabled: current.enabled, known: true });
      } finally {
        if (giveUp !== null) timers.clear(giveUp);
      }
    },
  };
}

const store = createStudioStateStore(() => api.shell());
const STATIC_STATE: StudioState = { enabled: false, known: true };

/** Whether the Studio is on, and whether it is known yet: the remembered answer at once, the server's when it arrives. */
export function useStudioState(): StudioState {
  const userId = useAuth().user?.id ?? null;
  useEffect(() => {
    if (userId) void store.load(userId);
  }, [userId]);
  return useSyncExternalStore(store.subscribe, store.state, () => STATIC_STATE);
}

/** Whether the Studio is on (off until it is known). */
export function useStudioEnabled(): boolean {
  return useStudioState().enabled;
}
