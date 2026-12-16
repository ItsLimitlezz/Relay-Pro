// CTD OBS on this server (Relay Pro Max): the dashboard card. Health, fps, CPU, skipped frames,
// which outputs feed which profile inputs, the auto go-live default, and "Open CTD OBS" (/obs/,
// through Relay's sign-in). Shown only while server mode is on.

import { SERVER_OBS_PATH, SERVER_OBS_PRODUCT } from '@shared/server-obs';
import { api } from '../api';
import { useAuth } from '../state/auth';
import { errorMessage } from '../state/errors';
import { useApi } from '../state/hooks';
import { useSession } from '../state/live';
import { useProfileContext } from '../state/profile';
import {
  autoGoLiveNote,
  formatCount,
  formatCpu,
  formatFps,
  outputBadge,
  outputTarget,
  refreshServerObs,
  restartQuestion,
  SERVER_OBS_STATE_UI,
  serverObsAlert,
  serverObsHealth,
  serverObsOn,
  serverObsUiState,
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

/** Profile id → name, from the profile list. */
export function useProfileName(): (id: string) => string | null {
  const { profiles } = useProfileContext();
  return (id: string) => profiles?.find((p) => p.id === id)?.name ?? null;
}

/**
 * Auto go-live of the profile CTD OBS feeds: live for the profile on screen, read once (and again
 * when server mode switches) for another one. Null while unknown.
 */
export function useAutoGoLive(targetProfileId: string | null, enabled: boolean): boolean | null {
  const { profileId } = useProfileContext();
  const session = useSession();
  const same = targetProfileId !== null && targetProfileId === profileId;
  const other = useApi(() => (targetProfileId && !same ? api.session(targetProfileId) : Promise.resolve(null)), [targetProfileId, same, enabled]);
  if (!targetProfileId) return null;
  return same ? (session?.autoGoLive ?? null) : (other.data?.autoGoLive ?? null);
}

export function ServerObsCard() {
  const snap = useServerObs();
  const { isAdmin } = useAuth();
  const profileName = useProfileName();
  const autoGoLive = useAutoGoLive(snap.data?.profileId ?? null, snap.data?.enabled === true);
  return <ServerObsCardView snap={snap} isAdmin={isAdmin} profileName={profileName} autoGoLive={autoGoLive} onRestart={restartServerObs} />;
}

export interface ServerObsCardViewProps {
  snap: ServerObsSnapshot;
  isAdmin: boolean;
  profileName: (id: string) => string | null;
  /** Auto go-live of the profile CTD OBS feeds (null: unknown). */
  autoGoLive: boolean | null;
  onRestart: () => void | Promise<unknown>;
}

export function ServerObsCardView({ snap, isAdmin, profileName, autoGoLive, onRestart }: ServerObsCardViewProps) {
  const status = snap.data;
  // Unknown (never loaded), no CTD OBS on this server, or off: nothing on the dashboard.
  if (!snap.available || !status || !serverObsOn(status)) return null;
  const uiState = serverObsUiState(status);
  const ui = SERVER_OBS_STATE_UI[uiState];
  const alert = serverObsAlert(status);
  const health = uiState === 'running' ? status.health : null;
  const auto = autoGoLiveNote(autoGoLive, status.profileId, profileName);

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
          <a className={buttonClass('primary', 'sm')} href={SERVER_OBS_PATH}>
            Open CTD OBS
          </a>
        </>
      }
    >
      <p className={alert ? 'server-obs-health text-danger' : 'server-obs-health muted small'} role={alert ? 'alert' : 'status'}>
        {serverObsHealth(status)}
      </p>
      {snap.error && (
        <p className="small text-warn" role="status">
          Couldn’t refresh: {snap.error}. Showing the last known status.
        </p>
      )}
      <dl className="kv server-obs-stats">
        <dt>Frame rate</dt>
        <dd>{formatFps(health?.fps)}</dd>
        <dt>CPU</dt>
        <dd>{formatCpu(health?.cpu)}</dd>
        <dt>Skipped frames</dt>
        <dd>{formatCount(health?.skippedFrames)}</dd>
        <dt>Restarts</dt>
        <dd>{formatCount(status.restarts)}</dd>
      </dl>
      <h3 className="server-obs-subhead">Outputs</h3>
      <ul className="server-obs-outputs">
        {(['landscape', 'vertical'] as const).map((feed) => {
          const badge = outputBadge(health ? health.outputs[feed] : null);
          return (
            <li key={feed} className="server-obs-output">
              <span className="server-obs-output-label">{feed === 'landscape' ? 'Landscape output' : 'Vertical output'}</span>
              <span className="server-obs-output-target truncate">{outputTarget(feed, status.profileId, profileName)}</span>
              <Badge tone={badge.tone} dot={badge.tone === 'live'}>
                {badge.label}
              </Badge>
            </li>
          );
        })}
      </ul>
      {auto && (
        <p className={auto.tone === 'warn' ? 'small text-warn server-obs-auto' : 'small muted server-obs-auto'} role={auto.tone === 'warn' ? 'status' : undefined}>
          {auto.text}
        </p>
      )}
      {isAdmin && (
        <div className="row server-obs-actions">
          <ConfirmButton size="sm" variant={alert ? 'primary' : 'secondary'} confirmLabel={restartQuestion(status)} onConfirm={onRestart}>
            Restart CTD OBS
          </ConfirmButton>
        </div>
      )}
    </Card>
  );
}
