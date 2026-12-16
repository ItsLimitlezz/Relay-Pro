// CTD OBS on this server (Relay Pro Max): the dashboard card. Health, fps, CPU, skipped frames,
// which outputs feed which profile inputs, and "Open CTD OBS" (/obs/, through Relay's sign-in).
// Shown only while server mode is on.

import type { ServerObsResponse } from '@shared/server-obs';
import { SERVER_OBS_PATH, SERVER_OBS_PRODUCT } from '@shared/server-obs';
import { api } from '../api';
import { useAuth } from '../state/auth';
import { errorMessage } from '../state/errors';
import { useProfileContext } from '../state/profile';
import {
  formatCount,
  formatCpu,
  formatFps,
  outputTarget,
  refreshServerObs,
  restartQuestion,
  SERVER_OBS_STATE_UI,
  serverObsHealth,
  serverObsOn,
  setServerObs,
  useServerObs,
  type ServerObsSnapshot,
} from '../state/server-obs';
import { Badge } from './Badge';
import { buttonClass } from './Button';
import { Card } from './Card';
import { ConfirmButton } from './ConfirmButton';
import { toast } from './Toast';

/** Restart CTD OBS (admin), with a toast either way. */
export async function restartServerObs(): Promise<void> {
  try {
    setServerObs(await api.restartServerObs());
    toast.success('Restarting CTD OBS.');
  } catch (err) {
    toast.error(errorMessage(err));
    void refreshServerObs();
  }
}

export function ServerObsCard() {
  const snap = useServerObs();
  const { isAdmin } = useAuth();
  const { profiles } = useProfileContext();
  const profileName = (id: string) => profiles?.find((p) => p.id === id)?.name ?? null;
  return <ServerObsCardView snap={snap} isAdmin={isAdmin} profileName={profileName} onRestart={restartServerObs} />;
}

export interface ServerObsCardViewProps {
  snap: ServerObsSnapshot;
  isAdmin: boolean;
  profileName: (id: string) => string | null;
  onRestart: () => void | Promise<unknown>;
}

export function ServerObsCardView({ snap, isAdmin, profileName, onRestart }: ServerObsCardViewProps) {
  const data: ServerObsResponse | null = snap.data;
  // Unknown (never loaded) or off: nothing on the dashboard.
  if (!data || !serverObsOn(data)) return null;
  const { status, available } = data;
  const ui = SERVER_OBS_STATE_UI[status.state];
  const running = status.state === 'running';
  const crashed = status.state === 'crashed';
  const landscape = outputTarget(status.outputs.landscape, profileName);
  const vertical = outputTarget(status.outputs.vertical, profileName);

  return (
    <Card
      className="server-obs-card"
      aria-labelledby="server-obs-card-title"
      title={<span id="server-obs-card-title">CTD OBS on this server</span>}
      subtitle={SERVER_OBS_PRODUCT}
      actions={
        <>
          <Badge tone={ui.tone} dot pulse={ui.pulse}>
            {ui.label}
          </Badge>
          {available && (
            <a className={buttonClass('primary', 'sm')} href={SERVER_OBS_PATH}>
              Open CTD OBS
            </a>
          )}
        </>
      }
    >
      <p className={crashed ? 'server-obs-health text-danger' : 'server-obs-health muted small'} role={crashed ? 'alert' : 'status'}>
        {serverObsHealth(status, available)}
      </p>
      {snap.error && (
        <p className="small text-warn" role="status">
          Couldn’t refresh: {snap.error}. Showing the last known status.
        </p>
      )}
      {available && (
        <>
          <dl className="kv server-obs-stats">
            <dt>Frame rate</dt>
            <dd>{running ? formatFps(status.fps) : '—'}</dd>
            <dt>CPU</dt>
            <dd>{running ? formatCpu(status.cpu) : '—'}</dd>
            <dt>Skipped frames</dt>
            <dd>{running ? formatCount(status.skippedFrames) : '—'}</dd>
            <dt>Restarts</dt>
            <dd>{formatCount(status.restarts)}</dd>
          </dl>
          <h3 className="server-obs-subhead">Outputs</h3>
          <ul className="server-obs-outputs">
            <OutputRow label="Landscape output" target={landscape} running={running} />
            <OutputRow label="Vertical output" target={vertical} running={running} />
          </ul>
        </>
      )}
      {isAdmin && available && (crashed || running || status.state === 'starting') && (
        <div className="row server-obs-actions">
          <ConfirmButton size="sm" variant={crashed ? 'primary' : 'secondary'} confirmLabel={restartQuestion(status)} onConfirm={onRestart}>
            Restart CTD OBS
          </ConfirmButton>
        </div>
      )}
    </Card>
  );
}

function OutputRow({ label, target, running }: { label: string; target: { text: string; active: boolean }; running: boolean }) {
  const sending = running && target.active;
  return (
    <li className="server-obs-output">
      <span className="server-obs-output-label">{label}</span>
      <span className="server-obs-output-target truncate">{target.text}</span>
      <Badge tone={sending ? 'live' : 'neutral'} dot={sending}>
        {sending ? 'Sending' : 'Idle'}
      </Badge>
    </li>
  );
}
