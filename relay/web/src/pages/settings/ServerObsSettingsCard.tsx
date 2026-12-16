// Settings → OBS → "CTD OBS on this server" (Relay Pro Max): the on/off switch, the state and a
// restart button. Server-wide, not per profile. RELAY_PRO_OBS=1 keeps it on whatever the switch says.

import { useState } from 'react';
import { SERVER_OBS_ENV, SERVER_OBS_PATH, SERVER_OBS_PRODUCT, type ServerObsResponse } from '@shared/server-obs';
import { api } from '../../api';
import { Badge } from '../../components/Badge';
import { Button, buttonClass } from '../../components/Button';
import { Card } from '../../components/Card';
import { ConfirmButton } from '../../components/ConfirmButton';
import { restartServerObs } from '../../components/ServerObsCard';
import { Spinner } from '../../components/Spinner';
import { toast } from '../../components/Toast';
import { Toggle } from '../../components/Toggle';
import { errorMessage } from '../../state/errors';
import { refreshServerObs, SERVER_OBS_STATE_UI, serverObsHealth, setServerObs, useServerObs, type ServerObsSnapshot } from '../../state/server-obs';

const TITLE = 'CTD OBS on this server';

export function ServerObsSettingsCard() {
  const snap = useServerObs();
  const [saving, setSaving] = useState(false);
  const toggle = async (enabled: boolean) => {
    setSaving(true);
    try {
      setServerObs(await api.putServerObs(enabled));
      toast.success(enabled ? 'CTD OBS on this server is on.' : 'CTD OBS on this server is off.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };
  return <ServerObsSettingsView snap={snap} saving={saving} onToggle={toggle} onRestart={restartServerObs} onRetry={() => void refreshServerObs()} />;
}

export interface ServerObsSettingsViewProps {
  snap: ServerObsSnapshot;
  saving: boolean;
  onToggle: (enabled: boolean) => void;
  onRestart: () => void | Promise<unknown>;
  onRetry: () => void;
}

export function ServerObsSettingsView({ snap, saving, onToggle, onRestart, onRetry }: ServerObsSettingsViewProps) {
  const data: ServerObsResponse | null = snap.data;
  if (!data) {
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

  const { status, available, envForced, setting } = data;
  const on = status.enabled;
  const ui = SERVER_OBS_STATE_UI[status.state];
  const crashed = status.state === 'crashed';
  const canRestart = available && on;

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
          checked={envForced || setting}
          onChange={onToggle}
          busy={saving}
          disabled={envForced}
          label="Run CTD OBS on this server"
          aria-describedby="server-obs-help"
        />
        <p id="server-obs-help" className="small muted">
          {envForced
            ? `On because ${SERVER_OBS_ENV}=1 is set for this server. Remove it to control this here.`
            : 'Off unless you turn it on. Turning it off stops CTD OBS and whatever it is sending.'}
        </p>
        {snap.error && (
          <p className="small text-warn" role="status">
            Couldn’t refresh: {snap.error}. Showing the last known status.
          </p>
        )}
        {!available ? (
          <p className="small muted" role="status">
            This server can’t run CTD OBS: its image has no CTD OBS. {on ? 'The setting is kept for when it does.' : ''}
          </p>
        ) : (
          <p className={crashed ? 'small text-danger' : 'small muted'} role={crashed ? 'alert' : 'status'}>
            {serverObsHealth(status, available)}
          </p>
        )}
        {canRestart && (
          <div className="row">
            <ConfirmButton size="sm" variant={crashed ? 'primary' : 'secondary'} confirmLabel="Restart CTD OBS now?" onConfirm={onRestart}>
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
