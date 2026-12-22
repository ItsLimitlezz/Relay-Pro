// Relay Pro's shell (docs/PLAN.md §9, one interface): the product name and the one menu both halves
// show. Relay's web UI renders the menu from here; Relay's server serves it to the Studio (CTD
// Overlay's admin UI under /studio/) at GET /api/pro/shell, so the two headers can't drift apart.
// Nothing here is secret.

import { CSRF_HEADER, type VersionResponse } from './api.js';
import { DEFAULT_PROFILE_ID, type PairingRequest, type ProfileSummary, type Role, type SessionStatus } from './types.js';
import type { VideoChipUi } from './server-obs.js';
import { SWITCHER, VIDEO } from './words.js';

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
   * CTD OBS Web on this server (Relay Max, /obs/): shown only while CTD OBS on this server is
   * on, to the roles its proxy lets in (SHELL_OBS_ROLES).
   */
  obs?: boolean;
}

/** The id of the CTD OBS item (Relay Max). A page knows CTD OBS on this server is on by its menu having it (shellHasObs). */
export const SHELL_OBS_ID = 'obs';
/**
 * The Recordings page (Relay Max): its address in Relay's web UI, and its link in the account menu
 * (shellAccountLinks). Not an item of the main menu: with the Studio on, an admin's menu fills its
 * one row at 1280 px, and the page is also one tap from where recordings are made (the dashboard's
 * Recording row).
 */
export const SHELL_RECORDINGS_ID = 'recordings';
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

/** The menu, in the order both halves show it. */
export const SHELL_NAV: readonly ShellNavDef[] = [
  relay('dashboard', 'Dashboard', '/'),
  studio('live', 'Live'),
  studio('shows', 'Shows'),
  studio('overlays', 'Overlays'),
  studio('templates', 'Templates'),
  studio('media', 'Media'),
  // Relay Max: CTD OBS Web, a full page load like the Studio's pages (the product name in full).
  // After the Studio's pages and before Relay's own: with them it is what makes the picture, and
  // like them it is another program's page behind Relay's sign-in.
  { id: SHELL_OBS_ID, label: SWITCHER, href: '/obs/', adminOnly: false, studio: false, obs: true },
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
 * The account menu (under the person's name), between "Account & security" and Log out. Someone
 * who is not an admin has no Settings item and no Settings page to find the Studio's own Settings
 * and Connections pages from, so while the Studio is on they are linked here for them.
 */
export function shellAccountLinks(role: Role, studioEnabled: boolean, obs = false): ShellNavItem[] {
  // Relay Max, while video is on: what Record has recorded, for everyone who can record.
  const recordings: ShellNavItem[] = obs && SHELL_OBS_ROLES.includes(role) ? [{ id: SHELL_RECORDINGS_ID, label: 'Recordings', href: SHELL_RECORDINGS_PATH }] : [];
  if (!studioEnabled || role === 'admin') return recordings;
  return [...recordings, ...STUDIO_SETTINGS_LINKS.map(({ id, label, href }) => ({ id, label, href }))];
}

/** A menu item as it is served and shown. */
export interface ShellNavItem {
  id: string;
  label: string;
  href: string;
}

/**
 * The menu for one person: admin-only items for admins, Studio items while the Studio is on, the
 * CTD OBS item while CTD OBS on this server is on (Relay Max).
 */
export function shellNav(role: Role, studioEnabled: boolean, obsEnabled = false): ShellNavItem[] {
  const obs = obsEnabled && SHELL_OBS_ROLES.includes(role);
  return SHELL_NAV.filter((item) => (!item.adminOnly || role === 'admin') && (!item.studio || studioEnabled) && (!item.obs || obs)).map(({ id, label, href }) => ({ id, label, href }));
}

/**
 * Whether a shell answer says CTD OBS on this server is on (for this person): its menu has the
 * CTD OBS item. With CTD OBS off the answer is what it was before Relay Max, so there is no
 * field for it: the menu is the answer.
 */
export function shellHasObs(shell: { nav?: readonly { id: string }[] } | null | undefined): boolean {
  return Array.isArray(shell?.nav) && shell.nav.some((item) => item?.id === SHELL_OBS_ID);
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
  /** Where the live pill goes: the dashboard. */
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
  const admin = user.role === 'admin';
  // The video engine's item is never in Relay Pro's menu, whatever else says it is on.
  obsEnabled = obsEnabled && edition === 'max';
  return {
    brand: productName(edition),
    edition,
    ...(edition === 'max' ? { words: { switcher: SWITCHER, video: VIDEO } } : {}),
    user: { username: user.username, role: user.role },
    nav: shellNav(user.role, studioEnabled, obsEnabled),
    account: shellAccountLinks(user.role, studioEnabled, obsEnabled),
    logout: SHELL_LOGOUT,
    studio: { enabled: studioEnabled },
    live: {
      path: SHELL_STATUS_PATH,
      everyMs: SHELL_STATUS_EVERY_MS,
      profileKey: PROFILE_STORAGE_KEY,
      home: '/',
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
