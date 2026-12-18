// Relay Max: what a person sees at /obs/ while the Switcher can't be shown (docs/relay-pro/
// ONE-APP.md, build step 3). The Switcher itself is the video engine's own page, behind Relay's
// proxy; while video is switched off, starting or not running, the proxy answers with Relay's web
// UI instead (server/src/studio/obs-proxy.ts: sendHttp), and this page says, inside Relay's own
// header, what the state is and what can be done: wait, or for an admin Restart video. It reads
// the same status as the dashboard card, every 5 s, and opens the Switcher by itself as soon as
// video runs again.
//
// Never reached in Relay Pro: it has no /obs/ and no such route (router.tsx).

import { useEffect } from 'react';
import type { ServerObsStatus } from '@shared/server-obs';
import type { SessionStatus } from '@shared/types';
import { SWITCHER, VIDEO, VIDEO_CAP } from '@shared/words';
import { Button, buttonClass } from '../components/Button';
import { Card } from '../components/Card';
import { ConfirmButton } from '../components/ConfirmButton';
import { restartServerObs, useFedStatus } from '../components/ServerObsCard';
import { Spinner } from '../components/Spinner';
import { cx } from '../components/utils';
import { useAuth } from '../state/auth';
import { refreshServerObs, restartQuestion, SERVER_OBS_POLL_MS, serverObsHealth, serverObsUiState, useServerObs, type ServerObsSnapshot } from '../state/server-obs';

/** The heading: the one thing a person needs to know at a glance. */
export type SwitcherWait = 'checking' | 'off' | 'starting' | 'silent' | 'down' | 'back';

/** `running` with a healthy answer means video is back: everything else is a reason this page is shown. */
export function switcherWait(snap: Pick<ServerObsSnapshot, 'data' | 'available'>, now: number = Date.now()): SwitcherWait {
  const status = snap.data;
  if (!status) return snap.available ? 'checking' : 'off';
  if (!status.enabled) return 'off';
  const ui = serverObsUiState(status, now);
  // Running, also with a problem of its own to report: the Switcher's page can be shown, and says it itself.
  if (ui === 'running' || ui === 'problem') return 'back';
  if (ui === 'off') return 'off';
  if (ui === 'silent') return 'silent';
  return ui === 'starting' || ui === 'restarting' ? 'starting' : 'down';
}

export const SWITCHER_HEADINGS: Record<SwitcherWait, string> = {
  checking: `Checking ${VIDEO}…`,
  off: `${VIDEO_CAP} is switched off`,
  starting: `${VIDEO_CAP} is starting`,
  silent: `${VIDEO_CAP} is not answering`,
  down: `${VIDEO_CAP} is not running`,
  back: `${VIDEO_CAP} is running`,
};

/** A reload opens the Switcher once video answers again. Not more often than this, so a page that comes back here does not spin. */
export const SWITCHER_REOPEN_MS = 10_000;
const REOPENED_KEY = 'relay.switcher.reopened';

/** Whether this page may reload by itself now (it did not just do so). */
export function mayReopen(storage: Pick<Storage, 'getItem'> | null, now: number = Date.now()): boolean {
  try {
    const last = Number(storage?.getItem(REOPENED_KEY) ?? 0);
    return !Number.isFinite(last) || now - last >= SWITCHER_REOPEN_MS;
  } catch {
    return true;
  }
}

function reopen(): void {
  try {
    sessionStorage.setItem(REOPENED_KEY, String(Date.now()));
  } catch {
    /* blocked storage: the button below still opens it */
  }
  location.reload();
}

export interface SwitcherPageViewProps {
  snap: Pick<ServerObsSnapshot, 'data' | 'available' | 'error'>;
  isAdmin: boolean;
  fedStatus?: SessionStatus | null;
  onRestart: () => void;
  onOpen: () => void;
  now?: number;
}

export function SwitcherPageView({ snap, isAdmin, fedStatus = null, onRestart, onOpen, now = Date.now() }: SwitcherPageViewProps) {
  const wait = switcherWait(snap, now);
  const status: ServerObsStatus | null = snap.data;
  const alert = wait === 'down' || wait === 'silent';
  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>{SWITCHER}</h1>
          <p>Where the picture is put together, on the server itself.</p>
        </div>
      </div>
      <Card
        className="switcher-wait"
        title={<span id="switcher-wait-title">{SWITCHER_HEADINGS[wait]}</span>}
        aria-labelledby="switcher-wait-title"
        aria-busy={wait === 'checking' || wait === 'starting' || undefined}
      >
        <div className="stack">
          {wait === 'checking' && (
            <p className="muted" role="status">
              <Spinner /> {snap.error ? `Couldn’t read the ${VIDEO} status: ${snap.error}. Trying again.` : `The ${SWITCHER} opens here as soon as ${VIDEO} answers.`}
            </p>
          )}
          {wait === 'off' && (
            <p className="muted" role="status">
              {isAdmin ? `The ${SWITCHER} needs ${VIDEO} running on this server. Turn it on in Settings.` : `The ${SWITCHER} needs ${VIDEO} running on this server. An administrator turns it on in Settings.`}
            </p>
          )}
          {status && wait !== 'off' && (
            <p className={cx(alert ? 'text-danger' : 'muted')} role={alert ? 'alert' : 'status'}>
              {wait === 'back' ? `Opening the ${SWITCHER}…` : serverObsHealth(status, now)}
            </p>
          )}
          {wait === 'starting' && <p className="small muted">The {SWITCHER} opens here by itself as soon as {VIDEO} runs. Nothing to do but wait.</p>}
          {alert && (
            <p className="small muted">
              A show the {SWITCHER} feeds has no picture until {VIDEO} is back. {isAdmin ? `Restart ${VIDEO} to bring it back.` : `An administrator can restart ${VIDEO}.`}
            </p>
          )}
          <div className="row">
            {isAdmin && status?.enabled && wait !== 'back' && (
              <ConfirmButton size="sm" variant={alert ? 'primary' : 'secondary'} confirmLabel={restartQuestion(status, fedStatus)} onConfirm={onRestart}>
                Restart {VIDEO}
              </ConfirmButton>
            )}
            {isAdmin && wait === 'off' && (
              <a className={buttonClass('primary', 'sm')} href="/settings?tab=obs">
                Open Settings
              </a>
            )}
            <Button size="sm" variant="secondary" onClick={onOpen}>
              {wait === 'back' ? `Open the ${SWITCHER}` : 'Try again'}
            </Button>
          </div>
        </div>
      </Card>
    </div>
  );
}

export function SwitcherPage() {
  const snap = useServerObs();
  const { isAdmin } = useAuth();
  const fedStatus = useFedStatus(snap.data?.enabled ? (snap.data.profileId ?? null) : null);
  const wait = switcherWait(snap);
  const back = wait === 'back';
  // The shared status is not read again once it says off (nothing else needs it then). This page
  // is waiting for exactly that to change, so it goes on asking while it is on screen.
  useEffect(() => {
    if (wait !== 'off') return undefined;
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') void refreshServerObs();
    }, SERVER_OBS_POLL_MS);
    return () => clearInterval(timer);
  }, [wait]);
  // Video answers again: the same address is the Switcher now.
  useEffect(() => {
    if (back && mayReopen(typeof sessionStorage === 'undefined' ? null : sessionStorage)) reopen();
  }, [back]);
  return <SwitcherPageView snap={snap} isAdmin={isAdmin} fedStatus={fedStatus} onRestart={() => void restartServerObs()} onOpen={reopen} />;
}
