// Relay Max: the Studio's sound: every source that has some, with how loud it is now, its level and
// a mute. Those that can be heard on Program come first (the server's order).

import { useRef, useState } from 'react';
import { DESK_FLOOR_DB, DESK_LEVEL_MIN_DB, type DeskSound as Sound, type DeskState } from '@shared/desk';
import { api } from '../../api';
import { errorMessage } from '../../state/errors';
import { MuteIcon, VolumeIcon } from '../icons';
import { toast } from '../Toast';
import { cx } from '../utils';
import { useLevels, type Desk } from './use-desk';

/** The slider's top: a little louder than it came. Its bottom, DESK_FLOOR_DB, is silence. */
export const SLIDER_TOP_DB = 12;

/** "-6 dB", "Silent" at the slider's bottom. */
export function levelText(db: number): string {
  if (db <= DESK_FLOOR_DB) return 'Silent';
  const n = Math.round(db * 10) / 10;
  return `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n)} dB`;
}

/** How much of a meter is filled, 0 to 1. */
export function meterFill(db: number | undefined): number {
  return db === undefined ? 0 : Math.min(1, Math.max(0, 1 - db / DESK_FLOOR_DB));
}

export function DeskSound({ desk, state }: { desk: Pick<Desk, 'apply'>; state: DeskState }) {
  const levels = useLevels(state.sound.length > 0);
  const change = async (id: string, what: { levelDb?: number; muted?: boolean }): Promise<void> => {
    try {
      await desk.apply(() => api.desk.sound(id, what), (s) => s);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  return (
    <>
      <header className="desk-panel-head">
        <h2 id="desk-sound-title">Sound</h2>
      </header>
      {state.sound.length === 0 ? (
        <p className="muted small desk-panel-note">Nothing with sound yet. A camera, a clip or music shows up here once it is in a scene.</p>
      ) : (
        <ul className="desk-sound-list" aria-labelledby="desk-sound-title">
          {state.sound.map((s) => (
            <SoundRow key={s.id} sound={s} level={levels[s.id]} onChange={(what) => change(s.id, what)} />
          ))}
        </ul>
      )}
    </>
  );
}

export function SoundRow({ sound, level, onChange }: { sound: Sound; level: number | undefined; onChange: (what: { levelDb?: number; muted?: boolean }) => Promise<void> }) {
  // While the slider is moved it shows where the finger is. One change is on its way at a time,
  // and the next one is where the slider is by then: what is sent never falls behind the hand.
  const [moved, setMoved] = useState<number | null>(null);
  const next = useRef<number | null>(null);
  const sending = useRef(false);
  const move = async (db: number): Promise<void> => {
    setMoved(db);
    next.current = db;
    if (sending.current) return;
    sending.current = true;
    while (next.current !== null) {
      const to: number = next.current;
      next.current = null;
      await onChange({ levelDb: to <= DESK_FLOOR_DB ? DESK_LEVEL_MIN_DB : to });
    }
    sending.current = false;
    setMoved(null);
  };
  const db = Math.min(SLIDER_TOP_DB, Math.max(DESK_FLOOR_DB, moved ?? sound.levelDb));
  return (
    <li className={cx('desk-sound', !sound.onAir && 'is-off', sound.muted && 'is-muted')}>
      <button type="button" className={cx('icon-btn', sound.muted && 'is-muted')} aria-pressed={sound.muted} aria-label={`Mute ${sound.name}`} title={sound.muted ? 'Muted. Press to hear it again.' : 'Mute'} onClick={() => void onChange({ muted: !sound.muted })}>
        {sound.muted ? <MuteIcon /> : <VolumeIcon />}
      </button>
      <div className="desk-sound-main">
        <div className="desk-sound-head">
          <span className="desk-row-name">{sound.name}</span>
          <span className="desk-row-note">{sound.muted ? 'Muted' : sound.onAir ? levelText(moved ?? sound.levelDb) : `Not on Program · ${levelText(moved ?? sound.levelDb)}`}</span>
        </div>
        <span className="desk-meter" aria-hidden="true">
          <span className="desk-meter-bar" style={{ clipPath: `inset(0 ${((1 - meterFill(sound.muted ? undefined : level)) * 100).toFixed(1)}% 0 0)` }} />
        </span>
        <input type="range" className="desk-level" min={DESK_FLOOR_DB} max={SLIDER_TOP_DB} step={0.5} value={db} aria-label={`Level of ${sound.name}`} aria-valuetext={levelText(db)} onChange={(e) => void move(Number(e.currentTarget.value))} />
      </div>
    </li>
  );
}
