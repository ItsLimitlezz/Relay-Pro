// Relay Pro's header in the Studio. Run by Relay Pro (managed mode, signed in through Relay), the
// admin UI asks Relay for its shell, GET /api/pro/shell at the origin's root (relay/shared/shell.ts:
// the product name, the menu for this person, how to sign out, the build), and draws the same
// header as Relay's web UI: the structure of relay/web/src/components/AppShell.tsx, each class
// Relay's with "pro-" before it (.pro-topbar is Relay's .topbar), styled by the "Relay Pro header"
// block of styles.css, which is Relay's header rules under those names. Keep the three in step.
// The parts Relay's web UI draws from its live socket (the profile switcher, the live indicators,
// the pairing banner) are drawn from GET /api/pro/status, asked every few seconds; the footer
// from the shell's build. Its own header (index.html) stays for when Relay can't be asked: Overlay
// opened on its own port, the owner's break-glass sign-in.
//
// Both answers are taken as untrusted input: only same-origin absolute paths are used (safePath),
// every label, name and role is set as text (h() never reads HTML), a colour is six hex digits
// and set through the CSSOM, and the one link that leaves the origin (the footer's build) is this
// file's own address with the answer's commit, hex digits only, after it.
//
// Coming here from a page of Relay's is a page load, so the last shell is remembered in this
// browser (recall, remember, forget below) and the frame is drawn from it before the first request:
// the header is there from the first paint and nothing moves when Relay answers.
import { h, mount } from './dom.js';
import { productName } from './names.js';
import { setProfileOnScreen } from './profile.js';

export const SHELL_PATH = '/api/pro/shell';
// What isn't in the shell's answer: Relay's home page and its icons, at the origin's root.
const HOME = '/';
const ICON = '/favicon.svg';
// The tab's icons under Relay Pro's header, by the rel of their <link> (app.js: useIcons).
export const ICONS = { icon: ICON, 'apple-touch-icon': '/apple-touch-icon.png' };
const MAX_ITEMS = 40;
// Relay Pro's repository, and Relay Max's (relay/shared/shell.ts: REPO_URL, MAX_REPO_URL): the footer
// links a build to its commit, which is in the repository the product's image is built from.
export const REPO_URL = 'https://github.com/ItsLimitlezz/Relay-Pro';
export const MAX_REPO_URL = 'https://github.com/ItsLimitlezz/relay-max';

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

// Links as Relay lists them ([{ id, label, href }]), checked: one with an href that isn't a
// same-origin path, or without an id or a label, is left out; so is a second one with an id
// already seen. more: what they have besides: covers, the other addresses an item is marked
// on (currentOf), and group, the heading a section of Settings is listed under.
function readItems(raw, max, { more = false } = {}) {
  const items = [];
  const seen = new Set();
  for (const item of Array.isArray(raw) ? raw.slice(0, max) : []) {
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' && /^[a-z0-9][a-z0-9_-]{0,39}$/i.test(item.id) ? item.id : undefined;
    const label = text(item.label, 60);
    const href = safePath(item.href);
    if (!id || !label || !href || seen.has(id)) continue;
    seen.add(id);
    const covers = more && Array.isArray(item.covers) ? item.covers.slice(0, MAX_ITEMS).map(safePath).filter(Boolean) : [];
    const group = more ? text(item.group, 40) : undefined;
    items.push({ id, label, href, ...(covers.length ? { covers } : {}), ...(group ? { group } : {}) });
  }
  return items;
}

// The build that is running ({ version, commit, buildDate, apiRevision }), or undefined: the
// footer is drawn from it. The commit is hex digits or nothing (it goes into a link).
function readVersion(raw) {
  if (!raw || typeof raw !== 'object') return undefined;
  const version = typeof raw.version === 'string' && /^[\w.+-]{1,40}$/.test(raw.version) ? raw.version : undefined;
  if (!version) return undefined;
  return {
    version,
    commit: typeof raw.commit === 'string' && /^[0-9a-f]{7,40}$/i.test(raw.commit) ? raw.commit : null,
    buildDate: typeof raw.buildDate === 'string' && raw.buildDate.length <= 40 && Number.isFinite(Date.parse(raw.buildDate)) ? raw.buildDate : null,
    apiRevision: typeof raw.apiRevision === 'string' && /^[\w.-]{1,20}$/.test(raw.apiRevision) ? raw.apiRevision : '',
  };
}

// Where the header's live parts come from ({ path, everyMs, profileKey, home, profiles, pairings }),
// or undefined when the shell names no usable place: the header is then drawn without them.
function readLive(raw) {
  if (!raw || typeof raw !== 'object') return undefined;
  const path = safePath(raw.path);
  if (!path) return undefined;
  const every = Number(raw.everyMs);
  return {
    path,
    everyMs: Number.isFinite(every) ? Math.min(60000, Math.max(2000, Math.round(every))) : 5000,
    profileKey: typeof raw.profileKey === 'string' && /^[\w.-]{1,40}$/.test(raw.profileKey) ? raw.profileKey : undefined,
    home: safePath(raw.home) || HOME,
    profiles: safePath(raw.profiles),
    pairings: safePath(raw.pairings),
  };
}

// Relay Max only: which product this is and its word for the page the picture is put together in.
// Relay Pro's answer has neither, and nothing is added for it.
function readEdition(body) {
  if (body.edition !== 'max') return {};
  const switcher = text(body.words?.switcher, 40);
  return { edition: 'max', ...(switcher ? { words: { switcher } } : {}) };
}

// Relay Max only: where Relay puts an overlay into its OBS for the person who asks ("Add to
// OBS": switcher.js). Relay says it only while video and the Studio run there and to the
// people who may use it; Relay Pro's answer never has it.
function readVideoOverlays(body) {
  const path = body.edition === 'max' ? safePath(body.videoOverlays?.path) : undefined;
  return path ? { videoOverlays: { path } } : {};
}

// Relay Max only: where OBS is, while video is on and this person may open it.
function readSwitcher(body) {
  const href = body.edition === 'max' ? safePath(body.video?.href) : undefined;
  return href ? { video: { href } } : {};
}

// readShell(body): Relay's answer, checked: { brand, user: { username, role }, nav: [{ id, label,
// href }], account: [the same], logout, live, version }, or undefined when there is no header to
// draw from it (no user, no usable item). Relay Max adds { edition, words, video?,
// videoOverlays? }, and more to its items (readItems).
export function readShell(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined;
  const username = text(body.user?.username, 64);
  if (!username || !Array.isArray(body.nav)) return undefined;
  const more = true; // both products say what is under an item and which group a section is in
  const nav = readItems(body.nav, MAX_ITEMS, { more });
  if (!nav.length) return undefined;
  return {
    brand: text(body.brand, 60) || 'Relay Pro',
    ...readEdition(body),
    ...readSwitcher(body),
    ...readVideoOverlays(body),
    user: { username, role: text(body.user.role, 20) || '' },
    nav,
    account: readItems(body.account, 8),
    settings: readItems(body.settings, MAX_ITEMS, { more }), // the tabs of the one Settings page
    files: readItems(body.files, 8), // the tabs of Media, or of Relay Max's Library
    logout: readLogout(body.logout),
    live: readLive(body.live),
    version: readVersion(body.version),
  };
}

// ---- the live side: profiles, their status, pairing requests ------------------------------------
const PROFILE_ID = /^[A-Za-z0-9_-]{1,64}$/; // as Relay's web UI takes one from a URL or storage
const DEFAULT_PROFILE = 'default';
const STATUS = {
  offline: { label: 'Offline', tone: 'neutral', pulse: false },
  starting: { label: 'Starting', tone: 'warn', pulse: true },
  live: { label: 'LIVE', tone: 'live', pulse: true },
  stopping: { label: 'Stopping', tone: 'warn', pulse: true },
};

const VIDEO_TONES = ['success', 'warn', 'neutral', 'danger'];
function readVideo(raw) {
  const label = raw && typeof raw === 'object' ? text(raw.label, 20) : undefined;
  if (!label) return undefined;
  const href = safePath(raw.href);
  return { label, tone: VIDEO_TONES.includes(raw.tone) ? raw.tone : 'neutral', pulse: raw.pulse === true, quiet: raw.quiet === true, ...(href ? { href } : {}) };
}

// readStatus(body): GET /api/pro/status, checked: { profiles: [{ id, name, color, status,
// startedAt, testMode }], pairings: [{ id, appName, code, expiresAt }], video? } (video: Relay
// Max's Video chip, { label, tone, pulse, quiet, href? }), or undefined when it is
// no answer at all. A profile without a usable id or name is left out; a status that isn't one of
// Relay's reads as offline.
export function readStatus(body) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.profiles)) return undefined;
  const profiles = [];
  const seen = new Set();
  for (const p of body.profiles.slice(0, 200)) {
    if (!p || typeof p !== 'object') continue;
    const id = typeof p.id === 'string' && PROFILE_ID.test(p.id) ? p.id : undefined;
    const name = text(p.name, 60);
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    profiles.push({
      id,
      name,
      color: typeof p.color === 'string' && /^#[0-9a-f]{6}$/i.test(p.color) ? p.color : null,
      status: Object.hasOwn(STATUS, p.status) ? p.status : 'offline',
      startedAt: typeof p.startedAt === 'string' && Number.isFinite(Date.parse(p.startedAt)) ? p.startedAt : null,
      testMode: p.testMode === true,
    });
  }
  const pairings = [];
  for (const p of Array.isArray(body.pairings) ? body.pairings.slice(0, 20) : []) {
    if (!p || typeof p !== 'object') continue;
    const id = typeof p.id === 'string' && /^[\w-]{1,80}$/.test(p.id) ? p.id : undefined;
    const code = text(p.code, 20);
    if (!id || !code) continue;
    pairings.push({ id, appName: text(p.appName, 60) || '', code, expiresAt: typeof p.expiresAt === 'string' ? p.expiresAt : '' });
  }
  const video = readVideo(body.video);
  return { profiles, pairings, ...(video ? { video } : {}) };
}

// The status, from Relay: { status } with an answer, { signedOut: true } when Relay says nobody is
// signed in, undefined when it can't be had now. Never throws.
export async function fetchStatus(path, { timeoutMs = 4000 } = {}) {
  try {
    const res = await fetch(path, { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
    if (res.status === 401) return { signedOut: true };
    if (res.status !== 200 || !/^application\/json\b/i.test(res.headers.get('content-type') || '')) return undefined;
    const status = readStatus(await res.json());
    return status ? { status } : undefined;
  } catch {
    return undefined;
  }
}

// The profile on screen, as Relay's web UI picks it without one in the address (its
// resolveProfileId): the one remembered in this browser when it exists, else the default one.
export function currentProfileId(profiles, stored) {
  if (typeof stored === 'string' && PROFILE_ID.test(stored) && profiles.some((p) => p.id === stored)) return stored;
  if (!profiles.length || profiles.some((p) => p.id === DEFAULT_PROFILE)) return DEFAULT_PROFILE;
  return profiles[0].id;
}

// "DPRTMNT is live" / "2 live: Miami or Bust · DPRTMNT" ('' when nothing is live).
export function liveProfilesText(profiles) {
  const live = profiles.filter((p) => p.status === 'live');
  if (!live.length) return '';
  return live.length === 1 ? `${live[0].name} is live` : `${live.length} live: ${live.map((p) => p.name).join(' · ')}`;
}

// The "who is live" pill shows when several profiles are live, or one that isn't the one on screen.
export function showLiveSummary(profiles, currentId) {
  const live = profiles.filter((p) => p.status === 'live');
  return live.length >= 2 || (live.length === 1 && live[0].id !== currentId);
}

// 75 → "01:15", 3725 → "1:02:05".
export function formatDuration(totalSec) {
  const s = Number.isFinite(totalSec) && totalSec > 0 ? Math.floor(totalSec) : 0;
  const two = (n) => String(n).padStart(2, '0');
  const hours = Math.floor(s / 3600);
  return hours > 0 ? `${hours}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}` : `${two(Math.floor(s / 60))}:${two(s % 60)}`;
}

// Pairing requests that haven't expired, and the banner's words for them ('' when none).
export const pendingPairings = (pairings, now) => pairings.filter((p) => { const t = Date.parse(p.expiresAt); return Number.isNaN(t) || t > now; });
export function pairingText(pending, brand) {
  if (!pending.length) return '';
  return pending.length === 1 ? `${pending[0].appName || 'An app'} wants to connect to ${brand} (code ${pending[0].code}).` : `${pending.length} apps want to connect to ${brand}.`;
}

// "v0.1.0" and "build d6b0c9e (Oct 17, 01:30)" (or "dev build"), as Relay's footer says them.
export function versionLabel(v) {
  const date = v.buildDate ? new Date(v.buildDate) : null;
  const when = date && Number.isFinite(date.getTime()) ? date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : null;
  return { version: `v${v.version}`, build: v.commit ? `build ${v.commit}${when ? ` (${when})` : ''}` : 'dev build' };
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

// ---- the frame this browser remembers ---------------------------------------------------------
// Going between Relay's pages and these is a full page load. So that the frame doesn't vanish on
// each one, the last shell Relay answered with is kept in this browser (localStorage, this origin
// only) and drawn before the first request; the live answer then takes its place where it differs.
//   BRAND_KEY  the product whose frame is drawn here, "Relay Pro" or "Relay Max": nobody's own, so
//              it stays after a sign-out. Relay's web UI writes it too (relay/web/src/state/frame.ts),
//              so the first page opened here already holds the frame's place. first-paint.js reads
//              it before anything is drawn.
//   FRAME_KEY  { v, id, role, shell }: the shell as readShell() checked it, and whose it is (the
//              session's user and role here). Dropped on a sign-out, when the session turns out to
//              be over or someone else's (app.js), and by Relay's web UI when it signs out.
// What is read back is untrusted like Relay's answer: it goes through readShell() again, and
// anything that doesn't fit is as if nothing were remembered. Nothing in it is secret (the shell
// has no token: relay/shared/shell.ts). Only under a path (Relay Pro serves the Studio at
// /studio/): at "/", the Studio's own port, nothing is read and nothing is written.
export const BRAND_KEY = 'relaypro.brand';
export const FRAME_KEY = 'skp.pro.frame';
export const FRAME_VERSION = 1;
export const BRANDS = ['Relay Pro', 'Relay Max'];
// Relay Max's header is one row: its five items stand in the top bar (styles.css, "Relay Max: one
// row"). The frame with nobody's menu in it yet knows only the product's name.
export const oneRow = (shell) => (shell?.nav ? shell.edition === 'max' : shell?.brand === 'Relay Max');
const underPath = (pathname) => String(pathname || '/').replace(/\/[^/]*$/, '') !== '';

// The remembered frame as stored (a string), checked: { id, role, shell } or undefined.
export function readKept(raw) {
  if (typeof raw !== 'string' || raw.length > 20000) return undefined;
  let kept;
  try { kept = JSON.parse(raw); } catch { return undefined; }
  if (!kept || typeof kept !== 'object' || Array.isArray(kept) || kept.v !== FRAME_VERSION) return undefined;
  const id = typeof kept.id === 'string' && /^[\w.-]{1,80}$/.test(kept.id) ? kept.id : undefined;
  const role = typeof kept.role === 'string' && /^[a-z]{1,20}$/.test(kept.role) ? kept.role : undefined;
  const shell = readShell(kept.shell);
  return id && role && shell ? { id, role, shell } : undefined;
}

// recall(): what this browser remembers of Relay Pro's frame at this address: { brand } (the
// product only: the frame's place and its name), { brand, who: { id, role }, shell } (the last
// person's frame too), or undefined (nothing, the Studio's own port, storage that can't be read).
export function recall({ storage = browserStorage(), pathname = location.pathname } = {}) {
  if (!underPath(pathname)) return undefined;
  let brand;
  let raw;
  try {
    brand = storage?.getItem(BRAND_KEY);
    raw = storage?.getItem(FRAME_KEY);
  } catch {
    return undefined;
  }
  if (!BRANDS.includes(brand)) return undefined;
  const kept = readKept(raw);
  // A frame of the other product (the server was changed over): the product is what Relay's own
  // pages last said, and that person's frame is not drawn under another name.
  return kept && kept.shell.brand === brand ? { brand, who: { id: kept.id, role: kept.role }, shell: kept.shell } : { brand };
}

// remember(shell, who): Relay's answer, as checked, for the next page load; who: { id, role }, the
// session it was answered for.
export function remember(shell, who, { storage = browserStorage(), pathname = location.pathname } = {}) {
  if (!underPath(pathname) || !shell || typeof who?.id !== 'string' || typeof who.role !== 'string') return;
  try {
    storage?.setItem(FRAME_KEY, JSON.stringify({ v: FRAME_VERSION, id: who.id, role: who.role, shell }));
    if (BRANDS.includes(shell.brand)) storage?.setItem(BRAND_KEY, shell.brand);
  } catch { /* blocked or full storage: the frame is drawn when Relay answers, as on a first visit */ }
}

// forget(): the remembered person's frame, gone (a sign-out, a session that ended, someone else's
// session); product: true, the product too (this address turned out not to be Relay Pro's).
export function forget({ product = false, storage = browserStorage() } = {}) {
  try {
    storage?.removeItem(FRAME_KEY);
    if (product) storage?.removeItem(BRAND_KEY);
  } catch { /* blocked storage: nothing was remembered */ }
}

// Whether two shells, both checked, draw the same frame.
export const sameShell = (a, b) => Boolean(a && b) && JSON.stringify(a) === JSON.stringify(b);

// An item's page in this app: "/live" for "/studio/#/live" when this page is "/studio/"; undefined
// for a page of Relay's (a full page load).
export function routeOf(href, pathname) {
  const at = href.indexOf('#');
  if (at < 0 || href.slice(0, at) !== pathname) return undefined;
  const route = href.slice(at + 1).split('?')[0];
  return /^\/[^/]/.test(route) ? route : undefined;
}

// A link to a page of this app is a link inside it ("#/live"), so the router's "Leave without
// saving?" and the browser's Back work as for every other link here; one to a page of Relay's stays.
export function hrefIn(href, pathname) {
  const route = routeOf(href, pathname);
  return route ? `#${route}` : href;
}

// Relay Max: the item (of the menu, the Library's tabs or Settings' sections) of the page at
// `address` ("/studio/#/overlays/takeover"): its own, or the one whose `covers` name it. As
// relay/shared/shell.ts shellCurrent, which Relay's own pages use.
export function currentOf(items, address) {
  const within = (place) => address === place || address.startsWith(`${place}/`);
  return items.find((item) => within(item.href)) ?? items.find((item) => item.covers?.some(within));
}

// Which item the page at `route` ("/overlays/takeover") belongs to: the item of that page or of the
// section it is in; the Studio's own Settings and Connections pages, which are no items, are under
// Relay's Settings (`settings`: Relay's Settings page links to them). Relay Max's items say
// themselves what is under them.
export function currentItem(nav, route, pathname) {
  if (nav.some((item) => item.covers)) return currentOf(nav, `${pathname}#${route}`)?.id;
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
  const failed = () => new Error(`${productName()} could not sign you out. Check the connection and try again.`);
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
// d: a path, or several; size: its width and height (20 as Relay's own default).
export function icon(d, size = 20, className) {
  const svg = document.createElementNS(SVG, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' })) svg.setAttribute(k, String(v));
  if (className) svg.setAttribute('class', className);
  for (const one of [d].flat()) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', one);
    svg.append(path);
  }
  return svg;
}
const MENU_ICON = 'M4 7h16M4 12h16M4 17h16';
const CLOSE_ICON = 'M18 6 6 18M6 6l12 12';
const CHEVRON_ICON = 'm6 9 6 6 6-6';
const CHECK_ICON = 'm5 12.5 4.5 4.5L19 7.5';
const FLASK_ICON = 'M9 3h6M10 3v6.5L4.6 18.4A1.7 1.7 0 0 0 6 21h12a1.7 1.7 0 0 0 1.4-2.6L14 9.5V3M7.5 15h9';
const LAYERS_ICON = ['m12 3 9 5-9 5-9-5 9-5Z', 'm3 13 9 5 9-5'];
const PLUG_ICON = 'M9 2v5M15 2v5M6 7h12v4a6 6 0 0 1-12 0V7ZM12 17v5';

// Relay's status dot (StatusDot) and a profile's colour dot (ProfileDot): decorative.
const statusDot = (tone, pulse, more = '') => h(`span.pro-dot.pro-tone-${tone}${pulse ? '.pro-dot-pulse' : ''}${more}`, { 'aria-hidden': 'true' });
function profileDot(profile) {
  const dot = h('span.pro-profile-dot', { 'aria-hidden': 'true' });
  if (profile?.color) dot.style.setProperty('background', profile.color); // the CSSOM: the page's CSP has no inline styles
  else dot.classList.add('is-empty');
  return dot;
}

// The browser's storage, or nothing where it is blocked.
function browserStorage() {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

const roleLabel = (role) => (role === 'admin' ? 'Administrator' : 'Operator');

// header(shell, { onLogout }): Relay Pro's header, as elements and what the app does with them:
//   el            the <header>
//   banners       what Relay shows over every page (a pairing request waiting), to go after el
//   footer        Relay's bottom line (the product, its version and build), to go after the page;
//                 undefined when the shell names no build
//   mark(route)   marks the item of the page shown (aria-current="page")
//   close()       closes the phone's menu, the account menu and the profile menu
//   stop()        takes its listeners off the document and stops asking Relay (before the
//                 elements are dropped)
//   setStatus(status)  draws the live parts from a status (readStatus), or as not reachable
//                 (undefined): what the header does itself every live.everyMs
//   live()        what it last drew the live parts from ({ status, reachable }), for the header
//                 that takes its place (`from`): nothing says "Connecting…" a second time
// onLogout(button) is the app's: it asks about edits not saved, signs out, leaves.
// watch: false draws the live parts without asking Relay (a test hands them in with setStatus).
// from: the live() of the header this one replaces.
export function header(shell, { onLogout, pathname = location.pathname, storage = browserStorage(), watch = true, from } = {}) {
  const { brand, user, nav, account = [], logout, live, version } = shell;
  const hrefOf = (href) => hrefIn(href, pathname);
  // The Library is its first tab, and Settings, for someone who is not an admin, their
  // first section. Where that is a page of this app the link goes straight to it: Relay's page at
  // the item's own address would only send the browser back here.
  const landing = (item) => {
    if (!item.covers) return item.href;
    const first = item.id === 'library' ? shell.files?.[0] : item.id === 'settings' && user.role !== 'admin' ? shell.settings?.[0] : undefined;
    return first && routeOf(first.href, pathname) ? first.href : item.href;
  };
  const links = nav.map((item) => ({ id: item.id, el: h('a.pro-nav-link', { href: hrefOf(landing(item)), dataset: { proItem: item.id } }, item.label) }));

  // ---- the menu: a row under the top bar (in Relay Max a part of the bar), a drop-down behind the
  // menu button on a small screen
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
    profile ? h('a.pro-menu-item', { href: profile.href, role: 'menuitem' }, 'Account & security') : null,
    // More of Relay's for this person (the Studio's own Settings and Connections, for someone
    // with no Settings page; in Relay Max "Account & security", which its menu has no item for): a
    // page of this app closes the menu as it goes.
    account.map((item) => h('a.pro-menu-item', { href: hrefOf(item.href), role: 'menuitem', dataset: { proAccount: item.id }, onclick: () => setMenu(false) }, item.label)),
    logoutItem);
  const userMenu = h('div.pro-user-menu', button, menu);
  function setMenu(open) {
    if (open) setProfiles(false);
    menu.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
  }
  button.addEventListener('click', () => setMenu(menu.hidden));

  // ---- the live side (GET /api/pro/status): the profile switcher, who is live, test mode, the
  // stream's status. Drawn only when the shell says where to ask.
  // state: what Relay last said (status), whether it answers now, the profile chosen here.
  const state = { status: live ? from?.status : undefined, reachable: Boolean(live && from?.status && from.reachable), chosen: undefined };
  const stored = () => {
    if (state.chosen) return state.chosen;
    try { return (live?.profileKey && storage?.getItem(live.profileKey)) || undefined; } catch { return undefined; }
  };
  const pButton = h('button.pro-profile-button', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false' });
  const pMenu = h('div.pro-menu.pro-profile-menu', { role: 'menu', 'aria-label': 'Streaming profiles', hidden: true });
  const switcher = live ? h('div.pro-profile-switcher', pButton, pMenu) : null;
  let pills = []; // the indicators shown now: items of the top bar, before the account menu
  function setProfiles(open) {
    if (!switcher) return;
    if (open) setMenu(false);
    pMenu.hidden = !open;
    pButton.setAttribute('aria-expanded', String(open));
    // The current profile first under the arrow keys, as in Relay.
    if (open) (pMenu.querySelector('[aria-checked="true"]') ?? pMenu.querySelector('[role^="menuitem"]'))?.focus();
  }
  pButton.addEventListener('click', () => setProfiles(pMenu.hidden));
  pMenu.addEventListener('keydown', (e) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const items = [...pMenu.querySelectorAll('[role^="menuitem"]')];
    if (!items.length) return;
    e.preventDefault();
    const at = items.indexOf(document.activeElement);
    let next = 0;
    if (e.key === 'End') next = items.length - 1;
    else if (e.key === 'ArrowDown') next = at === -1 ? 0 : (at + 1) % items.length;
    else if (e.key === 'ArrowUp') next = at <= 0 ? items.length - 1 : at - 1;
    items[next].focus();
  });
  // Another profile chosen here: remembered where Relay's web UI reads it, so its pages open on it.
  function choose(id) {
    state.chosen = id;
    try { if (live.profileKey) storage?.setItem(live.profileKey, id); } catch { /* blocked storage: for this page only */ }
    draw();
  }

  const banner = h('div.pro-pairing-banner', { role: 'status', hidden: true });
  const banners = h('div.pro-banners', { hidden: true }, banner);
  let ticking;
  function draw() {
    if (!live) return;
    const profiles = state.status?.profiles;
    const list = profiles || [];
    const currentId = currentProfileId(list, stored());
    const current = list.find((p) => p.id === currentId);
    const name = current?.name ?? (currentId === DEFAULT_PROFILE ? 'Main' : 'Profile');
    const liveText = liveProfilesText(list);
    // The pages are of this profile too (profile.js), once Relay has said which there are.
    if (current) setProfileOnScreen({ id: current.id, name: current.name, color: current.color, known: list.map((p) => p.id) });
    const open = !pMenu.hidden;
    const focused = open ? document.activeElement?.dataset?.proProfile : undefined;

    // The switcher's button: "● DPRTMNT ▾", a live dot when another profile is on air.
    pButton.setAttribute('aria-label', `Streaming profile: ${name}${liveText ? `. ${liveText}` : ''}. Switch profile`);
    pButton.setAttribute('title', [`Streaming profile: ${name}`, liveText].filter(Boolean).join(' — '));
    mount(pButton, profileDot(current), h('span.pro-profile-button-name.pro-truncate', name),
      list.some((p) => p.status === 'live' && p.id !== currentId) ? statusDot('live', true, '.pro-profile-button-live') : null,
      icon(CHEVRON_ICON, 14, 'pro-profile-button-chevron'));
    // Its menu: every profile with its status; "Manage profiles" for an admin.
    mount(pMenu,
      h('div.pro-menu-header', h('div.pro-small.pro-muted', 'Streaming profile'), liveText ? h('div.pro-profile-menu-live', liveText) : null),
      profiles
        ? list.map((p) => {
          const ui = STATUS[p.status];
          const selected = p.id === currentId;
          return h('button.pro-menu-item.pro-profile-menu-item', {
            type: 'button', role: 'menuitemradio', 'aria-checked': String(selected), class: selected ? 'is-current' : '', dataset: { proProfile: p.id },
            'aria-label': `${p.name}${p.status !== 'offline' ? ` (${ui.label.toLowerCase()})` : ''}${p.testMode ? ', test mode' : ''}`,
            onclick: () => { setProfiles(false); pButton.focus(); if (!selected) choose(p.id); },
          },
          profileDot(p), h('span.pro-profile-menu-name.pro-truncate', p.name),
          p.testMode ? h('span.pro-profile-menu-test', { title: 'Test mode' }, icon(FLASK_ICON, 14), h('span.pro-sr-only', 'test mode')) : null,
          p.status !== 'offline' ? h(`span.pro-profile-menu-status.pro-tone-${ui.tone}`, statusDot(ui.tone, ui.pulse), ui.label) : null,
          h('span.pro-profile-menu-check', selected ? icon(CHECK_ICON, 16) : null));
        })
        : h('div.pro-menu-note.pro-muted.pro-small', 'Loading profiles…'),
      live.profiles ? h('a.pro-menu-item.pro-profile-menu-manage', { href: live.profiles, role: 'menuitem' }, icon(LAYERS_ICON, 16), 'Manage profiles') : null);
    if (focused) pMenu.querySelector(`[data-pro-profile="${CSS.escape(focused)}"]`)?.focus(); // redrawn under the keyboard

    // The current profile's colour underlines the header.
    el.classList.toggle('has-profile-color', Boolean(current?.color));
    if (current?.color) el.style.setProperty('--pro-profile-color', current.color);
    else el.style.removeProperty('--pro-profile-color');

    // Who is live, when it isn't (only) the profile on screen; test mode; the stream's status.
    const parts = [];
    if (showLiveSummary(list, currentId)) {
      const count = list.filter((p) => p.status === 'live').length;
      const inside = [statusDot('live', true), h('span.pro-live-summary-short', String(count), h('span.pro-live-summary-word', ' live')), h('span.pro-live-summary-long.pro-truncate', liveText)];
      parts.push(live.profiles
        ? h('a.pro-live-pill.is-live.pro-live-summary', { href: live.profiles, title: liveText, 'aria-label': liveText }, inside)
        : h('span.pro-live-pill.is-live.pro-live-summary', { title: liveText, role: 'status', 'aria-label': liveText }, inside));
    }
    if (current?.testMode) {
      parts.push(h('a.pro-live-pill.is-test', { href: live.home, title: 'Test mode is on: streams are private where the platform allows it; platforms without a test mode are skipped.', 'aria-label': 'Test mode is on' },
        icon(FLASK_ICON, 14), h('span', 'TEST', h('span.pro-test-pill-long', ' MODE'))));
    }
    // Relay Max: how video is, as on Relay's own pages (relay/web/src/components/VideoChip.tsx). Not
    // while Relay doesn't answer: the pill beside it says so, and an old word is not the present.
    const video = state.reachable ? state.status?.video : undefined;
    if (video) {
      const said = `Video: ${video.label}`;
      const cls = [video.quiet && 'is-quiet', video.tone === 'danger' && 'is-danger', video.tone === 'warn' && 'is-warn'].filter(Boolean).join(' ');
      const inside = [statusDot(video.tone, video.pulse), h('span.pro-video-name', 'Video'), h('span.pro-video-state', video.label)];
      parts.push(video.href
        ? h('a.pro-live-pill.pro-video-chip', { href: video.href, class: cls, title: `${said}. Open Health and logs`, 'aria-label': said, dataset: { proVideo: '' } }, inside)
        : h('span.pro-live-pill.pro-video-chip', { class: cls, title: said, role: 'status', 'aria-label': said, dataset: { proVideo: '' } }, inside));
    }
    const on = state.reachable && current?.status === 'live';
    if (!state.reachable) {
      parts.push(h('span.pro-live-pill.is-warn', { title: 'Live updates from the server are unavailable', role: 'status', dataset: { proStatus: '' } },
        statusDot('warn', true), state.status ? 'Reconnecting…' : 'Connecting…'));
    } else {
      const ui = STATUS[current?.status ?? 'offline'];
      const whose = current ? ` (${current.name})` : '';
      parts.push(h('a.pro-live-pill', { href: live.home, class: on ? 'is-live' : '', title: `Stream status${whose}`, 'aria-label': `Stream status${whose}: ${ui.label}`, dataset: { proStatus: '' } },
        statusDot(ui.tone, ui.pulse), ui.label,
        on ? h('span.pro-live-elapsed', { dataset: { proElapsed: current.startedAt || '' } }) : null));
    }
    for (const pill of pills) pill.remove();
    pills = parts;
    userMenu.before(...pills);
    tick();
    // The timer runs only while there is one to show.
    if (on && !ticking) ticking = setInterval(tick, 1000);
    else if (!on && ticking) { clearInterval(ticking); ticking = undefined; }

    // A pairing request waiting for an admin, over every page as in Relay.
    const pending = live.pairings ? pendingPairings(state.status?.pairings || [], Date.now()) : [];
    banners.hidden = banner.hidden = !pending.length;
    if (pending.length) {
      const review = pending.length === 1 ? `${live.pairings}${live.pairings.includes('?') ? '&' : '?'}pair=${encodeURIComponent(pending[0].id)}` : live.pairings;
      mount(banner, icon(PLUG_ICON, 18), h('span.pro-pairing-banner-text', pairingText(pending, brand)), h('a.pro-btn.pro-btn-primary', { href: review }, 'Review'));
    } else {
      mount(banner);
    }
  }
  function tick() {
    const elapsed = el.querySelector('[data-pro-elapsed]');
    if (!elapsed) return;
    const since = Date.parse(elapsed.dataset.proElapsed);
    elapsed.textContent = formatDuration(Number.isNaN(since) ? 0 : Math.max(0, (Date.now() - since) / 1000));
  }
  function setStatus(status) {
    state.reachable = Boolean(status);
    if (status) state.status = status;
    draw();
  }

  const el = h('header.pro-topbar', { dataset: { proShell: '' } },
    h('div.pro-topbar-inner',
      toggle,
      h('a.pro-brand', { href: HOME, 'aria-label': `${brand} home` },
        h('img', { src: ICON, alt: '', width: 26, height: 26 }),
        h('span.pro-brand-text', brand)),
      oneRow(shell) ? navEl : null,
      switcher,
      h('div.pro-spacer'),
      userMenu),
    oneRow(shell) ? null : navEl);
  draw();

  // ---- the footer: "Relay Pro v0.2.120 · build d6b0c9e (Dec 10, 21:00) · API 1.22"
  let footer;
  if (version) {
    const label = versionLabel(version);
    footer = h('footer.pro-app-footer.pro-muted.pro-small', { dataset: { proFooter: '' } },
      `${brand} ${label.version} · `,
      version.commit ? h('a', { href: `${shell.edition === 'max' ? MAX_REPO_URL : REPO_URL}/commit/${version.commit}`, target: '_blank', rel: 'noreferrer' }, label.build) : label.build,
      version.apiRevision ? ` · API ${version.apiRevision}` : '');
  }

  // ---- asking Relay: now, every live.everyMs while the tab shows, and when it shows again
  let stopped = false;
  let timer;
  let asking = false;
  async function ask() {
    clearTimeout(timer);
    if (stopped || asking) return;
    if (document.visibilityState !== 'hidden') {
      asking = true;
      const out = await fetchStatus(live.path);
      asking = false;
      if (stopped) return;
      // Signed out of Relay: the page's own next request finds out and goes to its sign-in. This
      // person's frame is not the next one's to see: no longer remembered.
      if (out?.signedOut) forget({ storage });
      else setStatus(out?.status);
    }
    timer = setTimeout(ask, live.everyMs);
  }
  const onVisible = () => { if (document.visibilityState !== 'hidden') ask(); };
  // The profile chosen on a page of Relay's in another tab.
  const onStorage = (e) => { if (e.key === live?.profileKey) { state.chosen = undefined; draw(); } };
  if (live && watch) {
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('storage', onStorage);
    ask();
  }

  // A press outside a menu closes it; Escape closes whichever is open, the focus back on its
  // button.
  const onDown = (e) => {
    if (!menu.hidden && !userMenu.contains(e.target)) setMenu(false);
    if (!pMenu.hidden && !switcher.contains(e.target)) setProfiles(false);
    if (navEl.classList.contains('is-open') && !navEl.contains(e.target) && !toggle.contains(e.target)) setNav(false);
  };
  // The small-screen menu lies over the page: the focus leaving the header closes it, so nothing
  // behind it has the focus unseen.
  const onFocus = (e) => { if (navEl.classList.contains('is-open') && !el.contains(e.target)) setNav(false); };
  const onKey = (e) => {
    if (e.key !== 'Escape') return;
    if (!menu.hidden) {
      setMenu(false);
      button.focus();
    } else if (!pMenu.hidden) {
      setProfiles(false);
      pButton.focus();
    } else if (navEl.classList.contains('is-open')) {
      setNav(false);
      toggle.focus();
    }
  };
  document.addEventListener('pointerdown', onDown);
  document.addEventListener('keydown', onKey);
  document.addEventListener('focusin', onFocus);

  const close = () => {
    setNav(false);
    setMenu(false);
    setProfiles(false);
  };
  return {
    el,
    banners,
    footer,
    close,
    setStatus,
    live: () => ({ status: state.status, reachable: state.reachable }),
    mark(route) {
      const current = currentItem(nav, route, pathname);
      for (const l of links) {
        if (l.id === current) l.el.setAttribute('aria-current', 'page');
        else l.el.removeAttribute('aria-current');
      }
    },
    stop() {
      stopped = true;
      setProfileOnScreen(undefined);
      clearTimeout(timer);
      clearInterval(ticking);
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('storage', onStorage);
    },
  };
}

// bareHeader(brand): the frame before Relay has said whose it is (this browser remembers the
// product, not a person: recall()): the top bar with the product's name and the menu's row with
// nothing in it yet, marked busy, as Relay's own web UI draws its menu on a first visit. The same
// height as the header that takes its place, so nothing moves when it does. It has header()'s
// parts, and none of what a person can use.
export function bareHeader(brand) {
  const navEl = h('nav.pro-nav', { 'aria-label': 'Main', 'aria-busy': 'true' }, h('div.pro-nav-inner'));
  const el = h('header.pro-topbar', { dataset: { proFrame: 'bare' } },
    h('div.pro-topbar-inner',
      h('button.pro-icon-btn.pro-nav-toggle', { type: 'button', 'aria-label': 'Open menu', 'aria-expanded': 'false', disabled: true }, icon(MENU_ICON)),
      h('a.pro-brand', { href: HOME, 'aria-label': `${brand} home` },
        h('img', { src: ICON, alt: '', width: 26, height: 26 }),
        h('span.pro-brand-text', brand)),
      oneRow({ brand }) ? navEl : null,
      h('div.pro-spacer')),
    oneRow({ brand }) ? null : navEl);
  return { el, banners: h('div.pro-banners', { hidden: true }), footer: undefined, close() {}, setStatus() {}, live: () => undefined, mark() {}, stop() {} };
}
