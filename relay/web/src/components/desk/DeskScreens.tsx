// Relay Max: the Studio's two screens and the buttons between them (docs/relay-pro/ONE-SCREEN.md).
// Preview is a still picture of its scene, taken anew every second. Program is the Landscape feed
// itself, live and with its sound, when Relay receives it and the profile on screen is the one the
// Switcher feeds; else a still like Preview. The live picture runs a few seconds late, so right
// after a take Program shows the still: what a person just did is seen at once.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { DeskState, DeskTransition } from '@shared/desk';
import type { FeedState } from '@shared/types';
import { api } from '../../api';
import { Button } from '../Button';
import { LivePlayer } from '../LivePlayer';
import { Spinner } from '../Spinner';
import { cx } from '../utils';
import { useStill, type Desk, type Still } from './use-desk';

/** How long Program shows the still after a take: longer than the live picture is late. */
export const LIVE_CATCHES_UP_MS = 5000;

const sceneOf = (state: DeskState, id: string | null) => state.scenes.find((s) => s.id === id) ?? null;

interface ScreenProps {
  kind: 'preview' | 'program';
  scene: string | null;
  children: ReactNode;
}
function Screen({ kind, scene, children }: ScreenProps) {
  const title = kind === 'preview' ? 'Preview' : 'Program';
  return (
    <section className={cx('desk-screen', `is-${kind}`)} aria-labelledby={`desk-${kind}-title`}>
      <header className="desk-screen-head">
        <h2 id={`desk-${kind}-title`}>{title}</h2>
        <span className="desk-screen-scene" title={scene ?? undefined} aria-live="polite">
          {scene ?? 'No scene'}
        </span>
      </header>
      {children}
    </section>
  );
}

/** A still in its frame, or why there is none. Exported for tests. */
export function StillFrame({ still, scene, empty = null }: { still: Still; scene: string | null; empty?: ReactNode }) {
  return (
    <div className="desk-frame">
      {empty ? (
        <div className="desk-frame-msg">{empty}</div>
      ) : still.src ? (
        <img src={still.src} alt={`The scene "${scene}" now`} draggable={false} />
      ) : (
        <div className="desk-frame-msg">
          {!scene ? (
            <span>No scene</span>
          ) : still.failed ? (
            <span>No picture right now</span>
          ) : (
            <>
              <Spinner size="sm" label={null} />
              <span>Loading the picture…</span>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export interface DeskScreensProps {
  desk: Pick<Desk, 'busy' | 'run'>;
  state: DeskState;
  /** The Landscape feed of the profile the Switcher feeds, while that is the one on screen. */
  live: { profileId: string; feed: FeedState } | null;
  onAddCamera: () => void;
}

export function DeskScreens({ desk, state, live, onAddCamera }: DeskScreensProps) {
  const preview = sceneOf(state, state.preview);
  const program = sceneOf(state, state.program);
  const playing = live !== null && live.feed.online;
  // Program changed: the still, until the live picture has caught up.
  const [late, setLate] = useState(false);
  const was = useRef(state.program);
  useEffect(() => {
    if (was.current === state.program) return undefined;
    was.current = state.program;
    setLate(true);
    const timer = setTimeout(() => setLate(false), LIVE_CATCHES_UP_MS);
    return () => clearTimeout(timer);
  }, [state.program]);
  const empty = preview !== null && state.items.length === 0;
  const previewStill = useStill(preview?.id ?? null, !empty);
  const programStill = useStill(program?.id ?? null, !playing || late);
  return (
    <div className="desk-screens">
      <Screen kind="preview" scene={preview?.name ?? null}>
        <StillFrame
          still={previewStill}
          scene={preview?.name ?? null}
          empty={
            empty ? (
              <>
                <span>This scene is empty</span>
                <Button size="sm" onClick={onAddCamera}>
                  Add a camera
                </Button>
              </>
            ) : null
          }
        />
      </Screen>
      <Screen kind="program" scene={program?.name ?? null}>
        {playing ? (
          <div className="desk-live">
            <LivePlayer profileId={live.profileId} feed="landscape" state={live.feed} />
            {late && programStill.src && <StillFrame still={programStill} scene={program?.name ?? null} />}
          </div>
        ) : (
          <StillFrame still={programStill} scene={program?.name ?? null} />
        )}
      </Screen>
      <TransitionBar state={state} busy={desk.busy} onTake={(scene, transition) => void desk.run(`take-${transition}`, () => api.desk.take(scene, transition))} />
    </div>
  );
}

const ORDER: Record<DeskTransition['kind'], number> = { cut: 0, fade: 1, other: 2 };

/** Why nothing can be put on Program now; null when it can. */
export function whyNoTake(state: Pick<DeskState, 'preview' | 'program' | 'changesWait'>): string | null {
  if (!state.preview) return 'Choose a scene for Preview first.';
  // In the Switcher's own two-screen mode the same scene is taken again to show what was changed in it.
  if (state.preview === state.program && !state.changesWait) return 'This scene is on Program. Choose another one to prepare it here first.';
  return null;
}

export function TransitionBar({ state, busy, onTake }: { state: DeskState; busy: string | null; onTake: (scene: string, transition: string) => void }) {
  const why = whyNoTake(state);
  const scene = sceneOf(state, state.preview);
  const taking = busy !== null && busy.startsWith('take-');
  return (
    <div className="desk-take">
      <div className="desk-take-buttons" role="group" aria-label="Preview to Program">
        {[...state.transitions]
          .sort((a, b) => ORDER[a.kind] - ORDER[b.kind])
          .map((t) => (
            <Button
              key={t.name}
              variant={t.kind === 'cut' ? 'primary' : 'secondary'}
              size="lg"
              loading={busy === `take-${t.name}`}
              aria-disabled={why !== null || taking || undefined}
              aria-describedby="desk-take-note"
              onClick={() => why === null && !taking && scene && onTake(scene.id, t.name)}
            >
              {t.name}
            </Button>
          ))}
      </div>
      <p id="desk-take-note" className="small muted">
        {why ?? (state.changesWait ? `Puts "${scene?.name}" on Program. What you change in a scene on Program shows the next time you press one.` : `Puts "${scene?.name}" on Program.`)}
      </p>
    </div>
  );
}
