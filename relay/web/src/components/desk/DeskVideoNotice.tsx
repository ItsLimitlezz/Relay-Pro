// Relay Max: what the Studio shows in place of the scenes and the screens while video can't be
// worked: starting, not answering, not running, switched off. The words, and Restart video with its
// question, are those of the page at /obs/ (pages/SwitcherPage.tsx) and of Settings › Video.

import type { SessionStatus } from '@shared/types';
import { VIDEO } from '@shared/words';
import { SWITCHER_HEADINGS, type SwitcherWait } from '../../pages/SwitcherPage';
import { restartQuestion, serverObsHealth, VIDEO_OFF_FIX, VIDEO_OFF_WHY, type ServerObsSnapshot } from '../../state/server-obs';
import { ConfirmButton } from '../ConfirmButton';
import { Spinner } from '../Spinner';

export interface DeskVideoNoticeProps {
  wait: SwitcherWait;
  snap: Pick<ServerObsSnapshot, 'data' | 'error'>;
  /** Video runs, but the scenes could not be read: why. */
  error?: string | null;
  isAdmin: boolean;
  fedStatus: SessionStatus | null;
  onRestart: () => void;
  now?: number;
}

export function DeskVideoNotice({ wait, snap, error = null, isAdmin, fedStatus, onRestart, now = Date.now() }: DeskVideoNoticeProps) {
  const status = snap.data;
  const alert = wait === 'down' || wait === 'silent';
  const waiting = wait === 'checking' || wait === 'starting' || wait === 'back';
  const text =
    wait === 'off'
      ? `${VIDEO_OFF_WHY} ${isAdmin ? VIDEO_OFF_FIX : 'The person who runs this server can change that.'}`
      : wait === 'back'
        ? (error ?? 'Reading your scenes…')
        : wait === 'checking' || !status
          ? snap.error
            ? `Couldn’t read the ${VIDEO} status: ${snap.error}. Trying again.`
            : 'Your scenes show here in a moment.'
          : serverObsHealth(status, now);
  return (
    <section className="desk-panel desk-notice" aria-labelledby="desk-notice-title" aria-busy={waiting || undefined} data-testid="desk-notice" data-wait={wait}>
      <h2 id="desk-notice-title">
        {waiting && <Spinner size="sm" label={null} />} {wait === 'back' ? 'Scenes' : SWITCHER_HEADINGS[wait]}
      </h2>
      <p className={alert ? 'text-danger' : 'muted'} role={alert ? 'alert' : 'status'}>
        {text}
      </p>
      {wait === 'starting' && <p className="small muted">Your scenes show here by themselves as soon as {VIDEO} runs. Nothing to do but wait.</p>}
      {alert && (
        <p className="small muted">
          The show has no picture until {VIDEO} is back. {isAdmin ? `Restart ${VIDEO} to bring it back.` : `An administrator can restart ${VIDEO}.`}
        </p>
      )}
      {isAdmin && status?.enabled && wait !== 'back' && wait !== 'checking' && (
        <div>
          <ConfirmButton variant={alert ? 'primary' : 'secondary'} confirmLabel={restartQuestion(status, fedStatus)} onConfirm={onRestart}>
            Restart {VIDEO}
          </ConfirmButton>
        </div>
      )}
    </section>
  );
}
