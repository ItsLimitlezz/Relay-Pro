import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { VersionResponse } from '@shared/api';
import { REPO_URL, SHELL_ASSETS_ID, SHELL_MEDIA_ID, SHELL_NAV, shellAccountLinks, shellCurrent, shellNav, STATUS_PAGE_PATH, type ShellNavItem } from '@shared/shell';
import { EDITION, IS_MAX, PRODUCT_NAME } from '../edition';
import type { Role, SessionStatus } from '@shared/types';
import { VIDEO } from '@shared/words';
import { api } from '../api';
import { isServerPage, Link, useRoute } from '../router';
import { useAuth } from '../state/auth';
import { readBuild, storeBuild } from '../state/frame';
import { useNow } from '../state/hooks';
import { useLiveConnections, useLiveStatus, useSession } from '../state/live';
import { useProfileContext } from '../state/profile';
import { profileColor } from '../state/profiles';
import { useStudioState } from '../state/shell';
import { Button } from './Button';
import { focusIsLost } from './focus';
import { elapsedSeconds, formatDuration } from './format';
import { CloseIcon, FlaskIcon, MenuIcon } from './icons';
import { PairingBanner } from './PairingBanner';
import { ScopeUpgradeBanner } from './ScopeUpgradeBanner';
import { LiveProfilesIndicator, ProfileSwitcher } from './ProfileSwitcher';
import { StatusDot } from './StatusDot';
import { cx, type Tone } from './utils';
import { VideoChip } from './VideoChip';

/**
 * Relay Pro's header and page frame. The header is two rows: the top bar (menu button on small
 * screens, brand, profile switcher, live indicators, user menu) and under it the menu
 * (shared/shell.ts), full width. Relay Max's menu is short enough for the top bar, so there it
 * stands in it, after the brand: one row, and the page has the other one's height.
 *
 * The Studio (CTD Overlay's admin UI under /studio/) draws the same frame (this header, the pairing
 * banner, the footer) from GET /api/pro/shell and /api/pro/status: the same structure, each class
 * with "pro-" before it (.pro-topbar, .pro-nav-link) and each token with "--pro-", in
 * overlay/src/ui/pro-shell.js and the block "RELAY PRO HEADER" of
 * overlay/src/ui/styles.css. Keep them in step (docs/relay-pro/STUDIO.md → One interface);
 * overlay/test/ui-pro-shell.test.js compares the two part by part.
 *
 * `pending`: while the session is being read on a page load (App.tsx), the frame is drawn for the
 * person this browser remembers (state/frame.ts), so the header is there from the first paint and
 * nothing moves when the session answers; the signed-in person takes their place then.
 */
export function AppShell({ children, pending = null }: { children: ReactNode; pending?: { username: string; role: Role } | null }) {
  const { user, logout } = useAuth();
  const who = user ?? pending;
  const { current } = useProfileContext();
  const route = useRoute();
  const studio = useStudioState();
  const [navOpen, setNavOpen] = useState(false);
  // The current profile's colour underlines the header, so it's clear which set-up is on screen.
  const accent = profileColor(current);
  const appStyle = accent ? ({ '--profile-color': accent } as CSSProperties) : undefined;

  const header = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const main = useRef<HTMLElement>(null);

  // Another page: the small-screen menu closes, and the focus goes to the page (as the Studio's
  // pages do), unless the page took it for a field of its own. The first page keeps the browser's.
  const shown = useRef(route.pathname);
  useEffect(() => {
    setNavOpen(false);
    if (shown.current === route.pathname) return;
    shown.current = route.pathname;
    if (focusIsLost() || header.current?.contains(document.activeElement)) main.current?.focus({ preventScroll: true });
  }, [route.pathname]);
  // The small-screen menu lies over the page: Escape closes it with the focus back on its button; a
  // press outside it, or the focus leaving the header, closes it too, so nothing behind it has the
  // focus unseen.
  useEffect(() => {
    if (!navOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setNavOpen(false);
      toggle.current?.focus();
    };
    const onDown = (e: PointerEvent) => {
      const at = e.target as Element;
      if (!at.closest('#main-nav') && !toggle.current?.contains(at)) setNavOpen(false);
    };
    const onFocus = (e: FocusEvent) => {
      if (!header.current?.contains(e.target as Node)) setNavOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('focusin', onFocus);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('focusin', onFocus);
    };
  }, [navOpen]);

  // Until it is known whether the Studio is on (a first visit: state/shell.ts), the menu row is
  // there with nothing in it, so the menu is drawn once, complete.
  // Nor before it is known who for: an admin's menu has items an operator's has not.
  const known = studio.known && who !== null;
  const items = known ? shellNav(who.role, studio.enabled, EDITION) : [];
  const menu = (
    <MainNav items={items} currentPath={route.path} open={navOpen} busy={!known}>
      {who && (
        <div className="nav-mobile-footer">
          <span className="muted small truncate">
            Signed in as <strong>{who.username}</strong> ({who.role})
          </span>
          <Button size="sm" onClick={() => void logout()}>
            Log out
          </Button>
        </div>
      )}
    </MainNav>
  );

  return (
    <div className={cx('app', accent && 'has-profile-color')} style={appStyle}>
      <a
        className="skip-link"
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          main.current?.focus();
        }}
      >
        Skip to content
      </a>
      <header className="topbar" ref={header}>
        <div className="topbar-inner">
          <button
            ref={toggle}
            type="button"
            className="icon-btn nav-toggle"
            aria-label={navOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={navOpen}
            aria-controls="main-nav"
            onClick={() => setNavOpen((o) => !o)}
          >
            {navOpen ? <CloseIcon /> : <MenuIcon />}
          </button>
          <Link to="/" className="brand" aria-label={`${PRODUCT_NAME} home`}>
            <img src="/favicon.svg" alt="" width={26} height={26} />
            <span className="brand-text">{PRODUCT_NAME}</span>
          </Link>
          {IS_MAX && menu}
          <ProfileSwitcher />
          <div className="spacer" />
          <LiveProfilesIndicator />
          <TestModeIndicator />
          {IS_MAX && <VideoChip />}
          <LiveIndicator />
          {who && <UserMenu username={who.username} role={who.role} links={shellAccountLinks(who.role, studio.enabled, EDITION)} onLogout={() => void logout()} />}
        </div>
        {!IS_MAX && menu}
      </header>
      <main className="main" id="main" tabIndex={-1} ref={main}>
        <PairingBanner />
        <ScopeUpgradeBanner />
        {children}
      </main>
      <AppFooter />
    </div>
  );
}

/**
 * The menu: one row under the top bar (in Relay Max a part of the bar), a drop-down behind the menu
 * button on small screens.
 * Relay's own pages are in-app links; Studio pages (/studio/#/…) are full page loads.
 * `children` come after the items (the small-screen footer: who is signed in, Log out).
 */
export function MainNav({ items, currentPath, open, busy = false, children }: { items: readonly ShellNavItem[]; currentPath: string; open: boolean; busy?: boolean; children?: ReactNode }) {
  // The page's own item, or in Relay Max the one it lives in (Chat is the Studio's). In Relay Pro
  // Media has a tab that is Relay's own page (Assets).
  const current = (shellCurrent(items, currentPath) ?? (currentPath === ASSETS_PATH ? items.find((item) => item.id === SHELL_MEDIA_ID) : undefined))?.id;
  return (
    <nav id="main-nav" className={cx('nav', open && 'is-open')} aria-label="Main" aria-busy={busy || undefined}>
      <div className="nav-inner">
        {items.map((item) =>
          isServerPage(item.href) ? (
            <a key={item.id} href={item.href} className="nav-link" aria-current={item.id === current ? 'page' : undefined}>
              {item.label}
            </a>
          ) : (
            <Link key={item.id} to={item.href} className="nav-link" aria-current={item.id === current ? 'page' : undefined}>
              {item.label}
            </Link>
          ),
        )}
        {children}
      </div>
    </nav>
  );
}

/** Relay Max: where OBS's licences and source are. */
const SWITCHER_SOURCE_URL = 'https://github.com/ItsLimitlezz/ctd-obs';

const ASSETS_PATH = SHELL_NAV.find((i) => i.id === SHELL_ASSETS_ID)?.href;

/** "v0.1.0 · build d6b0c9e (Oct 17, 01:30)" — which server build is running, so tests name it. */
export function versionLabel(v: VersionResponse): { version: string; build: string } {
  const date = v.buildDate ? new Date(v.buildDate) : null;
  const when = date && Number.isFinite(date.getTime())
    ? date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    : null;
  return {
    version: `v${v.version}`,
    build: v.commit ? `build ${v.commit}${when ? ` (${when})` : ''}` : 'dev build',
  };
}

/**
 * Bottom line of every page: app version, build (commit + date) and API revision. Drawn at once
 * from what this browser last read (state/frame.ts), so the line is there with the header on a
 * page load; the server's answer takes its place.
 */
function AppFooter() {
  const onStudio = useRoute().name === 'studio'; // Relay Max
  const [info, setInfo] = useState<VersionResponse | null>(() => readBuild());
  const connected = useLiveStatus();
  // Re-read after the live connection comes back: that's when an updated server restarted.
  useEffect(() => {
    if (!connected) return;
    let cancelled = false;
    api.version().then(
      (v) => {
        if (cancelled) return;
        setInfo(v);
        storeBuild(v);
      },
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [connected]);
  if (!info) return null;
  const label = versionLabel(info);
  return (
    <footer className="app-footer muted small">
      {PRODUCT_NAME} {label.version} ·{' '}
      {info.commit ? (
        <a href={`${REPO_URL}/commit/${info.commit}`} target="_blank" rel="noreferrer">
          {label.build}
        </a>
      ) : (
        label.build
      )}{' '}
      · API {info.apiRevision}
      {/* The OBS page has this line itself; framed in the Studio it has no footer (the GPL asks for it wherever it is offered). */}
      {IS_MAX && onStudio && (
        <>
          {' '}· The {VIDEO} engine is free software (GNU GPL):{' '}
          <a href={SWITCHER_SOURCE_URL} target="_blank" rel="noopener noreferrer">
            licences and source
          </a>
        </>
      )}
    </footer>
  );
}

const STATUS_UI: Record<SessionStatus, { label: string; tone: Tone; pulse: boolean }> = {
  offline: { label: 'Offline', tone: 'neutral', pulse: false },
  starting: { label: 'Starting', tone: 'warn', pulse: true },
  live: { label: 'LIVE', tone: 'live', pulse: true },
  stopping: { label: 'Stopping', tone: 'warn', pulse: true },
};

export const TEST_MODE_TITLE = 'Test mode is on: streams are private where the platform allows it; platforms without a test mode are skipped.';

/** Where the header's status and test-mode pills go: the dashboard, which is at /status in Relay Max. */
export const STATUS_PILL_TO = IS_MAX ? STATUS_PAGE_PATH : '/';

/** Orange "TEST MODE" pill in the top bar while session test mode is on (links to the dashboard). */
export function TestModeIndicator() {
  const session = useSession();
  if (session?.testMode !== true) return null;
  return (
    <Link to={STATUS_PILL_TO} className="live-pill is-test" title={TEST_MODE_TITLE} aria-label="Test mode is on">
      <FlaskIcon width={14} height={14} />
      <span>
        TEST<span className="test-pill-long"> MODE</span>
      </span>
    </Link>
  );
}

/**
 * The current profile's session status pill (links to the dashboard); shows reconnecting when the
 * socket is down.
 */
export function LiveIndicator() {
  const session = useSession();
  const connected = useLiveStatus();
  const connections = useLiveConnections();
  const { current } = useProfileContext();
  const live = session?.status === 'live';
  const now = useNow(live ? 1000 : null);

  if (!connected) {
    const label = connections === 0 ? 'Connecting…' : 'Reconnecting…';
    return (
      <span className="live-pill is-warn" title="Live updates from the server are unavailable" role="status">
        <StatusDot tone="warn" pulse />
        {label}
      </span>
    );
  }
  const ui = STATUS_UI[session?.status ?? 'offline'];
  const whose = current ? ` (${current.name})` : '';
  return (
    <Link to={STATUS_PILL_TO} className={cx('live-pill', live && 'is-live')} title={`Stream status${whose}`} aria-label={`Stream status${whose}: ${ui.label}`}>
      <StatusDot tone={ui.tone} pulse={ui.pulse} />
      {ui.label}
      {live && <span className="live-elapsed">{formatDuration(elapsedSeconds(session?.startedAt, now))}</span>}
    </Link>
  );
}

/**
 * The account menu under the person's name. `links` come between "Account & security" and Log
 * out (shared/shell.ts shellAccountLinks: in Relay Pro the Studio's own Settings and Connections
 * pages for someone who has no Settings page); each is a page load, in-app or the Studio's. `defaultOpen`: static renders, tests.
 */
export function UserMenu({ username, role, links = [], onLogout, defaultOpen = false }: { username: string; role: string; links?: readonly ShellNavItem[]; onLogout: () => void; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const ref = useRef<HTMLDivElement>(null);
  const route = useRoute();

  useEffect(() => setOpen(false), [route.pathname]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      ref.current?.querySelector<HTMLButtonElement>('.user-button')?.focus();
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="user-menu" ref={ref}>
      <button
        type="button"
        className="user-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Account menu for ${username}`}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="avatar" aria-hidden="true">
          {username.charAt(0)}
        </span>
        <span className="user-name truncate">{username}</span>
      </button>
      {open && (
        <div className="menu" role="menu">
          <div className="menu-header">
            <div className="truncate">
              <strong>{username}</strong>
            </div>
            <div className="muted small">{role === 'admin' ? 'Administrator' : 'Operator'}</div>
          </div>
          {/* In Relay Max it is one of the links, as on every page that draws this menu from the shell's answer. */}
          {!links.some((item) => item.id === 'profile') && (
            <Link to="/profile" className="menu-item" role="menuitem">
              Account &amp; security
            </Link>
          )}
          {links.map((item) =>
            isServerPage(item.href) ? (
              <a key={item.id} href={item.href} className="menu-item" role="menuitem">
                {item.label}
              </a>
            ) : (
              <Link key={item.id} to={item.href} className="menu-item" role="menuitem">
                {item.label}
              </Link>
            ),
          )}
          <button type="button" className="menu-item is-danger" role="menuitem" onClick={onLogout}>
            Log out
          </button>
        </div>
      )}
    </div>
  );
}
