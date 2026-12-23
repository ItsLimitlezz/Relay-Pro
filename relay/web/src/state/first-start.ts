// Relay Max: whether the first-start guide (pages/FirstStartPage.tsx) is on screen. Whether it was
// finished or skipped is the server's to know (GET /api/system/first-start), so it is asked once
// per signed-in admin; nothing is remembered in the browser. In Relay Pro, and for anyone who is
// not an admin, nothing is asked and nothing is shown.
//
// Settings can open it again (components/start/FirstStartLink.tsx → openFirstStart).

import { useEffect, useSyncExternalStore } from 'react';
import type { FirstStartResponse } from '@shared/first-start';
import { api } from '../api';
import { IS_MAX } from '../edition';
import { navigate, useRoute } from '../router';
import { useAuth } from './auth';

export interface FirstStartState {
  /** The server has answered (or could not): until then a page that would be replaced need not be drawn. */
  known: boolean;
  show: boolean;
}

export interface FirstStartStore {
  /** One object until something changes (useSyncExternalStore compares by identity). */
  get(): FirstStartState;
  subscribe(listener: () => void): () => void;
  /** Ask the server, once per signed-in person (again after a failed request). */
  load(userId: string): Promise<void>;
  /** Show it, whatever was answered: a person asked for it. */
  open(): void;
  /** It ended or was skipped. */
  close(): void;
}

export function createFirstStartStore(fetchState: () => Promise<FirstStartResponse>): FirstStartStore {
  let current: FirstStartState = { known: false, show: false };
  let askedFor: string | null = null;
  // Opened or closed by the person here: an answer still on its way does not change it.
  let decided = false;
  const listeners = new Set<() => void>();
  const set = (next: FirstStartState) => {
    if (next.known === current.known && next.show === current.show) return;
    current = next;
    for (const l of listeners) l();
  };
  return {
    get: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    load: async (userId) => {
      if (askedFor === userId) return;
      // Someone else: what was done here was not theirs. Nobody before: opened from Settings, it stands.
      if (askedFor !== null) decided = false;
      askedFor = userId;
      try {
        const { show } = await fetchState();
        if (askedFor === userId && !decided) set({ known: true, show: show === true });
      } catch {
        if (askedFor !== userId) return;
        // Not shown on a guess: the Studio works without it, and the next page asks again.
        askedFor = null;
        if (!decided) set({ known: true, show: false });
      }
    },
    open: () => {
      decided = true;
      set({ known: true, show: true });
    },
    close: () => {
      decided = true;
      set({ known: true, show: false });
    },
  };
}

const store = createFirstStartStore(() => api.firstStart());
const NOTHING: FirstStartState = { known: true, show: false };

/** Opens the guide again, at the Studio's address (where it is shown). */
export function openFirstStart(): void {
  if (!IS_MAX) return;
  store.open();
  navigate('/');
}

export interface FirstStart extends FirstStartState {
  /** Give this to <FirstStartPage onDone>: the guide goes, and the Studio is there. */
  done: () => void;
}

const close = () => store.close();

/**
 * Whether to show the first-start guide in place of the page: to an admin of a Relay Max that has
 * never finished or skipped it, at `/` only (an address opened on purpose is never replaced), and
 * when it was opened again from Settings.
 */
export function useFirstStart(): FirstStart {
  const { status, user, isAdmin } = useAuth();
  const here = useRoute().path === '/';
  const userId = IS_MAX && here && status === 'authenticated' && isAdmin ? (user?.id ?? null) : null;
  useEffect(() => {
    if (userId) void store.load(userId);
  }, [userId]);
  const state = useSyncExternalStore(store.subscribe, store.get, () => NOTHING);
  return { ...(userId ? state : NOTHING), done: close };
}
