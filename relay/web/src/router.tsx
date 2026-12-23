// Tiny pushState router (no dependency): navigate(), useRoute(), useQuery(), <Link>.

import { useMemo, useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent } from 'react';
import { SHELL_NAV, SHELL_NAV_MAX, SHELL_RECORDINGS_PATH, STATUS_PAGE_PATH } from '@shared/shell';
import { SWITCHER } from '@shared/words';
import { IS_MAX } from './edition';

export type RouteName =
  | 'dashboard'
  | 'chat'
  | 'reports'
  | 'destinations'
  | 'accounts'
  | 'assets'
  | 'settings'
  | 'profiles'
  | 'profile'
  | 'switcher'
  | 'recordings'
  | 'studio'
  | 'library'
  | 'notfound'
  | 'login'
  | 'setup';

export interface RouteDef {
  name: RouteName;
  path: string;
  label: string;
  adminOnly: boolean;
  /** In the main menu. The menu itself is defined once, in shared/shell.ts (Relay Pro §9). */
  nav: boolean;
}

const IN_MENU = new Set(SHELL_NAV.map((item) => item.href));

const PAGES: readonly Omit<RouteDef, 'nav'>[] = [
  { name: 'dashboard', path: '/', label: 'Dashboard', adminOnly: false },
  { name: 'chat', path: '/chat', label: 'Chat', adminOnly: false },
  { name: 'destinations', path: '/destinations', label: 'Destinations', adminOnly: true },
  { name: 'accounts', path: '/accounts', label: 'Accounts', adminOnly: true },
  { name: 'assets', path: '/assets', label: 'Assets', adminOnly: false },
  { name: 'reports', path: '/reports', label: 'Reports', adminOnly: false },
  { name: 'settings', path: '/settings', label: 'Settings', adminOnly: true },
  // Streaming profiles (reached from the profile switcher and Settings, not the main menu).
  { name: 'profiles', path: '/profiles', label: 'Profiles', adminOnly: true },
  { name: 'profile', path: '/profile', label: 'My account', adminOnly: false },
  { name: 'login', path: '/login', label: 'Sign in', adminOnly: false },
  { name: 'setup', path: '/setup', label: 'Setup', adminOnly: false },
];

export const ROUTES: readonly RouteDef[] = PAGES.map((page) => ({ ...page, nav: IN_MENU.has(page.path) }));

/**
 * Relay Max only: Relay's own page at the Switcher's address, shown while the Switcher itself (the
 * video engine's page, behind Relay's proxy) can't be: the server answers /obs/ with this app
 * then (pages/SwitcherPage.tsx). Every address under /obs is this page; none is rewritten, because
 * the same address is the Switcher again once video runs. Not in ROUTES: it is not a page of the
 * menu's making, and Relay Pro has no such address.
 */
export const SWITCHER_ROUTE: RouteDef = { name: 'switcher', path: '/obs', label: SWITCHER, adminOnly: false, nav: false };

/**
 * Relay Max only: the Recordings page (what Record has recorded), a tab of the Library. Relay Pro has
 * no such address: there it is an unknown one.
 */
export const RECORDINGS_ROUTE: RouteDef = { name: 'recordings', path: SHELL_RECORDINGS_PATH, label: 'Recordings', adminOnly: false, nav: false };

/**
 * Relay Max only: an address with no page. It is said (pages/NotFoundPage.tsx), and stays in the
 * address bar; Relay Pro opens its dashboard for it, as it always did.
 */
export const NOT_FOUND_ROUTE: RouteDef = { name: 'notfound', path: '', label: 'Page not found', adminOnly: false, nav: false };

const IN_MAX_MENU = new Set(SHELL_NAV_MAX.map((item) => item.href));
/**
 * Relay Max's pages (docs/relay-pro/ONE-SCREEN.md): the Studio is at `/` and the dashboard at
 * /status; the Library; Settings for everyone (its sections say who may open which). Every other
 * address is Relay Pro's.
 */
const MAX_PAGES: readonly Omit<RouteDef, 'nav'>[] = [
  { name: 'studio', path: '/', label: 'Studio', adminOnly: false },
  { name: 'library', path: '/library', label: 'Library', adminOnly: false },
  ...PAGES.map((page) => (page.name === 'dashboard' ? { ...page, path: STATUS_PAGE_PATH, label: 'Status' } : page.name === 'settings' ? { ...page, adminOnly: false } : page)),
  RECORDINGS_ROUTE,
];
export const MAX_ROUTES: readonly RouteDef[] = MAX_PAGES.map((page) => ({ ...page, nav: IN_MAX_MENU.has(page.path) }));

const BY_PATH = new Map(ROUTES.map((r) => [r.path, r]));
const BY_PATH_MAX = new Map(MAX_ROUTES.map((r) => [r.path, r]));

/** Normalize a pathname: collapse duplicate slashes, drop a trailing slash. */
export function normalizePath(pathname: string): string {
  const p = ('/' + pathname).replace(/\/{2,}/g, '/');
  return p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p;
}

/** Route for a pathname. An unknown one is the dashboard in Relay Pro, and "not found" in Relay Max. */
export function matchRoute(pathname: string, max: boolean = IS_MAX): RouteDef {
  const exact = normalizePath(pathname);
  // As the server has it: its /obs/ is lower case only, so /OBS/ is no address of the Switcher's
  // and must not be taken for one here (a reload would never reach it).
  if (max && (exact === SWITCHER_ROUTE.path || exact.startsWith(`${SWITCHER_ROUTE.path}/`))) return SWITCHER_ROUTE;
  if (max) return BY_PATH_MAX.get(exact.toLowerCase()) ?? NOT_FOUND_ROUTE;
  return BY_PATH.get(exact.toLowerCase()) ?? (BY_PATH.get('/') as RouteDef);
}

/**
 * Accept only same-origin app paths for post-login redirects ("/chat?x=1").
 * Rejects absolute URLs, protocol-relative ("//evil"), backslash tricks and the auth pages.
 */
export function safeReturnPath(raw: string | null | undefined): string | null {
  if (!raw || raw.length > 2048 || !raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return null;
  if (/[\u0000-\u001f]/.test(raw)) return null;
  const name = matchRoute(raw.split(/[?#]/)[0] ?? '/').name;
  return name === 'login' || name === 'setup' ? null : raw;
}

/**
 * Query parameters that follow the user around the app: an in-app link or navigate() without them
 * keeps the current value (the current streaming profile, `?profile=`).
 */
export const STICKY_PARAMS: readonly string[] = ['profile'];

/**
 * `to` with the sticky parameters of `currentSearch` added when `to` doesn't set them itself.
 * Only for same-app paths ("/chat", "/settings?tab=api#x"); anything else is returned unchanged.
 */
export function withStickyParams(to: string, currentSearch: string): string {
  if (!to.startsWith('/') || to.startsWith('//') || to.includes('\\')) return to;
  const current = new URLSearchParams(currentSearch);
  const carried = STICKY_PARAMS.filter((k) => current.get(k));
  if (carried.length === 0) return to;
  const hashAt = to.indexOf('#');
  const hash = hashAt === -1 ? '' : to.slice(hashAt);
  const beforeHash = hashAt === -1 ? to : to.slice(0, hashAt);
  const qAt = beforeHash.indexOf('?');
  const pathname = qAt === -1 ? beforeHash : beforeHash.slice(0, qAt);
  const sp = new URLSearchParams(qAt === -1 ? '' : beforeHash.slice(qAt + 1));
  let changed = false;
  for (const k of carried) {
    if (sp.has(k)) continue;
    sp.set(k, current.get(k) as string);
    changed = true;
  }
  return changed ? `${pathname}?${sp.toString()}${hash}` : to;
}

/** Build "?a=1&b=2" from a record (null/undefined/'' values are dropped). */
export function buildSearch(params: Record<string, string | number | boolean | null | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === null || v === undefined || v === '') continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

// ---------------------------------------------------------------------------
// Location store
// ---------------------------------------------------------------------------

const hasWindow = typeof window !== 'undefined';
const listeners = new Set<() => void>();

function notify(): void {
  for (const l of listeners) l();
}

if (hasWindow) window.addEventListener('popstate', notify);

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function currentHref(): string {
  return hasWindow ? location.pathname + location.search : '/';
}

export interface NavigateOptions {
  replace?: boolean;
  /** Keep the current sticky parameters when `to` doesn't set them (default true). */
  sticky?: boolean;
}

/**
 * Pages Relay's server serves itself, outside this app: Relay Pro's Studio (/studio/) and Relay Pro
 * Max's CTD OBS Web (/obs/). Reached with a full page load.
 */
const SERVER_PAGES = ['/studio', '/obs'];
export function isServerPage(pathname: string): boolean {
  return SERVER_PAGES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/**
 * Where to go after signing in, from the sign-in page's `?next=`: only a server page of this
 * origin (the Studio and CTD OBS Web send people here when they aren't signed in), else null.
 * `hash` is the sign-in page's own fragment: the Studio's pages are fragments (/studio/#/overlays),
 * which the server never sees, and the browser carries one over the redirect to here. It is put
 * back when `next` has none of its own, so the person lands on the page they asked for.
 */
export function nextFromQuery(search: string, hash = ''): string | null {
  const next = new URLSearchParams(search).get('next');
  const safe = safeReturnPath(next);
  if (!safe || !isServerPage(safe.split(/[?#]/)[0] ?? '')) return null;
  const page = !safe.includes('#') && hash.length <= 512 && /^#\/[^\s\\\u0000-\u001f]*$/.test(hash) ? hash : '';
  return safe + page;
}

/**
 * Navigate within the app. External URLs and server pages (the Studio) fall back to a full page load. Sticky query parameters
 * (the current profile) are kept unless `to` sets them.
 */
export function navigate(to: string, opts: NavigateOptions = {}): void {
  if (!hasWindow) return;
  const url = new URL(opts.sticky === false ? to : withStickyParams(to, location.search), location.href);
  if (url.origin !== location.origin || isServerPage(url.pathname)) {
    location.assign(url.href);
    return;
  }
  const next = url.pathname + url.search + url.hash;
  const prevPath = location.pathname;
  if (next === prevPath + location.search + location.hash && !opts.replace) return;
  if (opts.replace) history.replaceState(null, '', next);
  else history.pushState(null, '', next);
  if (!opts.replace && url.pathname !== prevPath) window.scrollTo(0, 0);
  notify();
}

/** Merge query params into the current URL (null removes a key). Replaces history by default. */
export function setQuery(params: Record<string, string | null>, opts: NavigateOptions = { replace: true }): void {
  if (!hasWindow) return;
  const sp = new URLSearchParams(location.search);
  for (const [k, v] of Object.entries(params)) {
    if (v === null || v === '') sp.delete(k);
    else sp.set(k, v);
  }
  const s = sp.toString();
  // Built from the current query, so sticky parameters stay unless removed here on purpose.
  navigate(location.pathname + (s ? `?${s}` : '') + location.hash, { ...opts, sticky: false });
}

export interface Route extends RouteDef {
  /** Actual pathname (normalized). */
  pathname: string;
  /** Raw search string including "?" (or ''). */
  search: string;
}

/** Current route; re-renders on navigation. */
export function useRoute(): Route {
  const href = useSyncExternalStore(subscribe, currentHref, () => '/');
  return useMemo(() => {
    const qi = href.indexOf('?');
    const pathname = normalizePath(qi === -1 ? href : href.slice(0, qi));
    const search = qi === -1 ? '' : href.slice(qi);
    return { ...matchRoute(pathname), pathname, search };
  }, [href]);
}

/** Current query string as URLSearchParams (stable until the query changes). */
export function useQuery(): URLSearchParams {
  const { search } = useRoute();
  return useMemo(() => new URLSearchParams(search), [search]);
}

// ---------------------------------------------------------------------------
// <Link>
// ---------------------------------------------------------------------------

export interface LinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> {
  to: string;
  replace?: boolean;
}

function isModifiedClick(e: MouseEvent): boolean {
  return e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0;
}

export function Link({ to, replace, onClick, target, children, ...rest }: LinkProps) {
  // The href carries the sticky parameters too, so "open in new tab" keeps the profile.
  const { search } = useRoute();
  const href = withStickyParams(to, search);
  const handleClick = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented || isModifiedClick(e) || (target && target !== '_self')) return;
    e.preventDefault();
    navigate(to, { replace });
  };
  return (
    <a href={href} target={target} onClick={handleClick} {...rest}>
      {children}
    </a>
  );
}
