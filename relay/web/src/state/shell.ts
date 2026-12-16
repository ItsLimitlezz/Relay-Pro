// Whether the Studio (overlays and shows, CTD Overlay under /studio/) is on, for the menu and the
// Settings page (Relay Pro §9, one interface). Asked from GET /api/pro/shell once per signed-in
// person. The last answer is remembered in this browser, so the menu has its final shape as soon
// as a page loads: coming back from a Studio page is a full page load.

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

/** The last answer in this browser; off when there is none (nothing stored, blocked storage, junk). */
export function readStoredStudio(storage: StorageLike | null = browserStorage()): boolean {
  try {
    return storage?.getItem(STUDIO_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function storeStudio(enabled: boolean, storage: StorageLike | null = browserStorage()): void {
  try {
    storage?.setItem(STUDIO_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    /* blocked storage: the menu just fills in a moment later */
  }
}

export interface StudioStateStore {
  get(): boolean;
  subscribe(listener: () => void): () => void;
  /** Ask the server, once per signed-in person (again after a failed request). */
  load(userId: string): Promise<void>;
}

export function createStudioStateStore(fetchShell: () => Promise<ShellResponse>, storage: StorageLike | null = browserStorage()): StudioStateStore {
  let enabled = readStoredStudio(storage);
  let askedFor: string | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => enabled,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    load: async (userId) => {
      if (askedFor === userId) return;
      askedFor = userId;
      try {
        const next = (await fetchShell()).studio.enabled === true;
        storeStudio(next, storage);
        if (next === enabled) return;
        enabled = next;
        for (const l of listeners) l();
      } catch {
        askedFor = null; // keep the last answer; the next page asks again
      }
    },
  };
}

const store = createStudioStateStore(() => api.shell());

/** Whether the Studio is on: the remembered answer at once, the server's when it arrives. */
export function useStudioEnabled(): boolean {
  const userId = useAuth().user?.id ?? null;
  useEffect(() => {
    if (userId) void store.load(userId);
  }, [userId]);
  return useSyncExternalStore(store.subscribe, store.get, () => false);
}
