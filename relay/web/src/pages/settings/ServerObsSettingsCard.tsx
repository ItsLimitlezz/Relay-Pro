// Settings → OBS → "CTD OBS on this server" (Relay Pro Max): the on/off switch, the state, a restart
// button and the auto go-live default. Server-wide, not per profile. RELAY_PRO_OBS=1 keeps it on
// whatever the switch says. Hidden when this server has no CTD OBS (GET /api/system/obs is 404).

import { useState } from 'react';
import { SERVER_OBS_ENV, SERVER_OBS_PATH, SERVER_OBS_PRODUCT } from '@shared/server-obs';
import { api } from '../../api';
import { Badge } from '../../components/Badge';
import { Button, buttonClass } from '../../components/Button';
import { Card } from '../../components/Card';
import { ConfirmButton } from '../../components/ConfirmButton';
import { restartServerObs, useAutoGoLive, useProfileName } from '../../components/ServerObsCard';
import { Spinner } from '../../components/Spinner';
import { toast } from '../../components/Toast';
import { Toggle } from '../../components/Toggle';
import { errorMessage } from '../../state/errors';
import {
  autoGoLiveNote,
  refreshServerObs,
  restartQuestion,
  SERVER_OBS_STATE_UI,
  serverObsAlert,
  serverObsHealth,
  serverObsUiState,
  setServerObs,
  turnOffQuestion,
  useServerObs,
  type ServerObsSnapshot,
} from '../../state/server-obs';

const TITLE = 'CTD OBS on this server';

export function ServerObsSettingsCard() {
  const snap = useServerObs();
  const profileName = useProfileName();
  const autoGoLive = useAutoGoLive(snap.data?.profileId ?? null, snap.data?.enabled === true);
  const [saving, setSaving] = useState(false);
  const toggle = async (enabled: boolean) => {
    setSaving(true);
    try {
      const next = await api.putServerObs(enabled);
      setServerObs(next);
      const name = profileName(next.profileId) ?? next.profileId;
      toast.success(enabled ? `CTD OBS on this server is on. Auto go-live is off for ${name}.` : 'CTD OBS on this server is off.');
    } catch (err) {
      toast.error(errorMessage(err));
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
  onToggle: (enabled: boolean) => void;
  onRestart: () => void | Promise<unknown>;
  onRetry: () => void;
  /** Tests: start with the turn-off question open. */
  initialAsk?: boolean;
}

export function ServerObsSettingsView({ snap, saving, profileName, autoGoLive, onToggle, onRestart, onRetry, initialAsk = false }: ServerObsSettingsViewProps) {
  // Turning off while an output is sending asks first; an idle server keeps the one-click switch.
  const [askOff, setAskOff] = useState(initialAsk);
  if (!snap.available) return null; // this server has no CTD OBS
  const status = snap.data;
  if (!status) {
    return (
      <Card title={TITLE} subtitle={SERVER_OBS_PRODUCT}>
        {snap.error ? (
          <p className="small muted" role="alert">
            Couldn’t load CTD OBS on this server: {snap.error}{' '}
            <Button size="sm" onClick={onRetry}>
              Try again
            </Button>
          </p>
        ) : (
          <div className="row muted">
            <Spinner size="sm" /> Loading…
          </div>
        )}
      </Card>
    );
  }

  const on = status.enabled;
  const ui = SERVER_OBS_STATE_UI[serverObsUiState(status)];
  const alert = serverObsAlert(status);
  const name = profileName(status.profileId) ?? status.profileId;
  const offQuestion = turnOffQuestion(status, profileName);
  const auto = on ? autoGoLiveNote(autoGoLive, status.profileId, profileName) : null;
  const change = (enabled: boolean) => {
    if (!enabled && offQuestion) setAskOff(true);
    else onToggle(enabled);
  };

  return (
    <Card
      title={TITLE}
      subtitle={`${SERVER_OBS_PRODUCT}: CTD OBS runs on the server itself, with no PC needed. Reached at ${SERVER_OBS_PATH} with your Relay sign-in.`}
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
          label="Run CTD OBS on this server"
          aria-describedby="server-obs-help"
        />
        <p id="server-obs-help" className="small muted">
          {status.forced
            ? `On because ${SERVER_OBS_ENV}=1 is set for this server. Remove it to control this here.`
            : on
              ? `CTD OBS sends ${name}’s landscape and vertical inputs. Turning it off stops CTD OBS and whatever it is sending.`
              : `Off unless you turn it on. When on, CTD OBS sends ${name}’s landscape and vertical inputs, and auto go-live for ${name} is turned off so Relay doesn’t go live the moment CTD OBS starts.`}
        </p>
        {askOff && offQuestion && (
          <div className="alert alert-warn" role="alertdialog" aria-label="Confirm turning off CTD OBS on this server">
            <p>{offQuestion}</p>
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
              <Button size="sm" variant="ghost" onClick={() => setAskOff(false)}>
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
        <p className={alert ? 'small text-danger' : 'small muted'} role={alert ? 'alert' : 'status'}>
          {serverObsHealth(status)}
        </p>
        {auto && <p className={auto.tone === 'warn' ? 'small text-warn' : 'small muted'}>{auto.text}</p>}
        {on && (
          <div className="row">
            <ConfirmButton size="sm" variant={alert ? 'primary' : 'secondary'} confirmLabel={restartQuestion(status)} onConfirm={onRestart}>
              Restart CTD OBS
            </ConfirmButton>
            <a className={buttonClass('secondary', 'sm')} href={SERVER_OBS_PATH}>
              Open CTD OBS
            </a>
          </div>
        )}
      </div>
    </Card>
  );
}
