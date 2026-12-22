import { lazy, Suspense, useEffect, useState, type ComponentType } from 'react';
import { PRODUCT_NAME } from './edition';
import { AppShell } from './components/AppShell';
import { Button, buttonClass } from './components/Button';
import { EmptyState } from './components/EmptyState';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ShieldIcon } from './components/icons';
import { Spinner } from './components/Spinner';
import { ToastProvider } from './components/Toast';
import ChatPage from './pages/ChatPage';
import DashboardPage from './pages/DashboardPage';
import LoginPage from './pages/LoginPage';
import ProfilePage from './pages/ProfilePage';
import { SwitcherPage } from './pages/SwitcherPage';
import SetupPage from './pages/SetupPage';
import { Link, navigate, nextFromQuery, useRoute, type RouteName } from './router';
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
};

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
    } else if (status === 'authenticated' && route.name !== 'switcher' && route.pathname !== route.path) {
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
  return (
    <AppShell pending={early}>
      <DocumentTitle label={route.name === 'assets' && studioOn ? 'Media' : route.label} />
      {/* Keyed by profile too: switching profile starts the page fresh (no data from the other one). */}
      <ErrorBoundary key={`${route.name}:${profile.profileId}`}>
        {early ? (
          <FullPageSpinner />
        ) : !profile.ready ? (
          <FullPageSpinner label="Loading profiles…" />
        ) : route.adminOnly && !auth.isAdmin ? (
          <EmptyState
            icon={<ShieldIcon />}
            title="Admins only"
            description="Ask an administrator if you need access to this page."
            action={
              <Link to="/" className={buttonClass('primary')}>
                Back to dashboard
              </Link>
            }
          />
        ) : (
          <Suspense fallback={<FullPageSpinner />}>
            <Page />
          </Suspense>
        )}
      </ErrorBoundary>
    </AppShell>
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
