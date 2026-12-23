import { useState } from 'react';
import type { PlatformInfo } from '@shared/types';
import { api } from '../../api';
import { DestinationForm } from '../../pages/destinations/DestinationForm';
import { PlatformPicker } from '../../pages/destinations/PlatformPicker';
import { useApi, useDestinations } from '../../state/hooks';
import { useAccountsVersion, useSession } from '../../state/live';
import { Button } from '../Button';
import { PlatformBadge } from '../PlatformBadge';
import { Spinner } from '../Spinner';

/** Step 3: where the show goes, with the form of the Destinations page. */
export function DestinationStep({ profileId, onAdded }: { profileId: string; onAdded: (name: string) => void }) {
  const dests = useDestinations();
  const platforms = useApi(() => api.platforms(), []);
  const accountsVersion = useAccountsVersion();
  const accounts = useApi(() => api.accounts(profileId), [accountsVersion, profileId]);
  const liveFeeds = useSession()?.feeds;
  const [info, setInfo] = useState<PlatformInfo | null>(null);

  if (info) {
    return (
      <div className="stack">
        <h3 className="start-subtitle">Add {info.name}</h3>
        <DestinationForm
          key={info.id}
          info={info}
          accounts={accounts.data}
          existing={null}
          liveFeeds={liveFeeds}
          onSaved={(d) => {
            dests.setData((l) => [...(l ?? []).filter((x) => x.id !== d.id), d]);
            setInfo(null);
            onAdded(d.name);
          }}
          onCancel={() => setInfo(null)}
          onBack={() => setInfo(null)}
        />
      </div>
    );
  }
  return (
    <div className="stack-lg">
      {dests.data && dests.data.length > 0 && (
        <div className="stack-sm" role="status">
          <h3 className="start-subtitle">Your show goes to</h3>
          <ul className="start-cameras">
            {dests.data.map((d) => (
              <li key={d.id} className="row">
                <PlatformBadge platform={d.platform} />
                <strong>{d.name}</strong>
                {!d.enabled && <span className="small muted">Off</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="stack-sm">
        <h3 className="start-subtitle">{dests.data?.length ? 'Add another' : 'Add a destination'}</h3>
        {platforms.data ? (
          <PlatformPicker platforms={platforms.data} onPick={setInfo} />
        ) : platforms.error ? (
          <div className="alert alert-warn row-between" role="alert">
            <span>Couldn't load the platform list: {platforms.error}</span>
            <Button size="sm" onClick={platforms.reload} loading={platforms.loading}>
              Try again
            </Button>
          </div>
        ) : (
          <div className="row muted">
            <Spinner size="sm" /> Loading…
          </div>
        )}
      </div>
    </div>
  );
}
