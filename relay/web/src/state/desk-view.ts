// Relay Max: how a person has set up their Studio in this browser (pages/StudioDeskPage.tsx): the
// full Switcher or the simple view, whether the dock on the right is open, and how wide it is. Kept
// for each account apart, so two people at one computer don't change each other's. Nothing here is
// secret. What is read back is checked like any other input; what was never chosen is absent, and
// the page's own rule applies (which depends on the window: a wide one opens the dock).

import { useCallback, useState } from 'react';
import { useAuth } from './auth';

export type DeskView = 'full' | 'simple';
export interface DeskPrefs {
  /** Chosen on a wide window. Default: the full Switcher. */
  view?: DeskView;
  /** Chosen on a phone, apart: a full Switcher chosen at a desk is of no use there. Default: the simple view. */
  phoneView?: DeskView;
  /** Default: open on a window from DOCK_OPEN_FROM_PX. */
  dockOpen?: boolean;
  dockWidth?: number;
}

export const DESK_STORAGE_PREFIX = 'relaypro.desk.';
/** From this window width the dock is open until someone closes it. */
export const DOCK_OPEN_FROM_PX = 1600;
/** At its first width the full Switcher keeps at least 1300 px, and 85% of a 1920 px window. */
export const DOCK_WIDTH = { min: 260, start: 288, max: 560 } as const;

export function clampDockWidth(px: number): number {
  return Math.round(Math.min(DOCK_WIDTH.max, Math.max(DOCK_WIDTH.min, px)));
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;
function browserStorage(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null; // blocked storage throws on access
  }
}

const asView = (v: unknown): DeskView | undefined => (v === 'full' || v === 'simple' ? v : undefined);

export function readDeskPrefs(person: string, storage: StorageLike | null = browserStorage()): DeskPrefs {
  try {
    const raw: unknown = JSON.parse(storage?.getItem(DESK_STORAGE_PREFIX + person) ?? 'null');
    if (typeof raw !== 'object' || raw === null) return {};
    const { view, phoneView, dockOpen, dockWidth } = raw as Record<string, unknown>;
    const out: DeskPrefs = {};
    if (asView(view)) out.view = asView(view)!;
    if (asView(phoneView)) out.phoneView = asView(phoneView)!;
    if (typeof dockOpen === 'boolean') out.dockOpen = dockOpen;
    if (typeof dockWidth === 'number' && Number.isFinite(dockWidth)) out.dockWidth = clampDockWidth(dockWidth);
    return out;
  } catch {
    return {};
  }
}

export function storeDeskPrefs(person: string, prefs: DeskPrefs, storage: StorageLike | null = browserStorage()): void {
  try {
    storage?.setItem(DESK_STORAGE_PREFIX + person, JSON.stringify(prefs));
  } catch {
    // Blocked or full: it holds for this page.
  }
}

/** The signed-in person's, and a way to change some of it. */
export function useDeskPrefs(): [DeskPrefs, (change: DeskPrefs) => void] {
  const person = useAuth().user?.id ?? null;
  const [held, setHeld] = useState(() => ({ person, prefs: person ? readDeskPrefs(person) : {} }));
  // Someone else signed in, or the session has only now said who it is.
  const now = held.person === person ? held : { person, prefs: person ? readDeskPrefs(person) : {} };
  if (now !== held) setHeld(now);
  const change = useCallback(
    (what: DeskPrefs) =>
      setHeld((h) => {
        const prefs = { ...h.prefs, ...what };
        if (h.person) storeDeskPrefs(h.person, prefs);
        return { ...h, prefs };
      }),
    [],
  );
  return [now.prefs, change];
}
