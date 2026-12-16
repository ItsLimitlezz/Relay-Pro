// Relay Pro's header in the Studio. Run by Relay Pro (managed mode, signed in through Relay), the
// admin UI asks Relay for its shell, GET /api/pro/shell at the origin's root (relay/shared/shell.ts:
// the product name, the menu for this person, how to sign out), and draws the same header as
// Relay's web UI: the structure of relay/web/src/components/AppShell.tsx, each class Relay's with
// "pro-" before it (.pro-topbar is Relay's .topbar), styled by the "Relay Pro header" block of
// styles.css, which is Relay's header rules under those names. Keep the three in step. Its own
// header (index.html) stays for when Relay can't be asked: Overlay opened on its own port, the
// owner's break-glass sign-in.
//
// The answer is taken as untrusted input: only same-origin absolute paths are used (safePath), and
// every label, name and role is set as text (h() never reads HTML).
import { h } from './dom.js';

export const SHELL_PATH = '/api/pro/shell';
// What isn't in the shell's answer: Relay's home page and its icons, at the origin's root.
const HOME = '/';
const ICON = '/favicon.svg';
// The tab's icons under Relay Pro's header, by the rel of their <link> (app.js: useIcons).
export const ICONS = { icon: ICON, 'apple-touch-icon': '/apple-touch-icon.png' };
const MAX_ITEMS = 40;

// A same-origin absolute path ("/chat", "/studio/#/live"), or undefined: nothing with a scheme or
// a host ("https://…", "javascript:…", "//host"), no backslash (browsers read "/\host" as
// "//host"), no control character (browsers drop tabs and line breaks inside a URL).
export function safePath(value) {
  if (typeof value !== 'string' || value.length > 2048) return undefined;
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return undefined;
  if (/[\u0000-\u001f\u007f]/.test(value)) return undefined;
  return value;
}

const text = (value, max) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined);

// How to sign out of Relay ({ method, path, csrf: { header, from, field }, next }), or undefined
// when the description can't be used as it is.
function readLogout(raw) {
  if (!raw || typeof raw !== 'object') return undefined;
  const path = safePath(raw.path);
  if (!path || String(raw.method).toUpperCase() !== 'POST') return undefined;
  const out = { method: 'POST', path, next: safePath(raw.next) };
  const csrf = raw.csrf;
  if (csrf && typeof csrf === 'object') {
    const from = safePath(csrf.from);
    const header = typeof csrf.header === 'string' && /^[a-z0-9-]{1,64}$/i.test(csrf.header) ? csrf.header : undefined;
    const field = typeof csrf.field === 'string' && /^[\w-]{1,64}$/.test(csrf.field) ? csrf.field : undefined;
    // A token it can't fetch or send: the sign-out would be refused, so there is none to offer.
    if (!from || !header || !field) return undefined;
    out.csrf = { from, header, field };
  }
  return out;
}

// readShell(body): Relay's answer, checked: { brand, user: { username, role }, nav: [{ id, label,
// href }], logout }, or undefined when there is no header to draw from it (no user, no usable
// item). An item with an href that isn't a same-origin path, or without an id or a label, is left
// out; so is a second item with an id already seen.
export function readShell(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined;
  const username = text(body.user?.username, 64);
  if (!username || !Array.isArray(body.nav)) return undefined;
  const nav = [];
  const seen = new Set();
  for (const item of body.nav.slice(0, MAX_ITEMS)) {
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' && /^[a-z0-9][a-z0-9_-]{0,39}$/i.test(item.id) ? item.id : undefined;
    const label = text(item.label, 60);
    const href = safePath(item.href);
    if (!id || !label || !href || seen.has(id)) continue;
    seen.add(id);
    nav.push({ id, label, href });
  }
  if (!nav.length) return undefined;
  return {
    brand: text(body.brand, 60) || 'Relay Pro',
    user: { username, role: text(body.user.role, 20) || '' },
    nav,
    logout: readLogout(body.logout),
  };
}

// The shell, from Relay: undefined when it can't be had (not behind Relay, Relay not answering in
// time, an answer that isn't one). Never throws: the admin UI keeps its own header then.
export async function fetchShell({ timeoutMs = 5000 } = {}) {
  try {
    const res = await fetch(SHELL_PATH, { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
    if (res.status !== 200 || !/^application\/json\b/i.test(res.headers.get('content-type') || '')) return undefined;
    return readShell(await res.json());
  } catch {
    return undefined;
  }
}

// An item's page in this app: "/live" for "/studio/#/live" when this page is "/studio/"; undefined
// for a page of Relay's (a full page load).
export function routeOf(href, pathname) {
  const at = href.indexOf('#');
  if (at < 0 || href.slice(0, at) !== pathname) return undefined;
  const route = href.slice(at + 1).split('?')[0];
  return /^\/[^/]/.test(route) ? route : undefined;
}

// Which item the page at `route` ("/overlays/takeover") belongs to: the item of that page or of the
// section it is in; the Studio's own Settings and Connections pages, which are no items, are under
// Relay's Settings (`settings`: Relay's Settings page links to them).
export function currentItem(nav, route, pathname) {
  const own = nav.find((item) => {
    const target = routeOf(item.href, pathname);
    return target && (route === target || route.startsWith(`${target}/`));
  });
  if (own) return own.id;
  const section = route.split('/')[1];
  if (section === 'settings' || section === 'connections') return nav.find((item) => item.id === 'settings')?.id;
  return undefined;
}

// Signs the person out of Relay, as Relay's web UI does: the session's CSRF token read from Relay,
// then the sign-out with it and the session cookie. Signed out already counts as done. Rejects
// with an Error in words when Relay didn't do it.
export async function signOut(logout) {
  const failed = () => new Error('Relay Pro could not sign you out. Check the connection and try again.');
  const headers = { accept: 'application/json' };
  try {
    if (logout.csrf) {
      const res = await fetch(logout.csrf.from, { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } });
      if (res.status === 401) return;
      if (!res.ok) throw failed();
      const token = (await res.json())?.[logout.csrf.field];
      if (typeof token === 'string' && token) headers[logout.csrf.header] = token;
    }
    const res = await fetch(logout.path, { method: logout.method, credentials: 'same-origin', cache: 'no-store', headers });
    if (!res.ok && res.status !== 401) throw failed();
  } catch {
    throw failed();
  }
}

// Relay's sign-in page, to come back to this page after it (docs/relay-pro/SIGN-IN.md:
// /login?next=/studio/…); undefined when the shell names none.
export function signInAddress(logout, pathname, hash) {
  const page = logout?.next?.split('#')[0];
  if (!page) return undefined;
  return `${page}${page.includes('?') ? '&' : '?'}next=${encodeURIComponent(`${pathname}${hash || ''}`)}`;
}

const SVG = 'http://www.w3.org/2000/svg';
// Relay's icons (relay/web/src/components/icons.tsx): strokes in the text colour, decorative.
function icon(d) {
  const svg = document.createElementNS(SVG, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: 20, height: 20, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' })) svg.setAttribute(k, String(v));
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}
const MENU_ICON = 'M4 7h16M4 12h16M4 17h16';
const CLOSE_ICON = 'M18 6 6 18M6 6l12 12';

const roleLabel = (role) => (role === 'admin' ? 'Administrator' : 'Operator');

// header(shell, { onLogout }): Relay Pro's header, as an element and what the app does with it:
//   el            the <header>
//   mark(route)   marks the item of the page shown (aria-current="page")
//   close()       closes the phone's menu and the account menu
//   stop()        takes its listeners off the document (before the element is dropped)
// onLogout(button) is the app's: it asks about edits not saved, signs out, leaves.
export function header(shell, { onLogout, pathname = location.pathname } = {}) {
  const { brand, user, nav, logout } = shell;
  const links = nav.map((item) => {
    const route = routeOf(item.href, pathname);
    // A page of this app is a link inside it ("#/live"), so the router's "Leave without saving?"
    // and the browser's Back work as for every other link here.
    return { id: item.id, el: h('a.pro-nav-link', { href: route ? `#${route}` : item.href, dataset: { proItem: item.id } }, item.label) };
  });

  // ---- the menu: a row under the top bar, a drop-down behind the menu button on a small screen
  const toggle = h('button.pro-icon-btn.pro-nav-toggle', { type: 'button', 'aria-label': 'Open menu', 'aria-expanded': 'false', 'aria-controls': 'pro-nav' }, icon(MENU_ICON));
  const logoutSmall = logout ? h('button.pro-btn', { type: 'button', onclick: () => onLogout?.(logoutSmall) }, 'Log out') : null;
  const navEl = h('nav.pro-nav#pro-nav', { 'aria-label': 'Main' },
    h('div.pro-nav-inner',
      links.map((l) => l.el),
      h('div.pro-nav-mobile-footer',
        h('span.pro-muted.pro-small.pro-truncate', 'Signed in as ', h('strong', user.username), user.role ? ` (${user.role})` : ''),
        logoutSmall)));
  const setNav = (open) => {
    navEl.classList.toggle('is-open', open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    toggle.replaceChildren(icon(open ? CLOSE_ICON : MENU_ICON));
  };
  toggle.addEventListener('click', () => setNav(!navEl.classList.contains('is-open')));

  // ---- the account menu
  const button = h('button.pro-user-button', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': `Account menu for ${user.username}` },
    h('span.pro-avatar', { 'aria-hidden': 'true' }, user.username.charAt(0)),
    h('span.pro-user-name.pro-truncate', user.username));
  const profile = nav.find((item) => item.id === 'profile');
  const logoutItem = logout ? h('button.pro-menu-item.is-danger', { type: 'button', role: 'menuitem', onclick: () => { setMenu(false); onLogout?.(button); } }, 'Log out') : null;
  const menu = h('div.pro-menu', { role: 'menu', hidden: true },
    h('div.pro-menu-header',
      h('div.pro-truncate', h('strong', user.username)),
      h('div.pro-muted.pro-small', roleLabel(user.role))),
    profile ? h('a.pro-menu-item', { href: profile.href, role: 'menuitem' }, 'Profile & security') : null,
    logoutItem);
  const userMenu = h('div.pro-user-menu', button, menu);
  function setMenu(open) {
    menu.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
  }
  button.addEventListener('click', () => setMenu(menu.hidden));

  const el = h('header.pro-topbar', { dataset: { proShell: '' } },
    h('div.pro-topbar-inner',
      toggle,
      h('a.pro-brand', { href: HOME, 'aria-label': `${brand} home` },
        h('img', { src: ICON, alt: '', width: 26, height: 26 }),
        h('span.pro-brand-text', brand)),
      h('div.pro-spacer'),
      userMenu),
    navEl);

  // A press outside the account menu closes it; Escape closes whichever is open, the focus back on
  // its button.
  const onDown = (e) => { if (!menu.hidden && !userMenu.contains(e.target)) setMenu(false); };
  const onKey = (e) => {
    if (e.key !== 'Escape') return;
    if (!menu.hidden) {
      setMenu(false);
      button.focus();
    } else if (navEl.classList.contains('is-open')) {
      setNav(false);
      toggle.focus();
    }
  };
  document.addEventListener('pointerdown', onDown);
  document.addEventListener('keydown', onKey);

  const close = () => {
    setNav(false);
    setMenu(false);
  };
  return {
    el,
    close,
    mark(route) {
      const current = currentItem(nav, route, pathname);
      for (const l of links) {
        if (l.id === current) l.el.setAttribute('aria-current', 'page');
        else l.el.removeAttribute('aria-current');
      }
    },
    stop() {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    },
  };
}
