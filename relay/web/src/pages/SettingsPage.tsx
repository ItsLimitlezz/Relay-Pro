import { useEffect, type ReactNode } from 'react';
import { api } from '../api';
import { Button, buttonClass } from '../components/Button';
import { Card } from '../components/Card';
import { EmptyState } from '../components/EmptyState';
import { LayersIcon } from '../components/icons';
import { Spinner } from '../components/Spinner';
import { tabId, TabPanel, Tabs } from '../components/Tabs';
import { Link, setQuery, useQuery } from '../router';
import { useApi, type ApiResource } from '../state/hooks';
import { useSession } from '../state/live';
import { useProfileContext } from '../state/profile';
import { useStudioState } from '../state/shell';
import type { SettingsResponse } from '@shared/api';
import { AboutTab } from './settings/AboutTab';
import { AdvancedTab } from './settings/AdvancedTab';
import { ApiTab } from './settings/ApiTab';
import { AuditTab } from './settings/AuditTab';
import { DeveloperAppsTab } from './settings/DeveloperAppsTab';
import { GeneralTab } from './settings/GeneralTab';
import { HttpsTab } from './settings/HttpsTab';
import { ObsTab } from './settings/ObsTab';
import { HealthTab } from './settings/HealthTab';
import { VideoTab } from './settings/VideoTab';
import { IS_MAX } from '../edition';
import { RemoteAccessTab } from './settings/RemoteAccessTab'; // Relay Pro §5
import { OverlayTab } from './settings/OverlayTab';
import { settingsDocumentTitle, settingsTab, settingsTabs, type SettingsTabId } from './settings/settings-helpers';
import { SpotifyTab } from './settings/SpotifyTab';
import { StudioSettingsSection } from './settings/StudioSection'; // Relay Pro §9
import { TranscodingTab } from './settings/TranscodingTab';
import { UsersTab } from './settings/UsersTab';
import './settings/admin.css';

const ID_PREFIX = 'settings';

/** The line under the title. Relay Max has no OBS to set up: its video is the server's own. */
export const SETTINGS_INTRO = {
  pro: 'Server, security, OBS and API configuration. OBS setup, the chat overlay and Spotify are per profile; the rest is shared.',
  max: 'Server, security, video and API configuration. The chat overlay and Spotify are per profile; the rest is shared.',
} as const;

export default function SettingsPage() {
  const query = useQuery();
  const tab = settingsTab(query.get('tab'));
  // General, HTTPS and About share one request.
  const settings = useApi(() => api.settings(), []);
  const studio = useStudioState();

  // The tab in the browser's title ("Settings · Users · Relay Pro"), as the Studio has it. The
  // app sets every page's title from the page's name alone (App.tsx: DocumentTitle), and its effect
  // runs before this one, which has the same inputs: so this one always has the last word here.
  const live = useSession()?.status === 'live';
  const { profiles, current } = useProfileContext();
  const profileName = current && profiles && profiles.length > 1 ? current.name : null;
  useEffect(() => {
    document.title = settingsDocumentTitle(tab, live, profileName);
  }, [tab, live, profileName]);

  // On narrow screens the tab bar scrolls sideways: keep the selected tab visible (e.g. ?tab=apps links).
  useEffect(() => {
    document.getElementById(tabId(ID_PREFIX, tab))?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [tab, studio.known]);

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Settings</h1>
          <p>{SETTINGS_INTRO[IS_MAX ? 'max' : 'pro']}</p>
        </div>
        <Link to="/profiles" className={buttonClass('secondary', 'sm')}>
          <LayersIcon width={16} height={16} /> Streaming profiles
        </Link>
      </div>
      {!studio.known ? (
        // A first visit: whether "Overlays and shows" belongs above the tabs isn't known for a
        // moment (state/shell.ts). The page waits for it, so nothing moves down afterwards.
        <div className="row muted" role="status">
          <Spinner size="sm" /> Loading settings…
        </div>
      ) : (
        <>
          {studio.enabled && <StudioSettingsSection />}
          <Tabs
            tabs={settingsTabs()}
            value={tab}
            onChange={(id) => setQuery({ tab: id })}
            idPrefix={ID_PREFIX}
            aria-label="Settings sections"
          />
          <TabPanel idPrefix={ID_PREFIX} id={tab} className="settings-panel">
            <TabContent tab={tab} settings={settings} />
          </TabPanel>
        </>
      )}
    </div>
  );
}

function TabContent({ tab, settings }: { tab: SettingsTabId; settings: ApiResource<SettingsResponse> }) {
  switch (tab) {
    case 'general':
      return withSettings(settings, (data) => <GeneralTab data={data} onSaved={(res) => settings.setData(res)} />);
    case 'remote':
      return <RemoteAccessTab />;
    case 'https':
      return withSettings(settings, (data) => <HttpsTab tls={data.tls} onRefresh={settings.reload} refreshing={settings.loading} />);
    case 'obs':
      return <ObsTab />;
    case 'video':
      return <VideoTab />; // Relay Max only
    case 'health':
      return <HealthTab />; // Relay Max only
    case 'apps':
      return <DeveloperAppsTab />;
    case 'users':
      return <UsersTab />;
    case 'overlay':
      return <OverlayTab />;
    case 'spotify':
      return <SpotifyTab />;
    case 'transcoding':
      return <TranscodingTab />;
    case 'api':
      return <ApiTab />;
    case 'audit':
      return <AuditTab />;
    case 'advanced':
      return <AdvancedTab />;
    case 'about':
      return <AboutTab version={settings.data?.version ?? null} />;
  }
}

function withSettings(settings: ApiResource<SettingsResponse>, render: (data: SettingsResponse) => ReactNode): ReactNode {
  if (settings.data) return render(settings.data);
  return (
    <Card>
      {settings.error ? (
        <EmptyState
          title="Couldn't load settings"
          description={settings.error}
          action={
            <Button onClick={settings.reload} loading={settings.loading}>
              Try again
            </Button>
          }
        />
      ) : (
        <div className="row muted">
          <Spinner size="sm" /> Loading settings…
        </div>
      )}
    </Card>
  );
}
