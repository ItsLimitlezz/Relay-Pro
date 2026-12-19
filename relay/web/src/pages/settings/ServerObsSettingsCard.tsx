// Settings → OBS → "CTD OBS on this server" (Relay Max): the on/off switch, the state, a restart
// button and the auto go-live default. Server-wide, not per profile. RELAY_PRO_OBS=1 keeps it on
// whatever the switch says. Hidden when this server has no CTD OBS (GET /api/system/obs is 404).
// The status is read once when this opens, and again every 5 s only while CTD OBS is on.

import { useState } from 'react';
import { SERVER_OBS_ENV, SERVER_OBS_PATH, SERVER_OBS_PRODUCT } from '@shared/server-obs';
import { SWITCHER, VIDEO, VIDEO_CAP } from '@shared/words';
import type { SessionStatus } from '@shared/types';
import { api } from '../../api';
import { Badge } from '../../components/Badge';
import { Button, buttonClass } from '../../components/Button';
import { Card } from '../../components/Card';
import { ConfirmButton } from '../../components/ConfirmButton';
import { restartServerObs, useAutoGoLive, useFedStatus, useProfileName } from '../../components/ServerObsCard';
import { Spinner } from '../../components/Spinner';
import { toast } from '../../components/Toast';
import { Toggle } from '../../components/Toggle';
import { cx } from '../../components/utils';
import { errorMessage } from '../../state/errors';
import {
  autoGoLiveNote,
  profileWords,
  refreshServerObs,
  restartQuestion,
  SERVER_OBS_STATE_UI,
  serverObsAlert,
  serverObsHealth,
  serverObsUiState,
  serverObsWarning,
  setServerObs,
  turnOffQuestion,
  useServerObs,
  type ServerObsSnapshot,
} from '../../state/server-obs';

const TITLE = VIDEO_CAP;

export function ServerObsSettingsCard() {
  const snap = useServerObs();
  const profileName = useProfileName();
  const enabled = snap.data?.enabled === true;
  const fedId = enabled ? (snap.data?.profileId ?? null) : null;
  const autoGoLive = useAutoGoLive(fedId, enabled);
  const fedStatus = useFedStatus(fedId);
  const [saving, setSaving] = useState(false);
  const toggle = async (on: boolean) => {
    setSaving(true);
    try {
      setServerObs(await api.putServerObs(on));
      // What that means for auto go-live is on this card once it is read (the line under the state): not claimed here.
      toast.success(on ? `${VIDEO_CAP} is on.` : `${VIDEO_CAP} is off.`);
    } catch (err) {
      toast.error(errorMessage(err));
      void refreshServerObs();
    } finally {
      setSaving(false);
    }
  };
  return (
    <ServerObsSettingsView
      snap={snap}
      saving={saving}
      profileName={profileName}
      autoGoLive={autoGoLive}
      fedStatus={fedStatus}
      onToggle={toggle}
      onRestart={restartServerObs}
      onRetry={() => void refreshServerObs()}
    />
  );
}

export interface ServerObsSettingsViewProps {
  snap: ServerObsSnapshot;
  saving: boolean;
  profileName: (id: string) => string | null;
  /** Auto go-live of the profile CTD OBS feeds (null: unknown). */
  autoGoLive: boolean | null;
  /** Whether that profile is live now (null: unknown). */
  fedStatus?: SessionStatus | null;
  onToggle: (enabled: boolean) => void;
  onRestart: () => void | Promise<unknown>;
  onRetry: () => void;
  /** Tests: start with the turn-off question open. */
  initialAsk?: boolean;
  /** Tests: the time "now" (how long a running CTD OBS has gone without a health report). */
  now?: number;
}

export function ServerObsSettingsView({ snap, saving, profileName, autoGoLive, fedStatus = null, onToggle, onRestart, onRetry, initialAsk = false, now = Date.now() }: ServerObsSettingsViewProps) {
  // Turning off while something is at stake asks first; an idle server keeps the one-click switch.
  const [askOff, setAskOff] = useState(initialAsk);
  if (!snap.available) return null; // this server has no CTD OBS
  const status = snap.data;
  if (!status) {
    return (
      <Card title={TITLE} subtitle={SERVER_OBS_PRODUCT}>
        {snap.error ? (
          <p className="small muted" role="alert">
            Couldn’t load the {VIDEO} settings: {snap.error}{' '}
            <Button size="sm" onClick={onRetry}>
              Try again
            </Button>
          </p>
        ) : (
          <div className="row muted" role="status">
            <Spinner size="sm" /> Loading…
          </div>
        )}
      </Card>
    );
  }

  const on = status.enabled;
  const ui = SERVER_OBS_STATE_UI[serverObsUiState(status, now)];
  const alert = serverObsAlert(status, now);
  const warning = serverObsWarning(status, now);
  const name = profileWords(status.profileId, profileName);
  const offQuestion = turnOffQuestion(status, profileName, fedStatus);
  const auto = on ? autoGoLiveNote(autoGoLive, status.profileId, profileName) : null;
  const change = (enabled: boolean) => {
    if (!enabled && offQuestion) setAskOff(true);
    else onToggle(enabled);
  };

  return (
    <Card
      title={TITLE}
      subtitle={`${SERVER_OBS_PRODUCT}: the picture is put together on the server itself, in the ${SWITCHER}, with no PC needed.`}
      actions={
        <Badge tone={ui.tone} dot pulse={ui.pulse}>
          {ui.label}
        </Badge>
      }
    >
      <div className="stack">
        <Toggle
          checked={on}
          onChange={change}
          busy={saving}
          disabled={status.forced}
          label={`Run ${VIDEO} on this server`}
          aria-describedby="server-obs-help"
        />
        <p id="server-obs-help" className="small muted">
          {status.forced
            ? `On because ${SERVER_OBS_ENV}=1 is set for this server. Remove it to control this here.`
            : on
              ? `The ${SWITCHER} feeds ${name}’s landscape and vertical inputs. Turning it off stops ${VIDEO} and whatever is being sent.`
              : `Off unless you turn it on. When on, the ${SWITCHER} feeds ${name}’s landscape and vertical inputs, and auto go-live for ${name} is turned off so Relay doesn’t go live the moment ${VIDEO} starts. You can turn it on for ${name} on the dashboard; you are asked to confirm.`}
        </p>
        {askOff && offQuestion && (
          <div
            className="alert alert-warn"
            role="alertdialog"
            aria-label={`Confirm turning off ${VIDEO}`}
            aria-describedby="server-obs-off-question"
            onKeyDown={(e) => {
              if (e.key === 'Escape') setAskOff(false);
            }}
          >
            <p id="server-obs-off-question">{offQuestion}</p>
            <div className="row">
              <Button
                size="sm"
                variant="danger"
                loading={saving}
                onClick={() => {
                  setAskOff(false);
                  onToggle(false);
                }}
              >
                Turn off
              </Button>
              {/* Focus goes to the safe answer: Enter or Space on arrival changes nothing. */}
              <Button size="sm" variant="ghost" autoFocus onClick={() => setAskOff(false)}>
                Cancel
              </Button>
            </div>
          </div>
        )}
        {snap.error && (
          <p className="small text-warn" role="status">
            Couldn’t refresh: {snap.error}. Showing the last known status.
          </p>
        )}
        <p className={cx('small', alert ? 'text-danger' : warning ? 'text-warn' : 'muted')} role={alert ? 'alert' : 'status'}>
          {serverObsHealth(status, now)}
        </p>
        {auto && (
          <p className={auto.tone === 'warn' ? 'small text-warn' : 'small muted'} role={auto.tone === 'warn' ? 'status' : undefined}>
            {auto.text}
          </p>
        )}
        {on && (
          <div className="row">
            <ConfirmButton size="sm" variant={alert ? 'primary' : 'secondary'} confirmLabel={restartQuestion(status, fedStatus)} onConfirm={onRestart}>
              Restart {VIDEO}
            </ConfirmButton>
            <a className={buttonClass('secondary', 'sm')} href={SERVER_OBS_PATH}>
              Open the {SWITCHER}
            </a>
          </div>
        )}
      </div>
    </Card>
  );
}
