// CTD OBS on this server (Relay Max): the dashboard card. Health, fps, CPU, skipped frames,
// which outputs feed which profile inputs, why auto go-live is off for that profile and how to turn
// it on, and "Open CTD OBS" (/obs/, through Relay's sign-in). Shown only while server mode is on,
// which the page knows from the shell's answer (state/shell.ts): with it off, nothing is asked.

import { useEffect, useState } from 'react';
import { SERVER_OBS_PRODUCT } from '@shared/server-obs';
import { SWITCHER, VIDEO, VIDEO_CAP } from '@shared/words';
import type { SessionStatus } from '@shared/types';
import { api } from '../api';
import { useAuth } from '../state/auth';
import { errorMessage } from '../state/errors';
import { useApi } from '../state/hooks';
import { useSession } from '../state/live';
import { useProfileContext } from '../state/profile';
import {
  recordingValue,
  formatRenderTime,
  formatMemory,
  autoGoLiveNote,
  bothFormatsWarning,
  restartsValue,
  SOFTWARE_RENDERING_TEXT,
  softwareRenderingTitle,
  supportedSetupNote,
  formatCount,
  formatCpu,
  formatFps,
  OUTPUT_UNKNOWN,
  outputBadge,
  outputTarget,
  profileWords,
  refreshServerObs,
  repeatedFrames,
  repeatedFramesText,
  repeatedFramesValue,
  restartQuestion,
  SERVER_OBS_STATE_UI,
  serverObsAlert,
  serverObsHealth,
  serverObsOn,
  serverObsUiState,
  serverObsWarning,
  setServerObs,
  useServerObs,
  verticalMadeText,
  verticalOutputBadge,
  type ServerObsSnapshot,
} from '../state/server-obs';
import { useServerObsOn } from '../state/shell';
import { Badge } from './Badge';
import { Button } from './Button';
import { Card } from './Card';
import { ConfirmButton } from './ConfirmButton';
import { toast } from './Toast';
import { cx } from './utils';

/** Restart CTD OBS (admin), with a toast either way. */
export async function restartServerObs(): Promise<void> {
  try {
    setServerObs(await api.restartServerObs());
    toast.success(`Restarting ${VIDEO}.`);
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

/** Whether the profile CTD OBS feeds is live now (from the profile list every page has); null when unknown. */
export function useFedStatus(targetProfileId: string | null): SessionStatus | null {
  const { profiles } = useProfileContext();
  return (targetProfileId && profiles?.find((p) => p.id === targetProfileId)?.status) || null;
}

/** How often auto go-live of a profile that is not the one on screen is read again (the one on screen is live). */
const OTHER_PROFILE_MS = 30_000;

/** What the card needs of the session of the profile CTD OBS feeds. */
export interface FedSession {
  /** Auto go-live of that profile (null: unknown). */
  autoGoLive: boolean | null;
  /** Frames a second Relay measures on that profile's landscape input while it is online (null: unknown or offline). */
  landscapeFps: number | null;
}

/**
 * The session of the profile CTD OBS feeds: live for the profile on screen; for another one read
 * when the card appears and every 30 s. Nothing is asked while CTD OBS is off.
 */
export function useFedSession(targetProfileId: string | null, enabled: boolean): FedSession {
  const { profileId } = useProfileContext();
  const session = useSession();
  const same = targetProfileId !== null && targetProfileId === profileId;
  const other = enabled && targetProfileId !== null && !same ? targetProfileId : null;
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!other) return;
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') setRound((n) => n + 1);
    }, OTHER_PROFILE_MS);
    return () => clearInterval(timer);
  }, [other]);
  const read = useApi(() => (other ? api.session(other) : Promise.resolve(null)), [other, round]);
  if (!enabled || !targetProfileId) return { autoGoLive: null, landscapeFps: null };
  const fed = same ? session : read.data;
  const landscape = fed?.feeds?.find((f) => f.feed === 'landscape');
  return { autoGoLive: fed?.autoGoLive ?? null, landscapeFps: landscape?.online ? (landscape.video?.fps ?? null) : null };
}

/** Auto go-live of the profile CTD OBS feeds (null while unknown). */
export function useAutoGoLive(targetProfileId: string | null, enabled: boolean): boolean | null {
  return useFedSession(targetProfileId, enabled).autoGoLive;
}

export function ServerObsCard() {
  const on = useServerObsOn();
  const snap = useServerObs(on);
  const { isAdmin } = useAuth();
  const profileName = useProfileName();
  const enabled = on && snap.data?.enabled === true;
  const fedId = enabled ? (snap.data?.profileId ?? null) : null;
  const fed = useFedSession(fedId, enabled);
  const fedStatus = useFedStatus(fedId);
  const { profiles } = useProfileContext();
  const profileMissing = fedId !== null && !!profiles && !profiles.some((p) => p.id === fedId);
  return (
    <ServerObsCardView on={on} snap={snap} isAdmin={isAdmin} profileName={profileName} autoGoLive={fed.autoGoLive} landscapeFps={fed.landscapeFps} fedStatus={fedStatus} profileMissing={profileMissing} onRestart={restartServerObs} />
  );
}

export interface ServerObsCardViewProps {
  /** The shell says CTD OBS on this server is on: the card has its place on the page before its status is read. */
  on: boolean;
  snap: ServerObsSnapshot;
  isAdmin: boolean;
  profileName: (id: string) => string | null;
  /** Auto go-live of the profile CTD OBS feeds (null: unknown). */
  autoGoLive: boolean | null;
  /** Frames a second Relay measures on that profile's landscape input (null: unknown or offline). */
  landscapeFps?: number | null;
  /** Whether that profile is live now (null: unknown). */
  fedStatus?: SessionStatus | null;
  /** The profile CTD OBS is told to run is not one of this server's (a wrong CTD_OBS_RELAY_PROFILE). */
  profileMissing?: boolean;
  onRestart: () => void | Promise<unknown>;
  /** Tests: the time "now" (how long a running CTD OBS has gone without a health report). */
  now?: number;
}

/**
 * The room the auto go-live line takes, before it is known (the status, or that profile's session,
 * is still on its way): the card has its height from its first paint, so nothing under it moves
 * when the line arrives. Not shown and not read out.
 */
function AutoNoteSpace({ name }: { name: string }) {
  return (
    <p className="small muted server-obs-auto server-obs-reserve" aria-hidden="true">
      {autoGoLiveNote(false, name, () => name)?.text}
    </p>
  );
}

const FEEDS = ['landscape', 'vertical'] as const;
const OUTPUT_LABEL = { landscape: 'Landscape output', vertical: 'Vertical output' } as const;

export function ServerObsCardView({ on, snap, isAdmin, profileName, autoGoLive, landscapeFps = null, fedStatus = null, profileMissing = false, onRestart, now = Date.now() }: ServerObsCardViewProps) {
  const status = snap.data;
  // Off (as the shell says, or as the status says), or no CTD OBS on this server: nothing on the dashboard.
  if (!on || !snap.available || (status && !serverObsOn(status))) return null;

  const title = <span id="server-obs-card-title">{VIDEO_CAP}</span>;

  // On, its status not read yet (a page load, or back on this page after a while): the card is
  // there at its size, so nothing under it moves when the status arrives, and it claims nothing.
  if (!status) {
    return (
      <Card
        className="server-obs-card"
        aria-labelledby="server-obs-card-title"
        aria-busy={!snap.error || undefined}
        title={title}
        subtitle={SERVER_OBS_PRODUCT}
        actions={
          <>
            <Badge tone="neutral" dot pulse={!snap.error}>
              {snap.error ? 'Unknown' : 'Checking'}
            </Badge>
          </>
        }
      >
        <p className={snap.error ? 'server-obs-health small text-warn' : 'server-obs-health muted small'} role="status">
          {snap.error ? `Couldn’t read the ${VIDEO} status: ${snap.error}. Trying again.` : `Checking ${VIDEO}…`}
        </p>
        <dl className="kv server-obs-stats">
          <dt>Frame rate</dt>
          <dd>—</dd>
          <dt>CPU</dt>
          <dd>—</dd>
          <dt>Skipped frames</dt>
          <dd>—</dd>
          <dt>Time to draw a frame</dt>
          <dd>—</dd>
          <dt>Frames drawn late</dt>
          <dd>—</dd>
          <dt>Frames encoded late</dt>
          <dd>—</dd>
          <dt>Memory</dt>
          <dd>—</dd>
          <dt>Recording</dt>
          <dd>—</dd>
          <dt>Restarts</dt>
          <dd>—</dd>
        </dl>
        <h3 className="server-obs-subhead">Outputs</h3>
        <ul className="server-obs-outputs">
          {FEEDS.map((feed) => (
            <li key={feed} className="server-obs-output">
              <span className="server-obs-output-label">{OUTPUT_LABEL[feed]}</span>
              <span className="server-obs-output-target truncate">—</span>
              <Badge tone={OUTPUT_UNKNOWN.tone}>{OUTPUT_UNKNOWN.label}</Badge>
            </li>
          ))}
        </ul>
        <AutoNoteSpace name="this profile" />
        {isAdmin && (
          <div className="row server-obs-actions">
            <Button size="sm" disabled>
              Restart {VIDEO}
            </Button>
          </div>
        )}
      </Card>
    );
  }

  const uiState = serverObsUiState(status, now);
  const ui = SERVER_OBS_STATE_UI[uiState];
  const alert = serverObsAlert(status, now);
  const warning = serverObsWarning(status, now);
  // CTD OBS's own numbers: while it runs and reports (a report that says "not OK" is still its numbers).
  const health = uiState === 'running' || uiState === 'problem' ? status.health : null;
  // It runs but there is no report to read its outputs from: unknown, not idle.
  const outputsUnknown = status.state === 'running' && !status.health;
  const auto = autoGoLiveNote(autoGoLive, status.profileId, profileName);
  // Without a graphics card: Relay makes the vertical input (canvas off), or CTD OBS warns (canvas on).
  const made = status.verticalFromLandscape;
  const bothWarning = bothFormatsWarning(health);
  const setupNote = supportedSetupNote(health);
  // CTD OBS draws fewer frames than it sends: said here, because every frame rate Relay measures still reads full.
  // What it sends is the rate it is set to, when it reports that; else the rate Relay measures on the landscape input.
  const repeats = repeatedFrames(health?.fps, health?.fpsTarget ?? landscapeFps);

  return (
    <Card
      className="server-obs-card"
      aria-labelledby="server-obs-card-title"
      title={title}
      subtitle={SERVER_OBS_PRODUCT}
      actions={
        <>
          <Badge tone={ui.tone} dot pulse={ui.pulse}>
            {ui.label}
          </Badge>
        </>
      }
    >
      <p className={cx('server-obs-health', alert ? 'text-danger' : warning ? 'small text-warn' : 'muted small')} role={alert ? 'alert' : 'status'}>
        {serverObsHealth(status, now)}
      </p>
      {snap.error && (
        <p className="small text-warn" role="status">
          Couldn’t refresh: {snap.error}. Showing the last known status.
        </p>
      )}
      <dl className="kv server-obs-stats">
        <dt>Frame rate</dt>
        <dd className={repeats ? 'text-warn' : undefined}>{repeats ? repeatedFramesValue(repeats) : formatFps(health?.fps)}</dd>
        <dt>CPU</dt>
        <dd>{formatCpu(health?.cpu)}</dd>
        <dt>Skipped frames</dt>
        <dd>{formatCount(health?.skippedFrames)}</dd>
        {/* Always there, with a dash until the engine says them: the card keeps its height (nothing under it moves). */}
        <dt>Time to draw a frame</dt>
        <dd>{formatRenderTime(health?.renderTimeMs)}</dd>
        <dt>Frames drawn late</dt>
        <dd className={(health?.renderLagged ?? 0) > 0 ? 'text-warn' : undefined}>{formatCount(health?.renderLagged)}</dd>
        <dt>Frames encoded late</dt>
        <dd className={(health?.encodeLagged ?? 0) > 0 ? 'text-warn' : undefined}>{formatCount(health?.encodeLagged)}</dd>
        <dt>Memory</dt>
        <dd>{formatMemory(health?.memoryMb)}</dd>
        <dt>Recording</dt>
        <dd>{recordingValue(health?.record)}</dd>
        <dt>Restarts</dt>
        <dd>{restartsValue(status)}</dd>
        {health?.renderer === 'software' && (
          <>
            <dt>Rendering</dt>
            <dd className="text-warn" title={softwareRenderingTitle(health.rendererName)}>
              {SOFTWARE_RENDERING_TEXT}
            </dd>
          </>
        )}
      </dl>
      <h3 className="server-obs-subhead">Outputs</h3>
      <ul className="server-obs-outputs">
        {FEEDS.map((feed) => {
          const own = feed === 'vertical' ? verticalOutputBadge(made, health) : null;
          const badge = own ?? (outputsUnknown ? OUTPUT_UNKNOWN : outputBadge(health ? health.outputs[feed] : null));
          return (
            <li key={feed} className="server-obs-output">
              <span className="server-obs-output-label">{OUTPUT_LABEL[feed]}</span>
              <span className="server-obs-output-target truncate">{outputTarget(feed, status.profileId, profileName)}</span>
              <Badge tone={badge.tone} dot={badge.tone === 'live'}>
                {badge.label}
              </Badge>
            </li>
          );
        })}
      </ul>
      {made && (
        <p className={cx('small server-obs-auto server-obs-vertical-made', made.state === 'failed' ? 'text-danger' : 'muted')} role="status">
          {verticalMadeText(made)}
        </p>
      )}
      {bothWarning && (
        <p className="small text-warn server-obs-auto server-obs-both-warning" role="status">
          {bothWarning}
        </p>
      )}
      {setupNote && <p className="small muted server-obs-auto server-obs-setup-note">{setupNote}</p>}
      {repeats && (
        <p className="small text-warn server-obs-auto server-obs-repeats" role="status">
          {repeatedFramesText(repeats)}
        </p>
      )}
      {profileMissing && (
        <p className="small text-warn server-obs-auto" role="status">
          The {SWITCHER} is set to feed the profile “{status.profileId}”, which is not a profile of this server, so its outputs have nowhere to go. Fix the profile named in the container’s settings, then restart {VIDEO}.
        </p>
      )}
      {auto ? (
        <p className={auto.tone === 'warn' ? 'small text-warn server-obs-auto' : 'small muted server-obs-auto'} role={auto.tone === 'warn' ? 'status' : undefined}>
          {auto.text}
        </p>
      ) : (
        !profileMissing && <AutoNoteSpace name={profileWords(status.profileId, profileName)} />
      )}
      {isAdmin && (
        <div className="row server-obs-actions">
          <ConfirmButton size="sm" variant={alert ? 'primary' : 'secondary'} confirmLabel={restartQuestion(status, fedStatus)} onConfirm={onRestart}>
            Restart {VIDEO}
          </ConfirmButton>
        </div>
      )}
    </Card>
  );
}
