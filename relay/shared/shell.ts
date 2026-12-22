// Relay Pro's shell (docs/PLAN.md §9, one interface): the product name and the one menu both halves
// show. Relay's web UI renders the menu from here; Relay's server serves it to the Studio (CTD
// Overlay's admin UI under /studio/) at GET /api/pro/shell, so the two headers can't drift apart.
// Nothing here is secret.

import { CSRF_HEADER, type VersionResponse } from './api.js';
import { DEFAULT_PROFILE_ID, type PairingRequest, type ProfileSummary, type Role, type SessionStatus } from './types.js';
import type { VideoChipUi } from './server-obs.js';
import { SWITCHER, VIDEO, VIDEO_CAP } from './words.js';

/**
 * Which product this server is. One codebase, two images: **Relay Pro** (Relay and Overlay; OBS
 * runs on the customer's own computer) and **Relay Max** (the same with the video engine inside
 * it, run from the browser). The server decides once, at start (`RELAY_EDITION`, set by the Max
 * image: server/src/config.ts), and everything a person sees of the video engine exists only in
 * `max`.
 */
export type Edition = 'pro' | 'max';

/** The product's name, wherever a person sees one: the top bar, the tab title, sign-in, the footer. */
export const PRODUCT_NAMES: Readonly<Record<Edition, string>> = { pro: 'Relay Pro', max: 'Relay Max' };
export function productName(edition: Edition | null | undefined): string {
  return PRODUCT_NAMES[edition === 'max' ? 'max' : 'pro'];
}
/** Relay Pro's name: what a server that says nothing of its edition is. */
export const PRODUCT_NAME = PRODUCT_NAMES.pro;

/**
 * How the web page learns the edition before anyone has signed in: the server writes it into the
 * page it serves (`<meta name="relay-edition" content="max">`, and the title). Anything else,
 * or no such tag (the development server), is Relay Pro.
 */
export const EDITION_META = 'relay-edition';
export function editionOf(value: unknown): Edition {
  return value === 'max' ? 'max' : 'pro';
}

/** Relay Pro's repository: a build's commit (the footer) and the API guide (Settings → API) are there. */
export const REPO_URL = 'https://github.com/ItsLimitlezz/Relay-Pro';

/** One item of the menu, as it is defined. */
export interface ShellNavDef {
  /** Stable: the Studio marks the current item by it (`settings` for its own Settings and Connections pages). */
  id: string;
  label: string;
  /** A path on Relay's origin. Studio pages are `/studio/#/…`: a full page load from Relay's web UI. */
  href: string;
  /** Shown to Relay admins only (the page behind it is admin-only). */
  adminOnly: boolean;
  /** A Studio page (CTD Overlay's admin UI): shown only while the Studio is on. */
  studio: boolean;
  /**
   * Relay Max: the other addresses this item is marked on (shellCurrent), each with everything
   * under it. What the menu does not list (Chat, the Switcher, a Settings section with a page of
   * its own) belongs to the item it lives in.
   */
  covers?: readonly string[];
}

/** The page of the Switcher (Relay Max: the video engine's own page, behind Relay's sign-in). */
export const SHELL_OBS_PATH = '/obs/';
/**
 * The id of Relay Max's Studio item. The Switcher's own page (/obs/) is built in another repository:
 * it draws this menu and marks the item called "obs" as the page shown. It belongs to the Studio, so
 * the Studio's item has that id, and the page needs to know nothing of the menu.
 */
export const SHELL_STUDIO_ID = 'obs';
/** The old dashboard's address in Relay Max, reached from the header's status chip. */
export const STATUS_PAGE_PATH = '/status';
/** The Recordings page (Relay Max): a tab of the Library. */
export const SHELL_RECORDINGS_PATH = '/recordings';

/**
 * Who may open /obs/: admins and operators, as its proxy decides (server/src/studio/identity.ts:
 * obsRoleOf). Relay has no other role today; one added later gets no item for a page that would
 * answer 403.
 */
export const SHELL_OBS_ROLES: readonly Role[] = ['admin', 'operator'];

const relay = (id: string, label: string, href: string, adminOnly = false): ShellNavDef => ({ id, label, href, adminOnly, studio: false });
// Studio items are for every signed-in user: Overlay enforces its own permissions.
const studio = (id: string, label: string): ShellNavDef => ({ id, label, href: `/studio/#/${id}`, adminOnly: false, studio: true });

/** Relay Pro's menu, in the order both halves show it. */
export const SHELL_NAV: readonly ShellNavDef[] = [
  relay('dashboard', 'Dashboard', '/'),
  studio('live', 'Live'),
  studio('shows', 'Shows'),
  studio('overlays', 'Overlays'),
  studio('templates', 'Templates'),
  studio('media', 'Media'),
  relay('chat', 'Chat', '/chat'),
  relay('reports', 'Reports', '/reports'),
  relay('destinations', 'Destinations', '/destinations', true),
  relay('accounts', 'Accounts', '/accounts', true),
  relay('assets', 'Assets', '/assets'),
  relay('settings', 'Settings', '/settings', true),
  // The signed-in person's own page (password, two-factor): last, as it always was. "My account", not
  // "Profile": a profile here is a streaming profile (the switcher in the top bar). The id and the
  // address keep the old word.
  relay('profile', 'My account', '/profile'),
];

// ---------------------------------------------------------------------------
// Relay Max: five items, and the pages under two of them (docs/relay-pro/ONE-SCREEN.md)
// ---------------------------------------------------------------------------

/**
 * One tab of the Library, or one section of Settings (Relay Max). Each is a page with one address,
 * in whichever half it is; both halves draw the same list beside it, so they read as one page. An
 * overlay page's `studio` and `adminOnly` are the menu's.
 */
export interface ShellSectionDef extends ShellNavDef {
  /** Settings: the heading it is listed under. */
  group?: string;
}

const section = (group: string | undefined, id: string, label: string, href: string, more: Partial<ShellSectionDef> = {}): ShellSectionDef => ({
  id,
  label,
  href,
  adminOnly: false,
  studio: href.startsWith('/studio/'),
  ...(group ? { group } : {}),
  ...more,
});

/** The Library's tabs. */
export const LIBRARY_SECTIONS: readonly ShellSectionDef[] = [
  section(undefined, 'overlays', 'Overlays', '/studio/#/overlays'),
  section(undefined, 'templates', 'Templates', '/studio/#/templates'),
  section(undefined, 'media', 'Media', '/studio/#/media'),
  section(undefined, 'assets', 'Assets', '/assets'),
  section(undefined, 'recordings', 'Recordings', SHELL_RECORDINGS_PATH),
];

const admin = { adminOnly: true } as const;
/** A tab of Relay's own Settings page (web/src/pages/settings/settings-helpers.ts SETTINGS_TABS: the same id and label). */
const tab = (group: string, id: string, label: string, more: Partial<ShellSectionDef> = {}): ShellSectionDef => section(group, id, label, `/settings?tab=${id}`, { ...admin, ...more });

/**
 * The sections of Relay Max's one Settings, in order. What both halves have (users, who can reach
 * the server, the audit log, API tokens) is one section, Relay's; the overlay pages' old addresses
 * for it are in its `covers`. A section added here is in both halves' list.
 */
export const SETTINGS_SECTIONS: readonly ShellSectionDef[] = [
  section('Streaming', 'destinations', 'Destinations', '/destinations', admin),
  section('Streaming', 'accounts', 'Accounts', '/accounts', admin),
  section('Streaming', 'profiles', 'Streaming profiles', '/profiles', admin),
  section('Streaming', 'connections', 'Connections', '/studio/#/connections'),
  tab('Streaming', 'spotify', 'Spotify'),
  tab('Streaming', 'overlay', 'Basic chat overlay'),
  tab('Picture', 'video', VIDEO_CAP),
  tab('Picture', 'transcoding', 'Transcoding'),
  tab('Picture', 'health', 'Health and logs'),
  section('Overlays', 'overlay-templates', 'Templates', '/studio/#/settings/templates', admin),
  section('Overlays', 'integrations', 'Integrations', '/studio/#/settings/integrations', admin),
  section('Overlays', 'overlay-about', 'About overlays', '/studio/#/settings/about'),
  tab('Server', 'general', 'General'),
  tab('Server', 'users', 'Users', { covers: ['/studio/#/settings/users'] }),
  tab('Server', 'remote', 'Remote access', { covers: ['/studio/#/settings/security'] }),
  tab('Server', 'https', 'HTTPS'),
  tab('Server', 'api', 'API', { covers: ['/studio/#/settings/tokens'] }),
  tab('Server', 'apps', 'Developer apps'),
  tab('Server', 'advanced', 'Advanced'),
  tab('Server', 'audit', 'Audit log', { covers: ['/studio/#/settings/audit'] }),
  tab('Server', 'about', 'About'),
  section('You', 'account', 'My account', '/profile', { covers: ['/studio/#/settings/account'] }),
  section('You', 'appearance', 'Appearance', '/studio/#/settings/appearance'),
];

/** The pages of a list of sections that have an address of their own (not a tab of /settings). */
const pagesOf = (sections: readonly ShellSectionDef[]): string[] => sections.map((s) => s.href).filter((href) => !href.includes('?'));

/** Relay Max's menu. The same five for everyone: what a person may not open is not among their Settings sections. */
export const SHELL_NAV_MAX: readonly ShellNavDef[] = [
  { ...relay(SHELL_STUDIO_ID, 'Studio', '/'), covers: [STATUS_PAGE_PATH, '/chat', '/obs', '/studio/#/live'] },
  studio('shows', 'Shows'),
  { ...relay('library', 'Library', '/library'), covers: pagesOf(LIBRARY_SECTIONS) },
  relay('reports', 'Reports', '/reports'),
  { ...relay('settings', 'Settings', '/settings'), covers: [...pagesOf(SETTINGS_SECTIONS), '/studio/#/settings'] },
];

/** The sections one person may open: admins' for admins, the overlay pages while the Studio is on. */
export function shellSections(sections: readonly ShellSectionDef[], role: Role, studioEnabled: boolean): ShellSectionItem[] {
  return shown(sections, role, studioEnabled).map(({ id, label, href, group, covers }) => ({ id, label, href, ...(group ? { group } : {}), ...(covers ? { covers } : {}) }));
}

/** `address` is `place`, or something under it ("/studio/#/overlays/takeover" under "/studio/#/overlays"). */
const within = (address: string, place: string): boolean => address === place || address.startsWith(`${place}/`);

/**
 * The item or section of the page at `address` (its path on Relay's origin: "/chat",
 * "/settings?tab=api", "/studio/#/overlays/takeover"): its own, or the one it lives in. The overlay
 * pages do the same (overlay/src/ui/pro-shell.js currentItem).
 */
export function shellCurrent<T extends { href: string; covers?: readonly string[] }>(items: readonly T[], address: string): T | undefined {
  return items.find((item) => within(address, item.href)) ?? items.find((item) => item.covers?.some((place) => within(address, place)));
}

/**
 * The Studio's own Settings and Connections pages are not items of the menu: Relay's Settings page
 * links to them under "Overlays and shows", and on them the menu marks Settings (`settings`).
 */
export const STUDIO_SETTINGS_TITLE = 'Overlays and shows';
export const STUDIO_SETTINGS_LINKS: readonly { id: string; label: string; href: string; help: string }[] = [
  { id: 'studio-settings', label: 'Overlay settings', href: '/studio/#/settings', help: 'Look, API tokens, integrations, access and the audit log of overlays and shows.' },
  { id: 'studio-connections', label: 'Connections', href: '/studio/#/connections', help: 'What feeds the overlays, and its status.' },
];

/**
 * The account menu (under the person's name), before Log out. Relay Pro: after "Account & security",
 * which the pages draw themselves from the menu's My account; someone who is not an admin has no
 * Settings item and no Settings page to find the Studio's own Settings and Connections pages from,
 * so while the Studio is on they are linked here for them. Relay Max: Settings is everyone's, and
 * "Account & security" is here because the menu has no item for it.
 */
export function shellAccountLinks(role: Role, studioEnabled: boolean, edition: Edition = 'pro'): ShellNavItem[] {
  if (edition === 'max') return [{ id: 'profile', label: 'Account & security', href: '/profile' }];
  if (!studioEnabled || role === 'admin') return [];
  return STUDIO_SETTINGS_LINKS.map(({ id, label, href }) => ({ id, label, href }));
}

/** A menu item as it is served and shown. */
export interface ShellNavItem {
  id: string;
  label: string;
  href: string;
  /** Relay Max only (ShellNavDef.covers). */
  covers?: readonly string[];
}

/** A tab of the Library or a section of Settings as it is served and shown (Relay Max). */
export interface ShellSectionItem extends ShellNavItem {
  group?: string;
}

function shown<T extends ShellNavDef>(items: readonly T[], role: Role, studioEnabled: boolean): T[] {
  return items.filter((item) => (!item.adminOnly || role === 'admin') && (!item.studio || studioEnabled));
}

/** The menu for one person: admin-only items for admins, Studio items while the Studio is on. */
export function shellNav(role: Role, studioEnabled: boolean, edition: Edition = 'pro'): ShellNavItem[] {
  return shown(edition === 'max' ? SHELL_NAV_MAX : SHELL_NAV, role, studioEnabled).map(({ id, label, href, covers }) => ({ id, label, href, ...(covers ? { covers } : {}) }));
}

/**
 * Whether a shell answer says video is on for this server (Relay Max) and this person may open the
 * Switcher: only then does it say where the Switcher's page is.
 */
export function shellHasObs(shell: { video?: { href?: string } } | null | undefined): boolean {
  return typeof shell?.video?.href === 'string';
}

/**
 * How a page of this origin signs the person out, exactly as Relay's web UI does (web/src/api.ts):
 * read the session's CSRF token (`GET /api/auth/me` → `csrfToken`), send `POST /api/auth/logout`
 * with it in the `x-csrf-token` header and the session cookie (no body needed), then go to `next`.
 */
export const SHELL_LOGOUT = {
  method: 'POST',
  path: '/api/auth/logout',
  csrf: { header: CSRF_HEADER, from: '/api/auth/me', field: 'csrfToken' },
  next: '/login',
} as const;

export type ShellLogout = typeof SHELL_LOGOUT;

/** localStorage key of the last profile used in this browser: both halves read the current profile from it. */
export const PROFILE_STORAGE_KEY = 'ctd.profile';

/** Where the header's live parts come from (GET, below) and how often a page without Relay's live socket asks. */
export const SHELL_STATUS_PATH = '/api/pro/status';
export const SHELL_STATUS_EVERY_MS = 5000;

/**
 * What the Studio needs for the parts of the header that Relay's web UI draws from its own state:
 * the profile switcher, the live indicators and the pairing banner.
 */
export interface ShellLive {
  /** GET this (same origin, the session cookie) for a ShellStatusResponse. */
  path: typeof SHELL_STATUS_PATH;
  everyMs: number;
  /** The key the current profile's id is remembered under in this browser (localStorage). */
  profileKey: typeof PROFILE_STORAGE_KEY;
  /** Where the live pill and the test-mode pill go: the dashboard (Relay Max: STATUS_PAGE_PATH, where it is). */
  home: string;
  /** "Manage profiles", for admins; null for others. */
  profiles: string | null;
  /** Where an admin reviews pairing requests; null for others. */
  pairings: string | null;
}

/** GET /api/pro/shell [user]: what a page needs to draw Relay Pro's header and footer. `cache-control: no-store`. */
export interface ShellResponse {
  /** The product's name for this server: "Relay Pro" or "Relay Max". */
  brand: string;
  /** Which product this server is. A page draws nothing of the video engine unless it is `max`. */
  edition: Edition;
  /**
   * Relay Max only: its two words for the video engine (shared/words.ts), for the pages of the
   * same origin that are not built from this code (the Studio, the Switcher's own page). Relay
   * Pro's answer has no such field.
   */
  words?: { switcher: string; video: string };
  /** Relay Max only: the Library's tabs and the sections of Settings, for this person. */
  sections?: { library: ShellSectionItem[]; settings: ShellSectionItem[] };
  /** Relay Max only, while video is on and for those its page lets in: where the Switcher is. */
  video?: { href: string };
  user: { username: string; role: Role };
  /** Already filtered for this person's role and the Studio's state; every href is a same-origin absolute path. */
  nav: ShellNavItem[];
  /** More links of the account menu, for this person (shellAccountLinks). */
  account: ShellNavItem[];
  logout: ShellLogout;
  studio: { enabled: boolean };
  live: ShellLive;
  /** The build that is running, for the footer (as GET /api/version). */
  version: VersionResponse;
}

const UNKNOWN_BUILD: VersionResponse = { version: '', commit: null, buildDate: null, apiRevision: '' };

export function shellResponse(
  user: { username: string; role: Role },
  studioEnabled: boolean,
  version: VersionResponse = UNKNOWN_BUILD,
  obsEnabled = false,
  edition: Edition = 'pro',
): ShellResponse {
  const isAdmin = user.role === 'admin';
  const max = edition === 'max';
  // Nothing of the video engine is ever in Relay Pro's answer, whatever else says it is on.
  const video = max && obsEnabled && SHELL_OBS_ROLES.includes(user.role);
  return {
    brand: productName(edition),
    edition,
    ...(max
      ? {
          words: { switcher: SWITCHER, video: VIDEO },
          sections: { library: shellSections(LIBRARY_SECTIONS, user.role, studioEnabled), settings: shellSections(SETTINGS_SECTIONS, user.role, studioEnabled) },
        }
      : {}),
    ...(video ? { video: { href: SHELL_OBS_PATH } } : {}),
    user: { username: user.username, role: user.role },
    nav: shellNav(user.role, studioEnabled, edition),
    account: shellAccountLinks(user.role, studioEnabled, edition),
    logout: SHELL_LOGOUT,
    studio: { enabled: studioEnabled },
    live: {
      path: SHELL_STATUS_PATH,
      everyMs: SHELL_STATUS_EVERY_MS,
      profileKey: PROFILE_STORAGE_KEY,
      home: max ? STATUS_PAGE_PATH : '/',
      profiles: isAdmin ? '/profiles' : null,
      pairings: isAdmin ? '/settings?tab=api' : null,
    },
    version,
  };
}

/** A streaming profile as the header shows it. */
export interface ShellProfile {
  id: string;
  name: string;
  color: string | null;
  status: SessionStatus;
  startedAt: string | null;
  testMode: boolean;
}

/** A pairing request as the banner shows it. */
export interface ShellPairing {
  id: string;
  appName: string;
  code: string;
  expiresAt: string;
}

/**
 * GET /api/pro/status [user]: the live side of the header, for a page that has no live socket of
 * Relay's (the Studio asks every `live.everyMs`). Read-only, `cache-control: no-store`.
 */
export interface ShellStatusResponse {
  /** Every streaming profile with its live situation, the default one first. */
  profiles: ShellProfile[];
  /** Pairing requests waiting for an admin, newest first; always empty for anyone else. */
  pairings: ShellPairing[];
  /**
   * Relay Max only, while video is on: the header's Video chip (the same word Relay's own pages
   * show, shared/server-obs.ts videoChip). `href`: where an admin reads more; absent for others.
   */
  video?: VideoChipUi & { href?: string };
}

/** Where the Video chip goes for an admin: Settings › Health and logs. */
export const VIDEO_CHIP_HREF = '/settings?tab=health';

export function shellStatus(role: Role, profiles: readonly ProfileSummary[], pairings: readonly PairingRequest[], now: number): ShellStatusResponse {
  const one = ({ id, name, color, status, startedAt, testMode }: ProfileSummary): ShellProfile => ({ id, name, color: color ?? null, status, startedAt, testMode });
  const waiting = (p: PairingRequest): boolean => {
    const expires = Date.parse(p.expiresAt);
    return Number.isNaN(expires) || expires > now;
  };
  return {
    profiles: [...profiles.filter((p) => p.id === DEFAULT_PROFILE_ID), ...profiles.filter((p) => p.id !== DEFAULT_PROFILE_ID)].map(one),
    pairings:
      role === 'admin'
        ? pairings
            .filter(waiting)
            .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0))
            .map(({ id, appName, code, expiresAt }) => ({ id, appName, code, expiresAt }))
        : [],
  };
}
