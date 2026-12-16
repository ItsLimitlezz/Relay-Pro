// Relay Pro's shell (docs/PLAN.md §9, one interface): the product name and the one menu both halves
// show. Relay's web UI renders the menu from here; Relay's server serves it to the Studio (CTD
// Overlay's admin UI under /studio/) at GET /api/pro/shell, so the two headers can't drift apart.
// Nothing here is secret.

import { CSRF_HEADER } from './api.js';
import type { Role } from './types.js';

/** The product's name, wherever a person sees one: the top bar, the tab title, sign-in, the footer. */
export const PRODUCT_NAME = 'Relay Pro';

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
}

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
  relay('chat', 'Chat', '/chat'),
  relay('reports', 'Reports', '/reports'),
  relay('destinations', 'Destinations', '/destinations', true),
  relay('accounts', 'Accounts', '/accounts', true),
  relay('assets', 'Assets', '/assets'),
  relay('settings', 'Settings', '/settings', true),
  // The signed-in person's own page (password, two-factor): last, as it always was.
  relay('profile', 'Profile', '/profile'),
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

/** A menu item as it is served and shown. */
export interface ShellNavItem {
  id: string;
  label: string;
  href: string;
}

/** The menu for one person: admin-only items for admins, Studio items while the Studio is on. */
export function shellNav(role: Role, studioEnabled: boolean): ShellNavItem[] {
  return SHELL_NAV.filter((item) => (!item.adminOnly || role === 'admin') && (!item.studio || studioEnabled)).map(({ id, label, href }) => ({ id, label, href }));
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

/** GET /api/pro/shell [user]: what a page needs to draw Relay Pro's header. `cache-control: no-store`. */
export interface ShellResponse {
  brand: typeof PRODUCT_NAME;
  user: { username: string; role: Role };
  /** Already filtered for this person's role and the Studio's state; every href is a same-origin absolute path. */
  nav: ShellNavItem[];
  logout: ShellLogout;
  studio: { enabled: boolean };
}

export function shellResponse(user: { username: string; role: Role }, studioEnabled: boolean): ShellResponse {
  return {
    brand: PRODUCT_NAME,
    user: { username: user.username, role: user.role },
    nav: shellNav(user.role, studioEnabled),
    logout: SHELL_LOGOUT,
    studio: { enabled: studioEnabled },
  };
}
