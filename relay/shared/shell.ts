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
/** Relay Max's: its image is built there, so a Relay Max build's commit is there, and names the commit of each part. */
export const MAX_REPO_URL = 'https://github.com/ItsLimitlezz/relay-max';
/** Where the source of the running product is (the AGPL: offered to everyone who uses the server). */
export function sourceUrl(edition: Edition | null | undefined): string {
  return edition === 'max' ? MAX_REPO_URL : REPO_URL;
}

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
   * The other addresses this item is marked on (shellCurrent), each with everything
   * under it. What the menu does not list (Chat, OBS, a page of the Library or of Settings)
   * belongs to the item it lives in.
   */
  covers?: readonly string[];
}

/** The page of OBS (Relay Max: the video engine's own page, behind Relay's sign-in). */
export const SHELL_OBS_PATH = '/obs/';
/**
 * The id of Relay Max's Studio item. OBS's own page (/obs/) is built in another repository:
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

/** The Studio's Media page and Relay's Assets page: one item of the menu, Media, with a tab for each. */
export const SHELL_MEDIA_ID = 'media';
export const SHELL_ASSETS_ID = 'assets';

const relay = (id: string, label: string, href: string, adminOnly = false): ShellNavDef => ({ id, label, href, adminOnly, studio: false });
// Studio items are for every signed-in user: Overlay enforces its own permissions.
const studio = (id: string, label: string): ShellNavDef => ({ id, label, href: `/studio/#/${id}`, adminOnly: false, studio: true });

/**
 * The pages a menu item, a tab of the Library or a section of Settings can be, each defined once.
 * Until December 2026 this list was Relay Pro's menu, one item for each. The menus are SHELL_NAV_PRO
 * and SHELL_NAV_MAX.
 */
export const SHELL_NAV: readonly ShellNavDef[] = [
  relay('dashboard', 'Dashboard', '/'),
  studio('live', 'Live'),
  relay('chat', 'Chat', '/chat'),
  studio('shows', 'Shows'),
  studio('overlays', 'Overlays'),
  studio('templates', 'Templates'),
  studio('media', 'Media'),
  relay('destinations', 'Destinations', '/destinations', true),
  relay('accounts', 'Accounts', '/accounts', true),
  // In the menu only while the Studio is off (shellNav): with it on, it is a tab of the Library.
  relay(SHELL_ASSETS_ID, 'Assets', '/assets'),
  relay('reports', 'Reports', '/reports'),
  relay('settings', 'Settings', '/settings', true),
  // The signed-in person's own page (password, two-factor): last, as it always was. "My account", not
  // "Profile": a profile here is a streaming profile (the switcher in the top bar). The id and the
  // address keep the old word.
  relay('profile', 'My account', '/profile'),
];

/** What the Studio's pages are called where the whole of them is meant (server/src/studio/unavailable-page.ts). */
export const STUDIO_SETTINGS_TITLE = 'Overlays and shows';

/**
 * The tabs of the one Settings page. Relay's are drawn by its own web UI; the Studio's two
 * (STUDIO_SETTINGS_LINKS) are pages of the Studio under the same title and the same row of tabs,
 * and on them the menu marks Settings (`settings`).
 */
export const SETTINGS_TABS = [
  { id: 'general', label: 'General' },
  { id: 'remote', label: 'Remote access' }, // Relay Pro §5
  { id: 'https', label: 'HTTPS' },
  { id: 'obs', label: 'OBS setup' }, // Relay Pro only
  { id: 'video', label: VIDEO_CAP }, // Relay Max only
  { id: 'health', label: 'Health and logs' }, // Relay Max only
  { id: 'apps', label: 'Developer apps' },
  { id: 'users', label: 'Users' },
  // "Basic": the plain combined chat. With the Studio on a chat overlay is made from its Chat template,
  // so Relay Pro lists this only while it is off (tabsOfSettings); the address always opens it.
  { id: 'overlay', label: 'Basic chat overlay' },
  { id: 'spotify', label: 'Spotify' },
  { id: 'transcoding', label: 'Transcoding' },
  { id: 'api', label: 'API' },
  { id: 'audit', label: 'Audit log' },
  { id: 'advanced', label: 'Advanced' },
  { id: 'about', label: 'About' },
] as const;
export type SettingsTabDef = (typeof SETTINGS_TABS)[number];

/** The tabs only Relay Max has: Relay Pro neither lists them nor opens them. */
const MAX_ONLY_TABS: ReadonlySet<string> = new Set(['video', 'health']);
/**
 * The tabs only Relay Pro has. OBS setup is what an OBS on a person's own computer is told (the
 * server address, the stream keys): Relay Max has no such OBS, its video is the server's own.
 */
const PRO_ONLY_TABS: ReadonlySet<string> = new Set(['obs']);
/** Relay's own settings tabs in a product, in order. */
export function settingsTabsOf(edition: Edition): readonly SettingsTabDef[] {
  return SETTINGS_TABS.filter((t) => !(edition === 'max' ? PRO_ONLY_TABS : MAX_ONLY_TABS).has(t.id));
}

/** The Settings tabs that are the Studio's pages, and the tab they come before. */
export const STUDIO_SETTINGS_LINKS: readonly ShellNavItem[] = [
  { id: 'studio-settings', label: 'Overlays', href: '/studio/#/settings' },
  { id: 'studio-connections', label: 'Connections', href: '/studio/#/connections' },
];
const STUDIO_SETTINGS_BEFORE = 'overlay';

const fromMenu = (id: string): ShellNavDef => SHELL_NAV.find((item) => item.id === id) as ShellNavDef;
/** What is a section of Settings and a page of its own, with the address it always had. */
const SETTINGS_PAGES: readonly ShellNavDef[] = [fromMenu('destinations'), fromMenu('accounts'), relay('profiles', 'Streaming profiles', '/profiles', true), fromMenu('profile')];
/**
 * The one Settings (docs/relay-pro/ONE-SCREEN.md): the tabs, with the pages above, as sections in
 * these groups. The two products differ in one group: Relay Max's picture is made on the server
 * ("Picture"), Relay Pro's in OBS on the person's own computer ("OBS").
 */
const SETTINGS_GROUPS: Readonly<Record<Edition, Readonly<Record<string, readonly string[]>>>> = {
  pro: {
    Streaming: ['destinations', 'accounts', 'profiles', 'spotify'],
    OBS: ['obs', 'transcoding'],
    Overlays: ['studio-settings', 'studio-connections', 'overlay'],
    Server: ['general', 'users', 'remote', 'https', 'api', 'apps', 'advanced', 'audit', 'about'],
    You: ['profile'],
  },
  max: {
    Streaming: ['destinations', 'accounts', 'profiles', 'spotify'],
    Picture: ['video', 'transcoding', 'health'],
    Overlays: ['studio-settings', 'studio-connections', 'overlay'],
    Server: ['general', 'users', 'remote', 'https', 'api', 'apps', 'advanced', 'audit', 'about'],
    You: ['profile'],
  },
};

/**
 * The sections of Settings for one person, each with its `group`: an admin's are all of them; anyone
 * else has the Studio's two (it enforces its own permissions; none while the Studio is off) and
 * their own account.
 */
export function shellSettings(role: Role, studioEnabled: boolean, edition: Edition = 'pro'): ShellNavItem[] {
  const all = [...tabsOfSettings(role, studioEnabled, edition), ...shown(SETTINGS_PAGES, role, studioEnabled)];
  return Object.entries(SETTINGS_GROUPS[edition]).flatMap(([group, ids]) => ids.flatMap((id) => all.filter((item) => item.id === id).map(({ label, href }) => ({ id, label, href, group }))));
}

function tabsOfSettings(role: Role, studioEnabled: boolean, edition: Edition): ShellNavItem[] {
  const studioTabs = studioEnabled ? STUDIO_SETTINGS_LINKS : [];
  if (role !== 'admin') return [...studioTabs];
  return settingsTabsOf(edition).flatMap(({ id, label }) => {
    const own = { id, label, href: `/settings?tab=${id}` };
    if (id !== STUDIO_SETTINGS_BEFORE) return [own];
    // One way to make a chat overlay: links made here before keep working, and Settings → Overlays leads to them.
    return studioEnabled && edition === 'pro' ? [...studioTabs] : [...studioTabs, own];
  });
}

/** The tabs of the Library: everything that is made or kept, one page (docs/relay-pro/ONE-SCREEN.md). */
const LIBRARY_TABS_PRO: readonly ShellNavDef[] = [studio('overlays', 'Overlays'), studio('templates', 'Templates'), fromMenu(SHELL_MEDIA_ID), fromMenu(SHELL_ASSETS_ID)];
/** Relay Max records on the server, so its Library has the recordings too. */
const LIBRARY_TABS: readonly ShellNavDef[] = [...LIBRARY_TABS_PRO, relay('recordings', 'Recordings', SHELL_RECORDINGS_PATH)];

/**
 * The tabs of the Library for this server. Relay Pro while the Studio is off has no Library: the one
 * page it would hold, Assets, is an item of the menu then (shellNav).
 */
export function shellFiles(studioEnabled: boolean, edition: Edition = 'pro'): ShellNavItem[] {
  if (edition !== 'max' && !studioEnabled) return [];
  return shown(edition === 'max' ? LIBRARY_TABS : LIBRARY_TABS_PRO, 'operator', studioEnabled).map(({ id, label, href }) => ({ id, label, href }));
}

/** The pages of a list that have an address of their own (not a tab of /settings). */
const pagesOf = (items: readonly { href: string }[]): string[] => items.map((item) => item.href).filter((href) => !href.includes('?'));

const SETTINGS_ITEM: ShellNavDef = { ...relay('settings', 'Settings', '/settings'), covers: pagesOf([...STUDIO_SETTINGS_LINKS, ...SETTINGS_PAGES]) };

/** Relay Max's menu. The same five for everyone: what a person may not open is not among their Settings sections. */
export const SHELL_NAV_MAX: readonly ShellNavDef[] = [
  { ...relay(SHELL_STUDIO_ID, 'Studio', '/'), covers: [STATUS_PAGE_PATH, '/chat', '/obs', '/studio/#/live'] },
  fromMenu('shows'),
  { ...relay('library', 'Library', '/library'), covers: pagesOf(LIBRARY_TABS) },
  fromMenu('reports'),
  SETTINGS_ITEM,
];

/**
 * Relay Pro's menu, after Relay Max's: what runs a show (Dashboard, Live, Chat, Shows), then the
 * Library, Reports and the one Settings. The same for everyone, as in Relay Max. Relay Pro has no
 * Studio screen to hold Live and Chat, so they stay items. `library` is there while the Studio is
 * on, Assets in its place while it is off (shellNav).
 */
export const SHELL_NAV_PRO: readonly ShellNavDef[] = [
  fromMenu('dashboard'),
  fromMenu('live'),
  fromMenu('chat'),
  fromMenu('shows'),
  { ...relay('library', 'Library', '/library'), studio: true, covers: pagesOf(LIBRARY_TABS_PRO) },
  fromMenu(SHELL_ASSETS_ID),
  fromMenu('reports'),
  SETTINGS_ITEM,
];

/** `address` is `place`, or something under it ("/studio/#/overlays/takeover" under "/studio/#/overlays"). */
const within = (address: string, place: string): boolean => address === place || address.startsWith(`${place}/`);

/**
 * The item, tab or section of the page at `address` (its path on Relay's origin: "/chat",
 * "/settings?tab=api", "/studio/#/overlays/takeover"): its own, or the one it lives in.
 * The overlay pages do the same (overlay/src/ui/pro-shell.js currentOf).
 */
export function shellCurrent<T extends { href: string; covers?: readonly string[] }>(items: readonly T[], address: string): T | undefined {
  return items.find((item) => within(address, item.href)) ?? items.find((item) => item.covers?.some((place) => within(address, place)));
}

/**
 * The account menu (under the person's name), before Log out: "Account & security", which the menu
 * has no item for. Settings is everyone's, so nothing else is needed here. The arguments are kept
 * for what calls it.
 */
export function shellAccountLinks(_role?: Role, _studioEnabled?: boolean, _edition: Edition = 'pro'): ShellNavItem[] {
  return [{ id: 'profile', label: 'Account & security', href: '/profile' }];
}

/** A menu item as it is served and shown. */
export interface ShellNavItem {
  id: string;
  label: string;
  href: string;
  /** In the menu (ShellNavDef.covers). */
  covers?: readonly string[];
  /** In Settings: the heading it is listed under. */
  group?: string;
}

function shown(items: readonly ShellNavDef[], role: Role, studioEnabled: boolean): ShellNavDef[] {
  return items.filter((item) => (!item.adminOnly || role === 'admin') && (!item.studio || studioEnabled));
}

/** The menu for one person: admin-only items for admins, Studio items while the Studio is on. */
export function shellNav(role: Role, studioEnabled: boolean, edition: Edition = 'pro'): ShellNavItem[] {
  const items = edition === 'max' ? SHELL_NAV_MAX : SHELL_NAV_PRO.filter((item) => !(studioEnabled && item.id === SHELL_ASSETS_ID));
  return shown(items, role, studioEnabled).map(({ id, label, href, covers }) => ({ id, label, href, ...(covers ? { covers } : {}) }));
}

/**
 * Whether a shell answer says video is on for this server (Relay Max) and this person may open
 * OBS: only then does it say where the OBS page is.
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
   * same origin that are not built from this code (the Studio, OBS's own page). Relay
   * Pro's answer has no such field.
   */
  words?: { switcher: string; video: string };
  /** Relay Max only, while video is on and for those its page lets in: where OBS is. */
  video?: { href: string };
  user: { username: string; role: Role };
  /** Already filtered for this person's role and the Studio's state; every href is a same-origin absolute path. */
  nav: ShellNavItem[];
  /** More links of the account menu, for this person (shellAccountLinks). */
  account: ShellNavItem[];
  /** The sections of Settings, for this person, each with its `group` (shellSettings). */
  settings: ShellNavItem[];
  /** The tabs of the Library (shellFiles). */
  files: ShellNavItem[];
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
  const admin = user.role === 'admin';
  const max = edition === 'max';
  // Nothing of the video engine is ever in Relay Pro's answer, whatever else says it is on.
  const video = max && obsEnabled && SHELL_OBS_ROLES.includes(user.role);
  return {
    brand: productName(edition),
    edition,
    ...(max ? { words: { switcher: SWITCHER, video: VIDEO } } : {}),
    ...(video ? { video: { href: SHELL_OBS_PATH } } : {}),
    user: { username: user.username, role: user.role },
    nav: shellNav(user.role, studioEnabled, edition),
    account: shellAccountLinks(user.role, studioEnabled, edition),
    settings: shellSettings(user.role, studioEnabled, edition),
    files: shellFiles(studioEnabled, edition),
    logout: SHELL_LOGOUT,
    studio: { enabled: studioEnabled },
    live: {
      path: SHELL_STATUS_PATH,
      everyMs: SHELL_STATUS_EVERY_MS,
      profileKey: PROFILE_STORAGE_KEY,
      home: max ? STATUS_PAGE_PATH : '/',
      profiles: admin ? '/profiles' : null,
      pairings: admin ? '/settings?tab=api' : null,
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
