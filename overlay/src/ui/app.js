// The admin UI's shell (08): who is signed in, the look they chose, the navigation, and a hash
// router that hands each page its view. Pages live in pages/; each exports one function per
// route, render(view, ctx), which may return a cleanup function (or a promise of one). A page with
// edits not saved yet says so (ctx.guardLeave), and leaving it asks first.
import * as api from './api.js';
import { confirm, empty, h, holdsFocus, mount, pageHead, q, toast } from './dom.js';
import { setRelayPro } from './names.js';
import { setSwitcher } from './switcher.js';
import * as pro from './pro-shell.js';
import { framePage, sectionsAt } from './sections.js';

// Relay's menu says what is under each item: the Library's tabs and Settings' sections are beside
// the page then (sections.js), in Relay Pro as in Relay Max. An older Relay's menu says none of it.
const inSections = (shell) => Boolean(shell?.nav?.some((item) => item.covers));

const ROUTES = [
  { path: '/login', page: 'auth', fn: 'login', open: true, title: 'Sign in' },
  { path: '/setup', page: 'auth', fn: 'setup', open: true, title: 'Set up' },
  { path: '/live', page: 'live', fn: 'live', title: 'Live' },
  { path: '/overlays', page: 'overlays', fn: 'list', title: 'Overlays' },
  { path: '/overlays/:slug', page: 'overlays', fn: 'detail', title: 'Overlay' },
  { path: '/templates', page: 'templates', fn: 'list', title: 'Templates' },
  { path: '/templates/:id', page: 'templates', fn: 'detail', title: 'Template' },
  { path: '/shows', page: 'shows', fn: 'list', title: 'Shows' },
  { path: '/shows/djs', page: 'djs', fn: 'list', title: 'Saved DJs' }, // before /shows/:id: a show's id is show_…
  { path: '/shows/:id', page: 'shows', fn: 'detail', title: 'Show' },
  { path: '/connections', page: 'connections', fn: 'list', title: 'Connections' },
  { path: '/connections/new/:connector', page: 'connections', fn: 'create', title: 'New connection' },
  { path: '/connections/:id', page: 'connections', fn: 'detail', title: 'Connection' },
  { path: '/media', page: 'media', fn: 'list', title: 'Media' },
  { path: '/settings', page: 'settings', fn: 'settings', title: 'Settings' },
  { path: '/settings/:tab', page: 'settings', fn: 'settings', title: 'Settings' },
];

// guards: the page's ctx.guardLeave functions; asking: the "Leave without saving?" open now;
// place: where the page shown is in the tab's history (placeOf); pushing: the address the app is
// moving to with a new entry; undoing: a move away from unsaved edits being undone (undo()).
// shell: Relay Pro's shell when the header shown is Relay Pro's (loadShell), for the user shellFor;
// header: that header. bare: the header is the frame alone, nobody's menu in it yet. early: the
// frame was drawn from what this browser remembers and the session hasn't answered yet (start());
// kept: whose the remembered frame is ({ id, role }). confirmed: the shell is one Relay answered
// with since this page loaded, not only remembered. shellRead: Relay has been asked once.
const state = { session: undefined, system: {}, shell: undefined, shellFor: undefined, header: undefined, bare: false, early: false, kept: undefined, confirmed: false, shellRead: false, cleanup: undefined, seq: 0, guards: new Set(), asking: undefined, place: 0, pushing: undefined, undoing: undefined };

function match(hashPath) {
  const parts = hashPath.split('/').filter(Boolean);
  for (const route of ROUTES) {
    const want = route.path.split('/').filter(Boolean);
    if (want.length !== parts.length) continue;
    const params = {};
    let ok = true;
    for (let i = 0; i < want.length; i += 1) {
      if (want[i].startsWith(':')) {
        try { params[want[i].slice(1)] = decodeURIComponent(parts[i]); } catch { ok = false; }
      } else if (want[i] !== parts[i]) ok = false;
      if (!ok) break;
    }
    if (ok) return { route, params };
  }
  return undefined;
}

// The page's address in the app, its query too ("/live?show=…&overlay=…", a show's "?tab=lineup"):
// where signing in again comes back to (auth.js takes it only when it is one of ours).
const here = () => location.hash.replace(/^#/, '') || '/';
const routePath = () => here().split('?')[0] || '/';

export function navigate(hash, { replace } = {}) {
  const target = hash.startsWith('#') ? hash : `#${hash}`;
  if (replace) history.replaceState({ i: state.place }, '', target);
  else if (location.hash !== target) {
    state.pushing = target; // a new entry, the app's own (onHashChange)
    location.hash = target;
    return;
  }
  render();
}

// ---- where the page is in the tab's history ---------------------------------------------------
// Each entry the app shows carries its place ({ i } in history.state; a page that changes its
// address with history.replaceState passes history.state on), so a move that changes the address
// is told apart: Back or Forward (an entry with a place, so many entries away) or a new entry (a
// link, ctx.navigate, an address typed: the place after this one, unmarked yet). That is how a
// move away from edits not saved is undone the way it came, and made again the same way: the
// history stays as the browser had it, Back after Cancel still goes back.
const placeOf = (st) => (Number.isInteger(st?.i) ? st.i : undefined);
function mark(i) {
  state.place = i;
  if (placeOf(history.state) !== i) history.replaceState({ ...(history.state || {}), i }, '', location.href);
}

// ---- leaving a page with edits not saved ----------------------------------------------------
// A page says what leaving it now would lose: ctx.guardLeave(() => 'Your changes to the lineup are
// lost…', or '' for nothing). A link, the browser's Back or a page's own move (ctx.navigate) then
// asks "Leave without saving?" first; Cancel stays: the page as it is, its edits, its address and
// the history (Back undone with Forward, a new entry with Back, the page not drawn again); Leave
// makes the move as it was made. Reloading or closing the tab gets the browser's own question.
// One question at a time: a move made while one is open is undone, not asked about again. The
// guards go with the page; a move with { replace: true } (after a rename or a delete) doesn't ask.
function lostWords() {
  for (const fn of state.guards) {
    try {
      const lost = fn();
      if (lost) return String(lost);
    } catch (err) {
      console.warn(err);
    }
  }
  return '';
}

function confirmLeave(consequence) {
  if (!state.asking) state.asking = confirm({ title: 'Leave without saving?', consequence, confirmLabel: 'Leave' }).finally(() => { state.asking = undefined; });
  return state.asking;
}

// Asked before making a move (go()). Agreed to, the page is over (its ctx no longer alive, its
// guards dropped), so nothing it still does asks again, and the move draws the next page.
async function leaveFor(lost, go) {
  const seq = state.seq;
  closeNav();
  if (!(await confirmLeave(lost)) || seq !== state.seq) return;
  state.seq += 1;
  dropGuards();
  endUndo();
  go();
}

// The address changed: Back or Forward, or code that set it. Back on the page's own entry (a move
// undone) draws nothing. Away from edits not saved, the move is undone the way it came and asked
// about, and Leave makes it again: an entry the app showed, by as many entries the other way; a new
// one the app made (ctx.navigate), marked first so Forward finds it, with Back. An entry the app
// never marked (an address typed, one from before this page loaded) has no known way back: its
// address is put back in place, as is one an undo didn't land on (undo()).
function onHashChange(e) {
  const at = placeOf(history.state);
  const pushed = at === undefined && state.pushing === location.hash;
  state.pushing = undefined;
  const undoing = state.undoing;
  if (at === state.place) {
    endUndo();
    return;
  }
  if (undoing) {
    endUndo();
    history.replaceState({ i: state.place }, '', undoing.url);
    return;
  }
  const lost = !state.asking && lostWords();
  if (!state.asking && !lost) {
    mark(at ?? state.place + 1);
    render();
    return;
  }
  const target = location.hash;
  let redo;
  if (at !== undefined) {
    const by = at - state.place;
    undo(by, e.oldURL);
    redo = () => history.go(by);
  } else if (pushed) {
    history.replaceState({ ...(history.state || {}), i: state.place + 1 }, '', location.href);
    undo(1, e.oldURL);
    redo = () => history.go(1);
  } else {
    history.replaceState({ i: state.place }, '', e.oldURL);
    redo = () => { location.hash = target; };
  }
  if (lost) leaveFor(lost, redo);
}

// Goes back to the page's own entry, `by` entries the other way. Landing elsewhere, or nowhere
// within a second, its address (url) is put back in place instead.
function undo(by, url) {
  endUndo();
  const timer = setTimeout(() => {
    endUndo();
    if (placeOf(history.state) !== state.place) history.replaceState({ i: state.place }, '', url);
  }, 1000);
  state.undoing = { url, timer };
  history.go(-by);
}
function endUndo() {
  clearTimeout(state.undoing?.timer);
  state.undoing = undefined;
}

// A link inside the app: asked before the address changes, so a move not made leaves nothing in
// the history (a new tab, with a modifier key, isn't a move).
function onLinkClick(e) {
  const a = e.target.closest?.('a[href^="#/"]');
  if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || (a.target && a.target !== '_self')) return;
  const target = a.getAttribute('href');
  const lost = target !== location.hash && lostWords();
  if (!lost) return;
  e.preventDefault();
  if (!state.asking) leaveFor(lost, () => { if (location.hash === target) render(); else location.hash = target; });
}

// The browser's own question, on a reload or closing the tab. Listened for only while a page has
// guards: some browsers keep a page that listens out of their Back cache.
function onUnload(e) {
  if (!lostWords()) return;
  e.preventDefault();
  e.returnValue = true; // older Chrome and Safari ask only when it is set
}
function syncUnload() {
  if (state.guards.size) window.addEventListener('beforeunload', onUnload);
  else window.removeEventListener('beforeunload', onUnload);
}
function dropGuards() {
  state.guards.clear();
  syncUnload();
}

// The look a user chose (08 §8.6): theme, accent and density, as tokens on <html>. Under Relay
// Pro's header the colours are Relay Pro's, as in that header and on every page of Relay's: the
// theme follows the system (styles.css) and an accent chosen here is not applied.
let lookPrefs = {};
export function applyPreferences(prefs = {}) {
  lookPrefs = prefs || {};
  const root = document.documentElement;
  if (prefs.theme === 'light' || prefs.theme === 'dark') root.dataset.theme = prefs.theme;
  else delete root.dataset.theme;
  if (prefs.density === 'compact') root.dataset.density = 'compact';
  else delete root.dataset.density;
  // styles.css: --accent-fg is the label on an accent fill; data-accent has the theme derive the
  // accent's hover, soft fill and text colour from the user's own.
  if (!state.shell && prefs.accent && /^#[0-9a-f]{6}$/i.test(prefs.accent)) {
    root.style.setProperty('--accent', prefs.accent);
    root.style.setProperty('--accent-fg', readableOn(prefs.accent));
    root.dataset.accent = 'own';
  } else {
    root.style.removeProperty('--accent');
    root.style.removeProperty('--accent-fg');
    delete root.dataset.accent;
  }
}

// Black or white text, whichever reads better on a colour (WCAG relative luminance).
function readableOn(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return (lum + 0.05) / 0.05 > 1.05 / (lum + 0.05) ? '#000000' : '#ffffff';
}

// The installation's name and logo (08 §8.6), in the header and the tab title.
export function applySystem(system = {}) {
  state.system = system;
  const name = system.name || 'CTD Overlay';
  const nameEl = q('[data-brand-name]');
  if (nameEl) nameEl.textContent = name;
  const brand = q('[data-brand]');
  const mark = brand?.querySelector('.brand-mark, .brand-logo');
  if (brand && mark) {
    const next = system.logo ? h('img.brand-logo', { src: system.logo, alt: '' }) : h('span.brand-mark', { 'aria-hidden': 'true' });
    mark.replaceWith(next);
  }
}

// The product's name, in the tab's title: Relay Pro's under its header, else the installation's.
const productName = () => state.shell?.brand || state.system.name || 'CTD Overlay';

// ---- Relay Pro's header (pro-shell.js) -------------------------------------------------------
// Signed in through Relay Pro (managed mode), the header is Relay Pro's: its name, its menu for
// this person, its account menu. Read again whenever the session is (a role changed in Relay
// changes the menu). When Relay can't be asked (Overlay on its own port, the owner's break-glass
// sign-in) or doesn't answer with one, the admin UI's own header stays; a later read that fails
// keeps the header the same person already has. Outside managed mode nothing is asked and nothing
// changes.
//
// Coming from a page of Relay's is a page load, so the frame is also drawn before any of that is
// known, from what this browser remembers (start()): the last person's header, or the frame alone
// with the product's name. The session's answer then says whether it is theirs (sessionAnswered),
// and Relay's answer takes its place only where it differs (loadShell). A remembered frame is
// only that: when Relay doesn't answer with a shell on this page load, the admin UI's own header
// is the one, as it is without anything remembered, and what was remembered is dropped.
const throughRelay = (session) => session?.managed === true && session.via === 'relay';

// Puts Relay Pro's frame in the page for a shell, or takes it away (undefined): the header, what
// it shows over every page, the page, its bottom line; the tab's icon, Relay's faces and the
// pages' own words go with it. bare: the frame alone, for a shell that is only a product's name.
// One step, nothing drawn in between: the header that goes hands the one that comes what it knows
// of the live side.
function setShell(shell, { bare = false } = {}) {
  const from = state.header?.live();
  state.header?.stop();
  for (const part of headerParts()) part.remove();
  state.shell = shell;
  state.bare = Boolean(shell) && bare;
  state.header = shell ? (bare ? pro.bareHeader(shell.brand) : pro.header(shell, { onLogout: logOutOfRelay, from })) : undefined;
  if (state.header) {
    // Relay's page frame: the header, what it shows over every page, the page, its bottom line.
    q('[data-shell]')?.before(state.header.el, state.header.banners);
    if (state.header.footer) q('[data-toasts]')?.before(state.header.footer);
  }
  const root = document.documentElement;
  // styles.css: a control focused under the header stops below it, whichever header it is.
  if (shell) root.dataset.header = 'pro';
  else delete root.dataset.header;
  // styles.css: Relay Max's header is one row, so everything under it starts higher.
  if (pro.oneRow(shell)) root.dataset.edition = 'max';
  else delete root.dataset.edition;
  delete root.dataset.frame; // first-paint.js held the frame's place until here
  useIcons(Boolean(shell));
  setRelayPro(Boolean(shell), shell?.brand, shell?.words); // names.js: the pages' own words name one product
  setSwitcher(shell); // switcher.js: Relay Max's "Add to OBS", when Relay offers it
  applyPreferences(lookPrefs); // the accent goes with the header
  syncSections();
  updateShell();
}

// Relay Max: the sections beside the page shown go with the header too. A page that is still only
// loading gets its place beside them now, so the first paint has the whole frame; one already drawn
// keeps its own element, and the next page is framed as it comes (freshView).
function syncSections() {
  const view = q('[data-view]');
  if (!view) return;
  const framed = view.querySelector(':scope > .sections > .sections-page');
  const at = sectionsAt(state.shell, routePath());
  if (at && (framed || (view.childElementCount === 1 && view.firstElementChild.classList.contains('loading-page')))) framePage(view, at, framed ?? h('div', [...view.childNodes]));
  else if (!at && framed) view.querySelector(':scope > .sections > nav')?.remove();
}

// The session has answered: is the frame drawn from memory this person's? Signed out, or not
// through Relay Pro after all: no frame, and nothing remembered. Someone else, or the same person
// in another role: their menu is not this person's to use, so it goes at once, not when Relay
// answers, and the frame alone stays until then.
function sessionAnswered() {
  if (!state.early) return;
  state.early = false;
  const session = state.session;
  if (!throughRelay(session)) {
    pro.forget({ product: Boolean(session) });
    state.shellFor = undefined;
    setShell(undefined);
  } else if (!state.bare && !(session.user?.id === state.kept?.id && session.role === state.kept?.role)) {
    pro.forget();
    state.shellFor = undefined;
    setShell({ brand: state.shell.brand }, { bare: true });
  }
}

// asked: Relay's answer, already on its way (start()).
async function loadShell(asked) {
  const session = state.session;
  const who = session?.user?.id;
  let shell;
  let live;
  if (throughRelay(session)) {
    live = await (asked ?? pro.fetchShell());
    shell = live ?? (who && who === state.shellFor && state.confirmed ? state.shell : undefined);
  }
  if (session !== state.session) return; // read again meanwhile: that read draws it
  state.shellRead = true;
  state.shellFor = shell ? who : undefined;
  // For the next page load (pro-shell.js): this person's frame, from the first paint. And a frame
  // drawn from memory that Relay didn't confirm is not drawn from memory again.
  if (live && who) pro.remember(live, { id: who, role: session.role });
  else if (state.shell && !state.confirmed) pro.forget({ product: true });
  state.confirmed = Boolean(shell);
  // The header on screen is this one already (drawn from memory, or kept): nothing is drawn again.
  if (shell && !state.bare && pro.sameShell(shell, state.shell)) {
    applyPreferences(lookPrefs);
    return;
  }
  setShell(shell);
}

// The tab's icon goes with the header: Relay Pro's (at its origin's root, like the mark in its
// header) under Relay Pro's, the admin UI's own otherwise. index.html has none, as its title names
// no product: whose page it is isn't known until the header is, and the wrong mark would show in
// the tab until then. The <link> is replaced, not changed: not every browser reads a changed href again.
const OWN_ICONS = { icon: 'ui/icon.svg', 'apple-touch-icon': 'ui/icon-1024.png' };
function useIcons(relayPro) {
  for (const [rel, href] of Object.entries(relayPro ? pro.ICONS : OWN_ICONS)) {
    const link = q(`link[rel="${rel}"]`);
    if (link?.getAttribute('href') === href) continue;
    const next = h('link', { rel, href, ...(href.endsWith('.svg') ? { type: 'image/svg+xml' } : {}) });
    if (link) link.replaceWith(next);
    else document.head.append(next);
  }
}

// The elements of Relay Pro's header that are in the page: the header, its banners, its footer.
const headerParts = () => (state.header ? [state.header.el, state.header.banners, state.header.footer].filter(Boolean) : []);

// "Log out" in Relay Pro's header: out of Relay (which signs the Studio out too), then Relay's
// sign-in page. Edits not saved are asked about first, as for any other way out of the page.
async function logOutOfRelay(button) {
  const logout = state.shell?.logout;
  if (!logout || button?.disabled) return;
  const lost = lostWords();
  if (lost && !(await confirmLeave(lost))) return;
  if (button) button.disabled = true;
  try {
    await pro.signOut(logout);
  } catch (err) {
    if (button) button.disabled = false;
    toast(err);
    return;
  }
  leaveTo(logout.next);
}

// Away from the app, to a page of Relay's (its sign-in), or this page loaded again when none is
// named: signed out, Relay sends a page load of the Studio to its sign-in itself. The session is
// over here first, so nothing it left (edits, an upload queue) asks or goes on.
function leaveTo(address) {
  state.seq += 1;
  dropGuards();
  state.session = null;
  api.endSession();
  pro.forget(); // the frame this browser remembers was theirs
  if (address) location.assign(address);
  else location.reload();
}

// Sent to Relay's sign-in a moment ago, in this tab? Then Relay has the person signed in and sent
// them back, and it is the Studio that refuses them: going there again would go round in circles,
// so the page says the session ended instead. Remembers this time when it wasn't.
function sentToSignIn() {
  const KEY = 'skp.pro.sign-in';
  try {
    if (Date.now() - Number(sessionStorage.getItem(KEY) || 0) < 20000) return true;
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch { /* no storage (a private window): go */ }
  return false;
}

async function loadSession() {
  try {
    const session = await api.get('/api/v1/auth/session');
    state.session = session;
    api.setCsrf(session.csrf, session.user?.id);
    // Through Relay Pro the look goes with its header (the theme chosen here isn't applied under
    // it): until Relay has been asked once, the look waits for loadShell(), so a theme of the
    // user's own doesn't show for the moment before the header does.
    if (throughRelay(session) && !state.shellRead && !state.shell) lookPrefs = session.user?.preferences || {};
    else applyPreferences(session.user?.preferences);
    return session;
  } catch (err) {
    if (err.status === 401) {
      state.session = null;
      return null;
    }
    throw err;
  }
}

// What the page gets. seq is the render it belongs to: once the user has gone elsewhere, a page
// still finishing its requests can't move the address or the tab title from under them.
function context(route, params, seq) {
  const session = state.session;
  const scopes = new Set(session?.scopes || []);
  const alive = () => seq === state.seq;
  return {
    params,
    query: new URLSearchParams(location.hash.split('?')[1] || ''),
    session,
    system: state.system,
    can: (scope) => scopes.has(scope),
    alive,
    navigate: (hash, opts) => { if (alive()) navigate(hash, opts); },
    setTitle: (t) => { if (alive()) document.title = `${t} · ${productName()}`; },
    // Relay Pro's header is the one shown: the installation's own name and logo are not.
    proShell: Boolean(state.shell),
    // Its rows of tabs, for the pages that are one with a page of Relay's: Settings, Media. None
    // where they are beside the page already (sections.js).
    tabsOf: (what) => (inSections(state.shell) ? [] : state.shell?.[what] || []),
    // What Settings calls this section, which is the page's title there.
    sectionName: (id) => (inSections(state.shell) ? state.shell.settings.find((item) => item.id === id)?.label : undefined),
    // Relay Max: the page finds there is nothing at this address, and says so. False anywhere else.
    notFound: (view) => { if (!saysNotFound()) return false; if (alive()) notFound(view); return true; },
    // Edits not saved yet: fn() says what leaving the page now would lose, in words ('' for
    // nothing), and leaving asks first. Returns a function that takes it back; it goes with the page.
    guardLeave: (fn) => {
      if (!alive()) return () => {};
      state.guards.add(fn);
      syncUnload();
      return () => {
        state.guards.delete(fn);
        syncUnload();
      };
    },
    // "Leave without saving?" for a move inside the page (another of its tabs): the router's own
    // question, so a Back pressed while it is open isn't asked about twice. → true to leave.
    confirmLeave,
    applyPreferences,
    applySystem,
    // After a sign-in, a sign-out or a preference change: read the session again and redraw.
    refreshSession: async () => {
      await loadSession();
      await loadShell();
      updateShell();
    },
    // After a deliberate sign-out: forget the session, without the "session ended" error.
    signedOut: () => {
      state.session = null;
      api.endSession();
      pro.forget();
      updateShell();
      navigate('/login', { replace: true });
    },
    signedIn: async (next = '/live') => {
      await loadSession();
      await loadShell();
      await loadSystem();
      updateShell();
      navigate(next, { replace: true });
    },
  };
}

async function loadSystem() {
  try { applySystem(await api.get('/api/v1/system/settings')); } catch { /* the default name will do */ }
}

function updateShell() {
  const path = location.hash.replace(/^#/, '').split('?')[0];
  const shell = q('[data-shell]');
  // One header: Relay Pro's when there is one, else the admin UI's own.
  if (shell) shell.hidden = !state.session || Boolean(state.header);
  if (state.header) {
    // Shown to someone signed in, and before the session has answered when it is drawn from what
    // this browser remembers (start()). styles.css: [data-pro-held] hides a part, whatever it
    // shows of its own accord (a banner only while a pairing request waits).
    const shown = Boolean(state.session) || state.early;
    for (const part of headerParts()) {
      if (shown) delete part.dataset.proHeld;
      else part.dataset.proHeld = '';
    }
    state.header.el.hidden = !shown;
    state.header.mark(path);
  }
  for (const a of document.querySelectorAll('[data-nav] a')) {
    const target = a.getAttribute('href').slice(1);
    if (path === target || path.startsWith(`${target}/`)) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
}

// Each page draws in a <main> of its own. A page left while it was still loading (slow requests)
// draws, when they arrive, into the one it was given, which is out of the document by then: it
// can't cover the page the user went to, nor leave a console there whose buttons no longer work.
// In Relay Max a page of the Library or of Settings draws in an element of its own beside their
// tabs or sections (sections.js), in the same way. → { main, view }: the <main>, and what the page
// draws in (the same element, but for such a page).
function freshView() {
  const old = q('[data-view]');
  if (!old) return {};
  const main = old.cloneNode(false); // id, data-view, tabindex: the skip link and styles still find it
  main.className = 'main';
  // As index.html has it: the words, and under Relay Pro's header its spinner (styles.css).
  const loading = h('p.loading.loading-page', h('span.loading-ring', { 'aria-hidden': 'true' }), h('span.loading-words', 'Loading…'));
  const at = sectionsAt(state.shell, routePath());
  if (at) {
    // From one section to the next the list stays scrolled as it was.
    const top = old.querySelector(':scope > .sections > nav')?.scrollTop ?? 0;
    const view = framePage(main, at, h('div', loading));
    old.replaceWith(main);
    view.previousElementSibling.scrollTop = top;
    return { main, view };
  }
  main.append(loading);
  old.replaceWith(main);
  return { main, view: main };
}

// Relay Max: an address with no page says so, with the way to the Studio, as Relay's own pages do
// (relay/web/src/pages/NotFoundPage.tsx). Relay Pro and the Studio on its own open Live for one, as
// they always did.
const saysNotFound = () => Boolean(state.session && state.shell?.edition === 'max');
function notFound(view) {
  document.title = `Page not found · ${productName()}`;
  mount(view,
    pageHead('Page not found'),
    empty('There is nothing at this address', 'It may have been mistyped, or the link to it is wrong.', h('a.btn.primary', { href: '/' }, 'Open the Studio')));
}

function closeNav() {
  q('[data-nav]')?.classList.remove('open');
  q('[data-menu-toggle]')?.setAttribute('aria-expanded', 'false');
  state.header?.close();
}

async function render() {
  const seq = ++state.seq;
  dropGuards(); // the page left, its edits with it
  const { main, view } = freshView();
  if (!view) return;
  const path = location.hash.replace(/^#/, '').split('?')[0] || '/';
  closeNav();

  try { await state.cleanup?.(); } catch (err) { console.warn(err); }
  state.cleanup = undefined;

  if (state.session === undefined) await loadSession().catch(() => { state.session = null; });
  if (seq !== state.seq) return;

  let found = match(path);
  if (!found && saysNotFound()) {
    updateShell();
    notFound(view);
    window.scrollTo(0, 0);
    main.focus({ preventScroll: true });
    return;
  }
  if (!found) {
    navigate(state.session ? '/live' : '/login', { replace: true });
    return;
  }
  if (!found.route.open && !state.session) {
    let setupNeeded = false;
    try { setupNeeded = (await api.get('/api/v1/setup')).needed; } catch { /* sign in */ }
    navigate(setupNeeded ? '/setup' : `/login?next=${encodeURIComponent(here())}`, { replace: true });
    return;
  }
  if (found.route.open && state.session && found.route.page === 'auth') {
    navigate('/live', { replace: true });
    return;
  }

  updateShell();
  view.classList.toggle('narrow', found.route.page === 'auth');
  const ctx = context(found.route, found.params, seq);
  ctx.setTitle(found.route.title);
  try {
    const mod = await import(`./pages/${found.route.page}.js`);
    if (seq !== state.seq) return;
    view.replaceChildren();
    const cleanup = await mod[found.route.fn](view, ctx);
    if (seq !== state.seq) { try { await cleanup?.(); } catch { /* gone */ } return; }
    state.cleanup = typeof cleanup === 'function' ? cleanup : undefined;
  } catch (err) {
    console.error(err);
    if (seq !== state.seq) return;
    // Through Relay Pro the app's own files need Relay's session too: a page that can't load may
    // be a session that ended. Asking finds out, and a 401 goes to Relay's sign-in (start()).
    if (state.shell) await api.get('/api/v1/auth/session').catch(() => {});
    if (seq !== state.seq) return;
    // H17: a page that fails still leaves the app usable.
    mount(view,
      h('div.card', { role: 'alert' },
        h('h1', 'This page could not load'),
        h('p', err?.message || String(err)),
        h('div.row', h('button.btn.primary', { type: 'button', onclick: () => render() }, 'Try again'), h('a.btn', { href: '#/live' }, 'Go to Live'))));
  }
  // A new page starts at its top, and a screen reader starts reading it (unless it focused a field,
  // or the user already pressed one of its buttons, busy now, before it finished loading).
  window.scrollTo(0, 0);
  if (!holdsFocus(view)) main.focus({ preventScroll: true });
}

function wireShell() {
  // "Skip to content" moves the focus to the page; following its #main would be a route here.
  q('.skip')?.addEventListener('click', (e) => {
    e.preventDefault();
    q('[data-view]')?.focus();
  });
  const toggle = q('[data-menu-toggle]');
  const nav = q('[data-nav]');
  toggle?.addEventListener('click', () => {
    const open = !nav.classList.contains('open');
    nav.classList.toggle('open', open);
    toggle.setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && nav?.classList.contains('open')) {
      nav.classList.remove('open');
      toggle?.setAttribute('aria-expanded', 'false');
      toggle?.focus();
    }
  });
}

async function start() {
  wireShell();
  api.onUnauthenticated(() => {
    if (!state.session) return;
    pro.forget(); // the frame this browser remembers was this session's
    // Under Relay Pro's header the session that ended is Relay's: its sign-in page, and back to
    // this page after it. The admin UI's own sign-in can't sign anyone in to Relay.
    if (state.shell && !sentToSignIn()) {
      leaveTo(pro.signInAddress(state.shell.logout, location.pathname, location.hash));
      return;
    }
    state.session = null;
    updateShell();
    toast('Your session ended. Sign in again.', { kind: 'error' });
    navigate(`/login?next=${encodeURIComponent(here())}`, { replace: true });
  });
  // Someone else signed in in another tab (api.js found it on a change): this tab is theirs now.
  api.onSessionChanged(async (session) => {
    toast(`${session.user?.username || 'Someone else'} signed in on this browser, in another tab: this page shows their account now.`, { kind: 'error' });
    await loadSession().catch(() => { state.session = null; });
    await loadShell();
    await loadSystem();
    updateShell();
    render();
  });
  window.addEventListener('hashchange', onHashChange);
  document.addEventListener('click', onLinkClick);
  // This entry's place: its own after a reload, else the first.
  if (!location.hash || location.hash === '#' || location.hash === '#/') history.replaceState(history.state, '', '#/live');
  mark(placeOf(history.state) ?? 0);

  // Through Relay Pro before, in this browser (pro-shell.js: recall())? Then its frame is drawn now,
  // before anything is asked: the last person's header, or the frame alone under the product's
  // name. app.js is asked for with blocking="render" (index.html), so where the browser knows that,
  // this is in the first paint. And what the page needs is asked for at once, not one after the
  // other: the session, Relay's shell, the installation's settings, the page's own file.
  const kept = pro.recall();
  let asked;
  if (kept) {
    state.early = true;
    state.kept = kept.who;
    state.shellFor = kept.who?.id;
    setShell(kept.shell ?? { brand: kept.brand }, { bare: !kept.shell });
    const found = match(location.hash.replace(/^#/, '').split('?')[0]);
    document.title = found ? `${found.route.title} · ${productName()}` : productName();
    asked = pro.fetchShell();
    if (found && !found.route.open) import(`./pages/${found.route.page}.js`).catch(() => {}); // render() asks again, and says so if it can't be had
  } else {
    delete document.documentElement.dataset.frame; // nothing to draw after all
  }
  const session = loadSession().catch(() => { state.session = null; }).then(sessionAnswered);
  if (kept) {
    await Promise.all([session.then(() => loadShell(asked)), loadSystem()]);
  } else {
    await session;
    await Promise.all([loadShell(), state.session ? loadSystem() : undefined]);
  }
  await render();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
else start();
