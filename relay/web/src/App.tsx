import { lazy, Suspense, useEffect, useState, type ComponentType, type ReactNode } from 'react';
import { SHELL_NAV_MAX, shellCurrent } from '@shared/shell';
import type { Role } from '@shared/types';
import { IS_MAX, PRODUCT_NAME } from './edition';
import { AppShell } from './components/AppShell';
import { Button } from './components/Button';
import { ErrorBoundary } from './components/ErrorBoundary';
import { sectionAddress, SectionFrame, useSections } from './components/SectionFrame';
import { Spinner } from './components/Spinner';
import { ToastProvider } from './components/Toast';
import ChatPage from './pages/ChatPage';
import DashboardPage from './pages/DashboardPage';
import { AdminsOnly } from './pages/AdminsOnly';
import LoginPage from './pages/LoginPage';
import { NotFoundPage } from './pages/NotFoundPage'; // Relay Max
import ProfilePage from './pages/ProfilePage';
import { SwitcherPage } from './pages/SwitcherPage';
import SetupPage from './pages/SetupPage';
import { navigate, nextFromQuery, useRoute, type RouteName } from './router';
import { AuthProvider, rememberReturnTo, takeReturnTo, useAuth } from './state/auth';
import { reloadingImport } from './state/chunk-reload';
import { forgetPerson, readPerson, storePerson } from './state/frame';
import { LiveProvider, useSession } from './state/live';
import { useStudioEnabled } from './state/shell';
import { ProfileProvider, useProfileContext } from './state/profile';

// Admin pages are loaded on demand (they're built by another module and may grow large).
// After a container update the old chunks are gone: reload once to get the new build.
const DestinationsPage = lazy(reloadingImport(() => import('./pages/DestinationsPage')));
const AccountsPage = lazy(reloadingImport(() => import('./pages/AccountsPage')));
const AssetsPage = lazy(reloadingImport(() => import('./pages/AssetsPage')));
const SettingsPage = lazy(reloadingImport(() => import('./pages/SettingsPage')));
const ProfilesPage = lazy(reloadingImport(() => import('./pages/ProfilesPage')));
const ReportsPage = lazy(reloadingImport(() => import('./pages/ReportsPage')));
const StudioDeskPage = lazy(reloadingImport(() => import('./pages/StudioDeskPage'))); // Relay Max
const FirstStartPage = lazy(reloadingImport(() => import('./pages/FirstStartPage'))); // Relay Max
const LibraryPage = lazy(reloadingImport(() => import('./pages/LibraryPage'))); // Relay Max
const RecordingsPage = lazy(reloadingImport(() => import('./pages/RecordingsPage'))); // Relay Max

const PAGES: Record<Exclude<RouteName, 'login' | 'setup'>, ComponentType> = {
  dashboard: DashboardPage,
  chat: ChatPage,
  reports: ReportsPage,
  destinations: DestinationsPage,
  accounts: AccountsPage,
  assets: AssetsPage,
  settings: SettingsPage,
  profiles: ProfilesPage,
  profile: ProfilePage,
  switcher: SwitcherPage, // Relay Max: at /obs/ while the Switcher can't be shown
  recordings: RecordingsPage, // Relay Max: what Record has recorded
  studio: StudioDeskPage, // Relay Max: the one screen that runs a show, at `/`
  library: LibraryPage, // Relay Max
  notfound: NotFoundPage, // Relay Max: an address with no page
};

/**
 * FIRST START (Relay Max): whether the first-start guide (pages/FirstStartPage.tsx) takes the
 * Studio's place. This is the one place that decides it, and it says no until the guide is built.
 * The rest of the app stays reachable meanwhile: the guide is shown at `/` only, inside the header.
 */
function firstStartDue(): boolean {
  return false;
}

export default function App() {
  return (
    <ToastProvider>
      <AuthProvider>
        <ProfileProvider>
          <LiveProvider>
            <Root />
          </LiveProvider>
        </ProfileProvider>
      </AuthProvider>
    </ToastProvider>
  );
}

function FullPageSpinner({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="full-center">
      <Spinner size="lg" label={label} />
    </div>
  );
}

function Root() {
  const auth = useAuth();
  const route = useRoute();
  const profile = useProfileContext();
  const { status, user } = auth;
  const studioOn = useStudioEnabled();
  // Who the frame was last drawn for in this browser (state/frame.ts), as the page loaded.
  const [remembered] = useState(() => readPerson());
  const [firstStartDone, setFirstStartDone] = useState(false);

  // Keep the URL in line with the auth state.
  useEffect(() => {
    if (status === 'setup' && route.name !== 'setup') {
      navigate('/setup', { replace: true });
    } else if (status === 'anonymous' && route.name === 'login') {
      // Relay Pro's Studio (/studio/) sends people here to sign in: back there afterwards.
      const next = nextFromQuery(route.search, location.hash);
      if (next) rememberReturnTo(next);
    } else if (status === 'anonymous' && route.name !== 'login') {
      if (route.name !== 'setup') rememberReturnTo(route.pathname + route.search);
      navigate('/login', { replace: true });
    } else if (status === 'authenticated' && (route.name === 'login' || route.name === 'setup')) {
      navigate((route.name === 'login' ? nextFromQuery(route.search, location.hash) : null) ?? takeReturnTo(), { replace: true });
    } else if (status === 'authenticated' && route.name !== 'switcher' && route.name !== 'notfound' && route.pathname !== route.path) {
      // Unknown or non-canonical path (e.g. "/Chat/"): show the canonical URL.
      navigate(route.path + route.search, { replace: true });
    }
  }, [status, route.name, route.path, route.pathname, route.search]);

  // Remembered for the next page load while someone is signed in; not once they are signed out
  // (here, or the session found over). A server that can't be reached changes nothing.
  useEffect(() => {
    if (status === 'authenticated' && user) storePerson(user, PRODUCT_NAME);
    else if (status === 'anonymous' || status === 'setup') forgetPerson();
  }, [status, user]);

  const inApp = route.name !== 'login' && route.name !== 'setup';
  // The session is being read. A page load with someone remembered (coming back from the Studio is
  // one) draws the frame for them at once, the page loading inside it, and the session's answer
  // takes its place below: the same <AppShell>, so nothing is drawn twice. With nobody remembered
  // the person is most likely signed out, and the sign-in page has no frame: the spinner alone.
  const early = status === 'loading' && inApp ? remembered : null;
  if (status === 'loading' && !early) return <FullPageSpinner />;
  if (status === 'error') {
    return (
      <div className="full-center">
        <h1>Can't reach {PRODUCT_NAME}</h1>
        <p>{auth.error}</p>
        <Button variant="primary" onClick={auth.retry}>
          Try again
        </Button>
      </div>
    );
  }
  if (status === 'setup') {
    return route.name === 'setup' ? (
      <>
        <DocumentTitle label="Setup" />
        <SetupPage />
      </>
    ) : (
      <FullPageSpinner />
    );
  }
  if (status === 'anonymous') {
    return route.name === 'login' ? (
      <>
        <DocumentTitle label="Sign in" />
        <LoginPage />
      </>
    ) : (
      <FullPageSpinner />
    );
  }
  if (route.name === 'login' || route.name === 'setup') return <FullPageSpinner />;

  const Page = PAGES[route.name];
  const firstStart = IS_MAX && route.name === 'studio' && !firstStartDone && firstStartDue();
  // Keyed by profile too: switching profile starts the page fresh (no data from the other one).
  const page = (
    <ErrorBoundary key={`${route.name}:${profile.profileId}`}>
      {early ? (
        <FullPageSpinner />
      ) : !profile.ready ? (
        <FullPageSpinner label="Loading profiles…" />
      ) : route.adminOnly && !auth.isAdmin ? (
        <AdminsOnly />
      ) : (
        <Suspense fallback={<FullPageSpinner />}>
          {firstStart ? <FirstStartPage onDone={() => setFirstStartDone(true)} /> : <Page />}
        </Suspense>
      )}
    </ErrorBoundary>
  );
  return (
    <AppShell pending={early}>
      {/* Relay Pro: with the Studio on, Assets is a tab of Media. */}
      <DocumentTitle label={route.name === 'assets' && studioOn && !IS_MAX ? 'Media' : route.label} />
      {IS_MAX ? <InSections role={user?.role ?? early?.role ?? null}>{page}</InSections> : page}
    </AppShell>
  );
}

/**
 * Relay Max: a page of the Library or of Settings has their tabs or sections beside it
 * (components/SectionFrame.tsx), which stay where they are from one to the next.
 */
function InSections({ role, children }: { role: Role | null; children: ReactNode }) {
  const route = useRoute();
  const sections = useSections(role);
  const item = shellCurrent(SHELL_NAV_MAX, route.path)?.id;
  const kind = item === 'library' || item === 'settings' ? item : null;
  return (
    <SectionFrame kind={kind} items={kind ? sections[kind] : []} address={sectionAddress(route.path, route.search)}>
      {children}
    </SectionFrame>
  );
}

/**
 * "Chat · Relay Pro", prefixed with "LIVE" while streaming; with several profiles, the
 * profile's name follows the page ("LIVE · Dashboard · DPRTMNT · Relay Pro").
 */
function DocumentTitle({ label }: { label: string }) {
  const live = useSession()?.status === 'live';
  const { profiles, current } = useProfileContext();
  const profileName = current && profiles && profiles.length > 1 ? current.name : null;
  useEffect(() => {
    document.title = `${live ? 'LIVE · ' : ''}${label}${profileName ? ` · ${profileName}` : ''} · ${PRODUCT_NAME}`;
  }, [label, live, profileName]);
  return null;
}
