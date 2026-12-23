// Relay Max: the dock beside the Switcher in the Studio: overlays, chat, where the show goes and the
// cameras (DeskSide.tsx). It takes its width from the Switcher, never covers it: closed, it is a
// thin rail; open, its edge is dragged, or moved with the arrow keys. What a person chose is
// remembered for them (state/desk-view.ts).

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { clampDockWidth, DOCK_WIDTH } from '../../state/desk-view';
import { cx } from '../utils';
import { DeskSide } from './DeskSide';

const STEP_PX = 16;
const NAME = 'Overlays, chat, destinations and cameras';

export interface DeskDockProps {
  open: boolean;
  width: number;
  onOpen: (open: boolean) => void;
  /** Once, when the edge is let go. */
  onWidth: (width: number) => void;
}

export function DeskDock({ open, width, onOpen, onWidth }: DeskDockProps) {
  const [dragged, setDragged] = useState<number | null>(null);
  const start = useRef<{ x: number; width: number } | null>(null);
  // Opened once, it is only hidden after that: the chat keeps its place and what was typed.
  const [made, setMade] = useState(open);
  useEffect(() => {
    if (open) setMade(true);
  }, [open]);

  const now = dragged ?? width;
  const at = (e: PointerEvent) => clampDockWidth(start.current!.width + start.current!.x - e.clientX);
  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = { x: e.clientX, width: now };
    setDragged(now);
  };
  const end = (e: PointerEvent, keep: boolean) => {
    if (!start.current) return;
    if (keep) onWidth(at(e));
    start.current = null;
    setDragged(null);
  };
  const onKey = (e: KeyboardEvent) => {
    const to = { ArrowLeft: width + STEP_PX, ArrowRight: width - STEP_PX, Home: DOCK_WIDTH.min, End: DOCK_WIDTH.max }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    onWidth(clampDockWidth(to));
  };

  return (
    <div className={cx('desk-dock', open ? 'is-open' : 'is-rail', dragged !== null && 'is-dragging')} style={open ? { width: now } : undefined} data-testid="desk-dock">
      {open && (
        <div
          className="desk-dock-edge"
          role="separator"
          aria-orientation="vertical"
          aria-label="Width of the dock"
          aria-valuenow={now}
          aria-valuemin={DOCK_WIDTH.min}
          aria-valuemax={DOCK_WIDTH.max}
          tabIndex={0}
          title="Drag to make the dock wider or narrower. Double-click: back to its first width."
          onPointerDown={onDown}
          onPointerMove={(e) => start.current && setDragged(at(e))}
          onPointerUp={(e) => end(e, true)}
          onPointerCancel={(e) => end(e, false)}
          onDoubleClick={() => onWidth(DOCK_WIDTH.start)}
          onKeyDown={onKey}
        />
      )}
      <button type="button" className="desk-dock-toggle" aria-expanded={open} aria-controls="desk-dock-body" aria-label={NAME} title={open ? 'Close the dock' : `Open the dock: ${NAME.toLowerCase()}`} onClick={() => onOpen(!open)}>
        <span className="desk-dock-arrow" aria-hidden="true">
          {open ? '›' : '‹'}
        </span>
        <span className="desk-dock-name" aria-hidden="true">
          {open ? 'Close' : 'Overlays · Chat · Going to · Cameras'}
        </span>
      </button>
      <div id="desk-dock-body" className="desk-dock-body" hidden={!open}>
        {(open || made) && <DeskSide />}
      </div>
    </div>
  );
}
