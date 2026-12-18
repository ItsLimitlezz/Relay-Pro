// Record, on the dashboard of the profile the Switcher feeds (Relay Max; docs/relay-pro/ONE-APP.md,
// build step 7): start, stop, pause and resume the engine's recording, with its running time. For
// admins and operators. The file goes where the engine keeps its recordings; nothing here names a
// path. The row is always there on that dashboard, so nothing under it moves when the status arrives.

import { useState } from 'react';
import type { RecordAction, ServerObsHealth, ServerObsStatus } from '@shared/server-obs';
import { VIDEO, VIDEO_CAP } from '@shared/words';
import { api } from '../api';
import { errorMessage } from '../state/errors';
import { useNow } from '../state/hooks';
import { refreshServerObs, serverObsUiState, setServerObs, useServerObs } from '../state/server-obs';
import { SHELL_RECORDINGS_PATH } from '@shared/shell';
import { Link } from '../router';
import { Button, buttonClass } from './Button';
import { ConfirmButton } from './ConfirmButton';
import { cx } from './utils';

type Recording = NonNullable<ServerObsHealth['record']>;

/** "00:12:34.567" (the engine's timecode) in milliseconds; null when it is not one. */
export function timecodeMs(timecode: string | undefined): number | null {
  const m = /^(\d{1,3}):([0-5]\d):([0-5]\d)(?:[.,](\d{1,3}))?$/.exec(timecode ?? '');
  if (!m) return null;
  return (Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000 + Number((m[4] ?? '0').padEnd(3, '0'));
}

/** "00:12:34", hours counting on past 99. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
}

/**
 * The recording's running time now: the engine's timecode, plus the time since it said it while it
 * records (the status is read every 5 s; the clock on the page does not wait for it). Paused, it
 * stands still. Null when the engine gave no timecode.
 */
export function runningTime(record: Recording, at: string | undefined, now: number): string | null {
  const base = timecodeMs(record.timecode);
  if (base === null) return null;
  const said = at ? Date.parse(at) : NaN;
  const since = record.active && !record.paused && Number.isFinite(said) ? Math.max(0, now - said) : 0;
  return clock(base + since);
}

export type RecordState = 'checking' | 'down' | 'none' | 'idle' | 'recording' | 'paused';

export interface RecordUi {
  state: RecordState;
  /** What the row says, as a sentence of its own ("Recording 00:12:34"). */
  text: string;
  /** The same after the row's label "Recording": the running time alone while it records. */
  value: string;
  /** What can be pressed, in order. */
  actions: readonly RecordAction[];
}

/** The row, from the engine's status as every page reads it. */
export function recordUi(status: ServerObsStatus | null | undefined, now: number = Date.now()): RecordUi {
  const idle = (state: RecordState, text: string, actions: readonly RecordAction[] = []): RecordUi => ({ state, text, value: text, actions });
  if (!status) return idle('checking', `Checking ${VIDEO}…`);
  const ui = serverObsUiState(status, now);
  const health = ui === 'running' || ui === 'problem' ? status.health : null;
  if (!health) return idle('down', ui === 'starting' || ui === 'restarting' ? `${VIDEO_CAP} is starting.` : ui === 'silent' ? `${VIDEO_CAP} is not answering.` : `${VIDEO_CAP} is not running.`);
  // The engine answers while OBS inside it is still coming up, and refuses to record until it is.
  if (health.obs === 'starting') return idle('down', `${VIDEO_CAP} is starting.`);
  const record = health.record;
  if (!record) return idle('none', `This version of ${VIDEO} can’t record from here.`);
  const time = runningTime(record, health.at, now);
  if (!record.active) return idle('idle', record.lastFile ? `Not recording. Last recording: ${record.lastFile}` : 'Not recording.', ['start']);
  if (record.paused) return idle('paused', `Paused${time ? ` at ${time}` : ''}`, ['resume', 'stop']);
  return { state: 'recording', text: `Recording${time ? ` ${time}` : ''}`, value: time ?? 'On', actions: ['pause', 'stop'] };
}

const LABEL: Record<RecordAction, string> = { start: 'Record', stop: 'Stop recording', pause: 'Pause', resume: 'Resume' };
export const RECORD_STOP_QUESTION = 'Tap again to stop recording';

export function RecordControl() {
  const snap = useServerObs();
  const status = snap.data;
  const ticking = status?.health?.record?.active === true && !status.health.record.paused;
  const now = useNow(ticking ? 1000 : null);
  const [busy, setBusy] = useState<RecordAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const act = async (action: RecordAction): Promise<void> => {
    setBusy(action);
    setError(null);
    try {
      const { record } = await api.record(action);
      // What the engine says now, at once: the page's next look at the status is up to 5 s away.
      if (record && status?.health) setServerObs({ ...status, health: { ...status.health, record, at: new Date().toISOString() } });
      else void refreshServerObs();
    } catch (err) {
      setError(errorMessage(err));
      void refreshServerObs();
    } finally {
      setBusy(null);
    }
  };
  return <RecordControlView ui={recordUi(status, now)} busy={busy} error={error} onAction={(a) => void act(a)} />;
}

export interface RecordControlViewProps {
  ui: RecordUi;
  busy: RecordAction | null;
  error: string | null;
  onAction: (action: RecordAction) => void;
}

export function RecordControlView({ ui, busy, error, onAction }: RecordControlViewProps) {
  // Always a button in the row: while nothing can be pressed, Record is there and disabled, so the row keeps its height.
  const shown: readonly RecordAction[] = ui.actions.length > 0 ? ui.actions : ['start'];
  return (
    <div className="status-record" data-testid="record-control" data-state={ui.state}>
      <div className="status-record-text" role="status">
        <span className="status-record-label">Recording</span>
        <span className={cx('status-record-state', ui.state === 'recording' && 'is-recording', ui.state === 'paused' && 'is-paused')}>
          {ui.state === 'recording' && <span className="status-record-dot" aria-hidden="true" />}
          {ui.value}
        </span>
      </div>
      <div className="status-record-actions">
        {shown.map((action) =>
          action === 'stop' ? (
            <ConfirmButton key={action} size="sm" variant="secondary" confirmLabel={RECORD_STOP_QUESTION} loading={busy === action} disabled={busy !== null && busy !== action} onConfirm={() => onAction(action)}>
              {LABEL[action]}
            </ConfirmButton>
          ) : (
            <Button key={action} size="sm" variant="secondary" loading={busy === action} disabled={ui.actions.length === 0 || (busy !== null && busy !== action)} onClick={() => onAction(action)}>
              {LABEL[action]}
            </Button>
          ),
        )}
        {/* Where what was recorded is: the Recordings page. */}
        <Link to={SHELL_RECORDINGS_PATH} className={buttonClass('ghost', 'sm')}>
          Recordings
        </Link>
      </div>
      {error && (
        <p className="small text-danger status-record-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
