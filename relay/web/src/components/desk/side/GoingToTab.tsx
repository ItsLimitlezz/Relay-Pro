// The Studio's Going to tab: where the show goes. Each destination with its state and a switch that
// takes it into the next show or leaves it out, as on the dashboard (the same calls, the same test mode).

import { useMemo, useState } from 'react';
import type { Destination, DestinationState } from '@shared/types';
import { api } from '../../../api';
import { useTestModeInfo } from '../../../pages/DashboardPage';
import { testModePlan, testModeSummary, type TestModeEntry } from '../../../pages/dashboard-helpers';
import { Link } from '../../../router';
import { useAuth } from '../../../state/auth';
import { errorMessage } from '../../../state/errors';
import { useDestinations } from '../../../state/hooks';
import { useSession } from '../../../state/live';
import { useProfileId } from '../../../state/profile';
import { Badge } from '../../Badge';
import { Button, buttonClass } from '../../Button';
import { EmptyState } from '../../EmptyState';
import { PlatformBadge, platformName } from '../../PlatformBadge';
import { toast } from '../../Toast';
import { Toggle } from '../../Toggle';
import { cx, safeHttpUrl } from '../../utils';
import { LoadProblem, Loading } from './parts';
import { goingTo } from './going-to';

export function GoingToTab() {
  const session = useSession();
  const { isAdmin } = useAuth();
  const profileId = useProfileId();
  const dests = useDestinations();
  const testMode = session?.testMode === true;
  const running = session !== null && session.status !== 'offline';
  const info = useTestModeInfo(testMode, isAdmin, profileId);
  const states = session?.destinations;
  const plan = useMemo(
    () => (testMode && dests.data ? testModePlan(dests.data, { platforms: info.platforms, accounts: info.accounts, states, running }) : null),
    [testMode, dests.data, info.platforms, info.accounts, states, running],
  );
  return (
    <GoingToView
      destinations={dests.data}
      error={dests.error}
      onReload={dests.reload}
      states={states ?? []}
      plan={plan}
      running={running}
      isAdmin={isAdmin}
      onUpdated={(d) => dests.setData((list) => list?.map((x) => (x.id === d.id ? d : x)))}
    />
  );
}

export interface GoingToViewProps {
  destinations: readonly Destination[] | undefined;
  error: string | null;
  onReload: () => void;
  states: readonly DestinationState[];
  /** Test mode on: what it does to each enabled destination. */
  plan: readonly TestModeEntry[] | null;
  /** A show is on: a switch takes effect at once. */
  running: boolean;
  isAdmin: boolean;
  onUpdated: (d: Destination) => void;
}

export function GoingToView({ destinations, error, onReload, states, plan, running, isAdmin, onUpdated }: GoingToViewProps) {
  if (!destinations) return error ? <LoadProblem what="the destinations" error={error} onRetry={onReload} /> : <Loading />;
  if (destinations.length === 0) {
    return (
      <EmptyState
        className="desk-side-empty"
        title="No destinations yet"
        description={isAdmin ? 'Add where the show goes: Twitch, YouTube, Kick and more.' : 'Ask an admin to add where the show goes.'}
        action={
          isAdmin ? (
            <Link to="/destinations" className={buttonClass('primary', 'sm')}>
              Add a destination
            </Link>
          ) : undefined
        }
      />
    );
  }
  return (
    <>
      {plan && (
        <p className="desk-side-pad small">
          <strong>Test mode: nothing goes out publicly.</strong> {testModeSummary(plan)}
        </p>
      )}
      <ul className="desk-side-list" aria-label="Destinations">
        {destinations.map((d) => (
          <GoingToRow key={d.id} dest={d} state={states.find((s) => s.destinationId === d.id) ?? null} testMode={plan?.find((e) => e.destinationId === d.id) ?? null} onUpdated={onUpdated} />
        ))}
      </ul>
      <div className="desk-side-foot">
        <span className="small muted">{running ? 'The show is on: a switch starts or stops it there at once.' : 'A switch that is off leaves it out of the next show.'}</span>
        {isAdmin && (
          <Link to="/destinations" className={buttonClass('ghost', 'sm')} aria-label="Manage destinations">
            Manage
          </Link>
        )}
      </div>
    </>
  );
}

function GoingToRow({ dest, state, testMode, onUpdated }: { dest: Destination; state: DestinationState | null; testMode: TestModeEntry | null; onUpdated: (d: Destination) => void }) {
  const [busy, setBusy] = useState<'toggle' | 'retry' | null>(null);
  const is = goingTo(dest, state, testMode);
  const watchUrl = safeHttpUrl(state?.watchUrl);
  const run = async (what: 'toggle' | 'retry', fn: () => Promise<void>) => {
    setBusy(what);
    try {
      await fn();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };
  return (
    <li className={cx('desk-side-row', !dest.enabled && 'is-off')}>
      <div className="desk-side-row-head">
        <PlatformBadge platform={dest.platform} size="sm" />
        <span className="desk-side-name truncate" title={`${dest.name} (${platformName(dest.platform)})`}>
          {dest.name}
        </span>
        <Toggle
          size="sm"
          checked={dest.enabled}
          busy={busy === 'toggle'}
          aria-label={`Send the show to ${dest.name}`}
          onChange={(on) => void run('toggle', async () => onUpdated(await api.setDestinationEnabled(dest.id, on)))}
        />
      </div>
      <div className="desk-side-row-state">
        <Badge tone={is.tone} dot pulse={is.pulse}>
          {is.label}
        </Badge>
        {is.extra && (
          <Badge tone={is.extra.tone} title={is.extra.title}>
            {is.extra.label}
          </Badge>
        )}
        <span className="spacer" />
        {is.canRetry && (
          <Button
            size="sm"
            loading={busy === 'retry'}
            aria-label={`Retry ${dest.name}`}
            onClick={() =>
              void run('retry', async () => {
                await api.retryDestination(dest.id);
                toast.info(`Retrying ${dest.name}…`);
              })
            }
          >
            Retry
          </Button>
        )}
        {watchUrl && (
          <a href={watchUrl} target="_blank" rel="noopener noreferrer" className={buttonClass('ghost', 'sm')} aria-label={`Watch ${dest.name}`}>
            Watch
          </a>
        )}
      </div>
      {is.text && <p className={cx('desk-side-note', is.problem && 'is-problem')}>{is.text}</p>}
    </li>
  );
}
