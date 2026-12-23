// Relay Max: the state behind the Studio's left and middle columns (shared/desk.ts), read about
// once a second while the page is on screen, so what someone else changes (here, in the Switcher,
// on a phone) shows without a reload. A change answers with the state after it, which is shown at
// once; a read that was already on its way when a change began is older than that, and is dropped.

import { useCallback, useEffect, useRef, useState } from 'react';
import { DESK_LEVELS_MS, DESK_POLL_MS, DESK_STILL_MS, type DeskState } from '@shared/desk';
import { api, deskStillUrl } from '../../api';
import { errorMessage } from '../../state/errors';
import { usePageVisible } from '../../state/hooks';
import { toast } from '../Toast';

export interface Desk {
  state: DeskState | null;
  /** Why the last read failed; null once one worked again. */
  error: string | null;
  /** The change being made, by the name its button gave it. */
  busy: string | null;
  /** Makes a change and shows the state after it. What went wrong is thrown, for a dialog to say. */
  apply: <T>(work: () => Promise<T>, stateOf: (answer: T) => DeskState | null) => Promise<T>;
  /** The same for a button on the page: what went wrong is a message in the corner. True when it worked. */
  run: (what: string, work: () => Promise<DeskState>) => Promise<boolean>;
}

/** The order of reads and changes: which answer may still be shown. Exported for tests. */
export class DeskOrder {
  private changes = 0;
  private started = 0;
  private shown = 0;
  /** A read begins; the answer to `fresh()` is whether nothing was changed since. */
  read(): () => boolean {
    const from = this.changes;
    return () => from === this.changes;
  }
  /** A change begins; `done()` says whether its answer is newer than what is shown. */
  change(): { done: () => boolean; failed: () => void } {
    this.changes++;
    const mine = ++this.started;
    return {
      done: () => {
        this.changes++;
        if (mine < this.shown) return false;
        this.shown = mine;
        return true;
      },
      failed: () => void this.changes++,
    };
  }
}

const same = (a: DeskState | null, b: DeskState): DeskState => (a && JSON.stringify(a) === JSON.stringify(b) ? a : b);

/** `on`: video runs, so there is something to ask. */
export function useDesk(on: boolean): Desk {
  const [state, setState] = useState<DeskState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const visible = usePageVisible();
  const order = useRef<DeskOrder>(null);
  order.current ??= new DeskOrder();

  useEffect(() => {
    if (!on || !visible) return undefined;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async (): Promise<void> => {
      const fresh = order.current!.read();
      try {
        const next = await api.desk.state();
        if (stopped) return;
        if (fresh()) setState((was) => same(was, next));
        setError(null);
      } catch (err) {
        if (stopped) return;
        setError(errorMessage(err));
      }
      timer = setTimeout(() => void read(), DESK_POLL_MS);
    };
    void read();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [on, visible]);

  const apply = useCallback(async <T>(work: () => Promise<T>, stateOf: (answer: T) => DeskState | null): Promise<T> => {
    const mine = order.current!.change();
    try {
      const answer = await work();
      const next = stateOf(answer);
      if (mine.done() && next) setState((was) => same(was, next));
      return answer;
    } catch (err) {
      mine.failed();
      throw err;
    }
  }, []);

  const run = useCallback(
    async (what: string, work: () => Promise<DeskState>): Promise<boolean> => {
      setBusy(what);
      try {
        await apply(work, (s) => s);
        return true;
      } catch (err) {
        toast.error(errorMessage(err));
        return false;
      } finally {
        setBusy((now) => (now === what ? null : now));
      }
    },
    [apply],
  );

  return { state, error, busy, apply, run };
}

/** How loud each source is, read a few times a second while the page is on screen. */
export function useLevels(on: boolean): Record<string, number> {
  const [levels, setLevels] = useState<Record<string, number>>({});
  const visible = usePageVisible();
  useEffect(() => {
    if (!on || !visible) return undefined;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async (): Promise<void> => {
      const next = await api.desk.levels().then((r) => r.levels, () => ({}));
      if (stopped) return;
      setLevels(next);
      timer = setTimeout(() => void read(), DESK_LEVELS_MS);
    };
    void read();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [on, visible]);
  return levels;
}

export interface Still {
  /** A blob's address; null while there is no picture. */
  src: string | null;
  failed: boolean;
}

/** A scene's picture, taken anew about once a second; nothing is asked for while `on` is false or the page is hidden. */
export function useStill(scene: string | null, on: boolean): Still {
  const [still, setStill] = useState<Still>({ src: null, failed: false });
  const kept = useRef<string | null>(null);
  const visible = usePageVisible();
  const show = useCallback((src: string | null, failed: boolean): void => {
    if (kept.current) URL.revokeObjectURL(kept.current);
    kept.current = src;
    setStill({ src, failed });
  }, []);
  useEffect(() => {
    if (!scene) show(null, false);
    if (!scene || !on || !visible) return undefined;
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const take = async (): Promise<void> => {
      try {
        const res = await fetch(deskStillUrl(scene), { credentials: 'same-origin', cache: 'no-store', signal: stop.signal });
        const picture = res.ok ? await res.blob() : null;
        if (stop.signal.aborted) return;
        show(picture ? URL.createObjectURL(picture) : null, !picture);
      } catch {
        if (stop.signal.aborted) return;
        show(null, true);
      }
      timer = setTimeout(() => void take(), DESK_STILL_MS);
    };
    void take();
    return () => {
      stop.abort();
      clearTimeout(timer);
    };
  }, [scene, on, visible, show]);
  useEffect(
    () => () => {
      if (kept.current) URL.revokeObjectURL(kept.current);
      kept.current = null;
    },
    [],
  );
  return still;
}
