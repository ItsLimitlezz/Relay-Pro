import { useEffect, type ReactNode } from 'react';
import { api } from '../api';
import { Button, buttonClass } from '../components/Button';
import { Card } from '../components/Card';
import { EmptyState } from '../components/EmptyState';
import { LayersIcon } from '../components/icons';
import { GoTo, useSections } from '../components/SectionFrame';
import { Spinner } from '../components/Spinner';
import { FirstStartLink } from '../components/start/FirstStartLink';
import { tabId, TabPanel, Tabs } from '../components/Tabs';
import { isServerPage, Link, setQuery, useQuery } from '../router';
import { useAuth } from '../state/auth';
import { useApi, type ApiResource } from '../state/hooks';
import { useSession } from '../state/live';
import { useProfileContext } from '../state/profile';
import { useStudioState } from '../state/shell';
import type { SettingsResponse } from '@shared/api';
import { shellSettings } from '@shared/shell';
import { AdminsOnly } from './AdminsOnly';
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
import { TranscodingTab } from './settings/TranscodingTab';
import { UsersTab } from './settings/UsersTab';
import './settings/admin.css';

const ID_PREFIX = 'settings';

/** The line under the title. Relay Max has none: its Settings are sections, each with its own title. */
export const SETTINGS_INTRO = 'What is set once: the server, OBS, overlays, people and the API.';

export default function SettingsPage() {
  return IS_MAX ? <SettingsSection /> : <SettingsTabsPage />;
}

/**
 * Relay Max: one section of the one Settings (docs/relay-pro/ONE-SCREEN.md). The list of sections
 * beside it is the frame's (components/SectionFrame.tsx), and so is every section that is a page of
 * its own (Destinations, an overlay setting, My account): `?tab=` with such a section's id opens it.
 * Every tab here is for admins; someone else's Settings start at the first section they have.
 */
function SettingsSection() {
  const { user, isAdmin } = useAuth();
  const { settings: sections } = useSections(user?.role ?? null);
  const asked = useQuery().get('tab');
  const page = (asked || !isAdmin) && sections.find((s) => (asked ? s.id === asked : true));
  if (page && !page.href.startsWith('/settings?')) return <GoTo href={page.href} />;
  if (isAdmin) return <SettingsTabPage tab={settingsTab(asked)} />;
  return asked && sections.length > 0 ? <AdminsOnly /> : <SettingsLoading />;
}

function SettingsTabPage({ tab }: { tab: SettingsTabId }) {
  const settings = useApi(() => api.settings(), []);
  useSettingsTitle(tab);
  return (
    <div className="page">
      <div className="page-header">
        <h1>{settingsTabs().find((t) => t.id === tab)?.label}</h1>
      </div>
      <div className="settings-panel">
        <TabContent tab={tab} settings={settings} />
      </div>
    </div>
  );
}

/**
 * The tab in the browser's title ("Settings · Users · Relay Pro"), as the Studio has it. The
 * app sets every page's title from the page's name alone (App.tsx: DocumentTitle), and its effect
 * runs before this one, which has the same inputs: so this one always has the last word here.
 */
function useSettingsTitle(tab: SettingsTabId): void {
  const live = useSession()?.status === 'live';
  const { profiles, current } = useProfileContext();
  const profileName = current && profiles && profiles.length > 1 ? current.name : null;
  useEffect(() => {
    document.title = settingsDocumentTitle(tab, live, profileName);
  }, [tab, live, profileName]);
}

function SettingsLoading() {
  return (
    <div className="row muted" role="status">
      <Spinner size="sm" /> Loading settings…
    </div>
  );
}

function SettingsTabsPage() {
  const query = useQuery();
  const tab = settingsTab(query.get('tab'));
  // General, HTTPS and About share one request.
  const settings = useApi(() => api.settings(), []);
  const studio = useStudioState();
  // One row of tabs for the whole product: the Studio's settings are among them, and open on its
  // pages, which show this same row (shared/shell.ts).
  const tabs = shellSettings('admin', studio.enabled).map((t) => ({ ...t, page: isServerPage(t.href) }));
  const open = (id: string) => {
    const page = tabs.find((t) => t.id === id && t.page);
    if (page) window.location.assign(page.href);
    else setQuery({ tab: id });
  };

  useSettingsTitle(tab);

  // On narrow screens the tab bar scrolls sideways: keep the selected tab visible (e.g. ?tab=apps links).
  useEffect(() => {
    document.getElementById(tabId(ID_PREFIX, tab))?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [tab, studio.known]);

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Settings</h1>
          <p>{SETTINGS_INTRO}</p>
        </div>
        <Link to="/profiles" className={buttonClass('secondary', 'sm')}>
          <LayersIcon width={16} height={16} /> Streaming profiles
        </Link>
      </div>
      {!studio.known ? (
        // A first visit: whether the Studio's tabs belong in the row isn't known for a moment
        // (state/shell.ts). The page waits for it, so nothing moves afterwards.
        <SettingsLoading />
      ) : (
        <>
          <Tabs
            tabs={tabs}
            value={tab}
            onChange={open}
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
      return (
        <>
          {withSettings(settings, (data) => <GeneralTab data={data} onSaved={(res) => settings.setData(res)} />)}
          {IS_MAX && (
            <Card title="Set-up guide" subtitle="The first steps once more: a look, a camera, where the show goes.">
              <FirstStartLink />
            </Card>
          )}
        </>
      );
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
