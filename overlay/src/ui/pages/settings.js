// Settings (08 §8.1, §8.6; 07): how the admin looks, your account and two-factor, users, API
// tokens, integrations (the GitHub token templates from private repositories are installed with),
// who can reach the platform, the audit log, and what is running. Routes #/settings and
// #/settings/:tab. Each tab loads on its own: one whose request fails shows its error in the tab,
// and the others still work (H17).
//
// Through Relay Pro (through-relay.js) what Relay Pro's own settings do is not offered here too:
// Users, Security and Audit log are not tabs, and their addresses say where those settings are; API tokens
// says the same and lists the older ones; Appearance has what works under Relay Pro's header;
// About has the overlay addresses Security had. And under its header there is one Settings page:
// what is left here is its Overlays tab, all on one page (overlaysTab), under the same title and
// the same row of tabs as Relay Pro's own; #/settings/:tab goes to that part of it.
import * as api from '../api.js';
import {
  ago, badge, confirm, copy, copyField, dialog, empty, every, field, h, linkTabs, menu, mount, notice, pageHead,
  prompt, q, run, statusDot, tabs, toast,
} from '../dom.js';
import { repoTest, usingText } from '../github.js';
import { exampleAddress, exampleRange, farProgram, inMaxWords, inRelayPro, obsName, overlayName, ownName, productName, relayName, switcherName, thePlatform, thisPlatform } from '../names.js';
import { opensRelaySettings, relaySettings, throughRelay } from '../through-relay.js';

// ---- words -----------------------------------------------------------------------------------
const ROLES = {
  owner: { label: 'Owner', text: 'Everything, including users and this installation\'s settings. There is one owner.' },
  admin: { label: 'Admin', text: 'Everything an operator does, plus templates, media, connections and the audit log.' },
  operator: { label: 'Operator', text: 'Runs the show: scenes, actions, cues, overlays and the lineup. No access to connections or passwords.' },
  viewer: { label: 'Viewer', text: 'Sees the dashboard and previews, and changes nothing.' },
};
const ASSIGNABLE = ['admin', 'operator', 'viewer']; // src/auth/roles.js: one owner, made at setup
const roleLabel = (role) => ROLES[role]?.label || String(role || 'Unknown');

// What a token may do (src/auth/roles.js SCOPES): [scope, what it allows, a short name].
const SCOPE_GROUPS = [
  ['Overlays', [
    ['overlays:read', 'See overlays, their previews and URLs', 'See overlays'],
    ['overlays:write', 'Change overlay settings', 'Edit overlays'],
    ['overlays:control', 'Take scenes and fire actions (what a Stream Deck needs)', 'Control overlays'],
  ]],
  ['Shows', [
    ['timeline:read', 'See shows, the lineup and cues', 'See shows'],
    ['timeline:write', 'Change shows, the lineup and cues', 'Edit shows'],
  ]],
  ['Live data', [
    ['events:read', 'Read live events and values (viewer count, chat …)', 'Read live data'],
    ['events:publish', 'Send custom events', 'Send events'],
    ['state:write', 'Set custom values', 'Set values'],
  ]],
  ['Templates and media', [
    ['templates:read', 'See templates', 'See templates'],
    ['templates:write', 'Install and remove templates', 'Install templates'],
    ['media:write', 'Upload and delete media', 'Manage media'],
  ]],
  ['Connections', [
    // A function: read when the list is drawn, since what shows the overlays comes with the header.
    ['connections:read', () => `See connections (Twitch, ${obsName()} …)`, 'See connections'],
    ['connections:write', 'Set up and change connections', 'Change connections'],
  ]],
  ['Administration', [
    ['audit:read', 'Read the audit log', 'Read audit log'],
    ['users:admin', 'Add, change and remove users', 'Manage users'],
    ['system:admin', 'Change this installation\'s name and logo', 'Installation settings'],
  ]],
];
const SCOPE_SHORT = Object.fromEntries(SCOPE_GROUPS.flatMap(([, list]) => list.map(([id, , short]) => [id, short])));

// Exposure modes (07 §7.8), and how to set them (src/config.js).
const EXPOSURE = {
  local: { title: 'This computer only', text: 'Only this computer can open the admin pages and the overlays. OBS on this computer works; a phone on your Wi-Fi can\'t reach it.' },
  lan: { title: 'Your local network', text: 'Phones and computers on the same network (your Wi-Fi) can reach it, after signing in. Nothing outside your network can.' },
  public: { title: 'The internet', text: 'Anyone on the internet can reach the sign-in page, over HTTPS. Remote control from anywhere and Kick chat need this. Everyone signs in; owners and admins should turn on two-factor.' },
};
const OPTIONS = [
  ['Exposure', '--exposure local|lan|public', 'SKP_EXPOSURE'],
  ['Public address', '--public-url https://…', 'SKP_PUBLIC_URL'],
  ['Certificate', '--tls-cert <file> --tls-key <file>', 'SKP_TLS_CERT, SKP_TLS_KEY'],
  ['Reverse proxy', '--trust-proxy <its address>', 'SKP_TRUST_PROXY'],
  ['More names', '--hosts nas.home.arpa', 'SKP_HOSTS'],
];

// Audit actions (src/**: audit.record), in plain words; others show as they are. One that names
// the app the streams are in is a function: it is read when the row is drawn (names.js).
const ACTIONS = {
  setup: 'Owner account created', 'setup.failure': 'Wrong setup code',
  login: 'Signed in', 'login.failure': 'Failed sign-in', 'session.end': 'Signed out', 'session.revoke': 'Ended a session',
  'password.change': 'Changed their password', 'totp.enable': 'Turned on two-factor', 'totp.disable': 'Turned off two-factor',
  'totp.recovery-used': 'Signed in with a recovery code',
  'user.create': 'Added a user', 'user.role': 'Changed a role', 'user.password': 'Set a user\'s password',
  'user.totp-reset': 'Turned off a user\'s two-factor', 'user.delete': 'Removed a user',
  'token.create': 'Created an API token', 'token.revoke': 'Revoked an API token',
  'media.add': 'Uploaded media', 'media.remove': 'Deleted media',
  'overlay.create': 'Created an overlay', 'overlay.rename': 'Renamed an overlay', 'overlay.delete': 'Deleted an overlay',
  'overlay.upgrade': 'Upgraded an overlay', 'overlay.revert': 'Reverted an overlay',
  'overlay.key-required': 'Changed whether an overlay\'s URL needs its key', 'overlay.key-rotate': 'Made a new key for an overlay',
  'template.install': 'Installed a template', 'template.uninstall': 'Uninstalled a template', 'template.update': 'Updated a template by itself',
  'template.follow': 'Followed a template\'s repository', 'template.unfollow': 'Stopped following a template\'s repository',
  'template.hide': 'Hid a template from the new-overlay list', 'template.unhide': 'Put a template back in the new-overlay list',
  'github.connect': 'Connected GitHub', 'github.disconnect': 'Disconnected GitHub', 'github.app': 'Set the GitHub app for signing in',
  'import.v0.show.create': 'Imported a show from v0', 'import.v0.show.delete': 'Replaced a show with one from v0',
  'import.v0.overlay.create': 'Imported an overlay from v0', 'import.v0.overlay.update': 'Updated an overlay from v0',
  'import.v0.media.add': 'Imported v0\'s Line clip', 'import.v0.cues.build': 'Built a v0 show\'s cues', 'import.v0.cue.add': 'Imported a v0 cue',
  'import.v0.plan.add': 'Imported a v0 planned date', 'import.v0.connection.keep': 'Kept v0 credentials for a connection',
  'show.first-scene': 'Put a show on Auto, its first scene', 'show.rec-relay': () => `Started REC: ${relayName()} went live`, 'show.found-stream': () => `A show found its stream: ${relayName()} went live near its go-live`, 'show.found-stream-undone': 'Undid a show finding its stream', 'plan.apply': 'Used a planned date for a show',
  'cue.rearm-all': 'Re-armed a show\'s cues', 'cue.skip-passed': 'Skipped cues for acts already played',
  'cue.clear': 'Cleared a show\'s cues', 'show.repeat': 'Moved a repeating show to its next night',
};
const REASONS = { password: 'wrong password', code: 'wrong code' };
// What the audit log can be narrowed to: the server matches a whole action or its first part
// ("login" is sign-ins and failed ones), so these are words, not action names to type.
const AUDIT_FILTERS = [
  ['', 'Everything'], ['login', 'Sign-ins, and failed ones'], ['session', 'Sign-outs and ended sessions'],
  ['password', 'Password changes'], ['totp', 'Two-factor'], ['user', 'Users added, changed or removed'],
  ['token', 'API tokens'], ['overlay', 'Overlays'], ['template', 'Templates'], ['github', 'GitHub'], ['media', 'Media'], ['import', 'Imports from v0'], ['setup', 'Setup'],
];
// A target is shown by name; an internal id ("ses_01J…") says nothing to a person, so it is left out.
const INTERNAL_ID = /^[a-z]{3}_[0-9A-Z]{26}$/;

// ---- small helpers ---------------------------------------------------------------------------
let seq = 0;
const uid = (prefix) => `${prefix}-${++seq}`;

function fmt(iso, opts) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  try { return new Intl.DateTimeFormat(undefined, opts).format(d); } catch { return d.toLocaleString(); }
}
const dateTime = (iso) => fmt(iso, { dateStyle: 'medium', timeStyle: 'short' });
const day = (iso) => fmt(iso, { dateStyle: 'medium' });

function duration(s) {
  if (!Number.isFinite(s) || s < 0) return '';
  const d = Math.floor(s / 86400);
  const hh = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return `${d} day${d === 1 ? '' : 's'}, ${hh} h`;
  if (hh) return `${hh} h ${m} min`;
  if (m) return `${m} min`;
  return `${Math.round(s)} s`;
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const kv = (rows) => h('dl.kv', rows.filter(Boolean).map(([k, v]) => [h('dt', k), h('dd', v)]));
// Space above a heading that follows a list without a margin of its own.
function spaced(el) {
  el.style.marginTop = 'var(--gap)';
  return el;
}

// A status dot and its words, the dot staying beside the first line when the words wrap.
function statusLine(kind, label, ...words) {
  const dot = statusDot(kind, label);
  dot.style.marginTop = '0.5em';
  const el = h('p.row', dot, h('span', words));
  el.style.flexWrap = 'nowrap';
  el.style.alignItems = 'flex-start';
  return el;
}

// A command to copy, with its label.
function command(label, text) {
  const id = uid('cmd');
  return h('div.field', h('label', { for: id }, label), copyField(text, { id, copied: 'Copied' }));
}
const card = (title, ...children) => h('section.card', h('h2', title), children);
const headed = (title, actions, ...children) => h('section.card', h('div.card-head', h('h2', title), h('div.actions', actions)), children);

// A list item's text: lines a little apart, long words (a user agent, an IPv6 address) wrapped.
function lines(...children) {
  const el = h('div.grow', children);
  el.style.display = 'flex';
  el.style.flexDirection = 'column';
  el.style.gap = '4px';
  el.style.overflowWrap = 'anywhere';
  return el;
}

// A checkbox or radio with its words, the whole row a 44 px target (label.field.check), the box
// keeping its size when the words wrap.
function choiceRow(input, title, hint) {
  const el = h('label.field.check', input, h('span', title, hint ? [h('br'), h('span.hint', hint)] : null));
  el.style.marginBottom = '4px';
  return el;
}

// One of a few choices as toggle buttons (aria-pressed): theme, density.
function segmented(label, options, value, { hint } = {}) {
  const id = uid('seg');
  const buttons = options.map(([v, text]) => h('button.btn', { type: 'button', dataset: { value: v }, 'aria-pressed': String(v === value) }, text));
  const hintEl = hint ? h('span.hint', { id: `${id}-hint` }, hint) : null;
  const el = h('div.field', h('span.label', { id }, label),
    h('div.row', { role: 'group', 'aria-labelledby': id, 'aria-describedby': hintEl ? hintEl.id : undefined }, buttons), hintEl);
  el.set = (v) => { for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.value === v)); };
  el.onPick = (fn) => {
    for (const b of buttons) b.addEventListener('click', () => { if (b.getAttribute('aria-pressed') !== 'true') fn(b.dataset.value, b); });
  };
  return el;
}

const passwordField = { name: 'password', label: 'Your password', type: 'password', required: true, autocomplete: 'current-password' };

// The accent colour the theme uses now (with no colour of the user's own).
function themeAccent() {
  const v = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
  return /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : '#39e7ff';
}

// "Chrome on Windows" from a user agent.
function device(ua) {
  if (!ua) return 'Unknown device';
  const s = String(ua);
  const os = /iPhone/.test(s) ? 'iPhone' : /iPad/.test(s) ? 'iPad' : /Android/.test(s) ? 'Android'
    : /Windows/.test(s) ? 'Windows' : /CrOS/.test(s) ? 'ChromeOS' : /Macintosh|Mac OS X/.test(s) ? 'Mac' : /Linux/.test(s) ? 'Linux' : '';
  const browser = /Edg(e|A|iOS)?\//.test(s) ? 'Edge' : /OPR\//.test(s) ? 'Opera' : /Firefox\/|FxiOS/.test(s) ? 'Firefox'
    : /HeadlessChrome/.test(s) ? 'Chrome (headless)' : /Chrome\/|CriOS/.test(s) ? 'Chrome' : /OBS\//.test(s) ? (switcherName() ? 'Video program' : 'OBS')
      : /Safari\//.test(s) ? 'Safari' : '';
  if (browser && os) return `${browser} on ${os}`;
  return browser || os || s.split(/[\s/;(]/)[0].slice(0, 40) || 'Unknown device';
}

// Signed out (logout, or this device's session ended): the app forgets the session and shows the
// sign-in page, without the "Your session ended" error an unexpected sign-out gets.
let signedOut;
function leave() {
  if (signedOut) return signedOut();
  history.replaceState(history.state, '', '#/login');
  location.reload();
}

// A tab's content: Loading…, then what build() mounts, or its error with Try again (H17).
function load(panel, build) {
  const life = { alive: true };
  const attempt = async () => {
    mount(panel, h('p.loading', 'Loading…'));
    try {
      await build(panel, life);
    } catch (err) {
      if (!life.alive) return;
      mount(panel, h('div.card', { role: 'alert' },
        h('h2', 'This could not load'),
        h('p', err?.message || String(err)),
        h('div.row', h('button.btn.primary', { type: 'button', onclick: attempt }, 'Try again'))));
    }
  };
  attempt();
  return () => { life.alive = false; };
}

// ---- the page --------------------------------------------------------------------------------
let refocus; // the tab a click or an arrow key chose: focused again once the route has re-rendered

export async function settings(view, ctx) {
  signedOut = ctx.signedOut;
  // Through Relay Pro, Users, Security and Audit log are Relay Pro's: no tab, and the old address (a
  // bookmark, a link in a message) shows where they are now (moved).
  const inRelay = throughRelay(ctx.session);
  if (inRelay && ctx.proShell) return overlaysTab(view, ctx);
  const list = [
    { id: 'appearance', label: 'Appearance', build: appearanceTab },
    { id: 'account', label: 'Account', build: accountTab },
    inRelay ? { id: 'users', label: 'Users', build: usersMoved, moved: true }
      : ctx.can('users:admin') ? { id: 'users', label: 'Users', build: usersTab } : null,
    { id: 'tokens', label: 'API tokens', build: tokensTab },
    ctx.can('templates:write') ? { id: 'templates', label: 'Templates', build: templatesTab } : null,
    ctx.can('templates:write') ? { id: 'integrations', label: 'Integrations', build: integrationsTab } : null,
    inRelay ? { id: 'security', label: 'Security', build: securityMoved, moved: true } : { id: 'security', label: 'Security', build: securityTab },
    ctx.can('audit:read') ? { id: 'audit', label: 'Audit log', ...(inRelay ? { build: auditMoved, moved: true } : { build: auditTab }) } : null,
    { id: 'about', label: 'About', build: aboutTab },
  ].filter(Boolean);
  const shown = list.filter((t) => !t.moved);
  const asked = ctx.params?.tab;
  // A tab that doesn't exist, or that this role can't see: the first one.
  if (asked !== undefined && !list.some((t) => t.id === asked)) return ctx.navigate('/settings', { replace: true });
  const routeTab = asked ?? shown[0].id;
  const route = list.find((t) => t.id === routeTab);
  const heading = 'Settings';
  ctx.setTitle(`${heading} · ${route.label}`);

  // Choosing a tab changes the route (so a reload or a shared link opens it), and the route
  // renders the page again with that tab: only the route's own tab renders, so it loads once.
  let drawing = true; // tabs() says which tab it starts on: that is no choice of the person's
  const root = tabs(shown.map((t) => ({
    id: t.id,
    label: t.label,
    render: (panel) => (t.id === routeTab ? load(panel, (p, life) => t.build(p, ctx, life)) : undefined),
  })), {
    selected: route.moved ? shown[0].id : routeTab,
    onChange: (id) => {
      if (drawing || id === routeTab) return;
      refocus = id;
      ctx.navigate(`/settings/${id}`, { replace: true });
    },
  });
  drawing = false;
  let stopMoved;
  if (route.moved) {
    // The address of a tab that is not listed: no tab is marked, and under them is its card.
    for (const b of root.querySelectorAll('[role="tab"]')) b.setAttribute('aria-selected', 'false');
    const panel = q('[role="tabpanel"]', root);
    panel.removeAttribute('role');
    panel.removeAttribute('aria-labelledby');
    stopMoved = load(panel, (p, life) => route.build(p, ctx, life));
  }
  mount(view, pageHead(heading), root);
  const tabButton = q(`#tab-${routeTab}`, view);
  tabButton?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  if (refocus === routeTab) tabButton?.focus();
  refocus = undefined;
  return () => { root.destroy?.(); stopMoved?.(); };
}

// ---- Under Relay Pro's header: Settings → Overlays ------------------------------------------------
async function overlaysTab(view, ctx) {
  const asked = ctx.params?.tab;
  const manages = ctx.can('templates:write');
  const parts = [
    { id: 'about', build: (panel, c, life) => aboutTab(panel, c, life, 'first') },
    manages ? { id: 'templates', build: templatesTab } : null,
    manages ? { id: 'integrations', build: integrationsTab } : null,
    { id: 'appearance', build: appearanceTab },
    { id: 'tokens', build: tokensTab },
    // Where it isn't one of the sections (Relay Max lists it).
    opensRelaySettings(ctx.session) && !ctx.sectionName('overlay') ? { id: 'basic-chat', build: basicChat } : null,
    { id: 'details', build: (panel, c, life) => aboutTab(panel, c, life, 'last') },
  ].filter(Boolean);
  // The address of what is Relay Pro's own: where it is now, over the rest.
  const elsewhere = { account: accountMoved, users: usersMoved, security: securityMoved, ...(ctx.can('audit:read') ? { audit: auditMoved } : {}) }[asked];
  if (asked !== undefined && !elsewhere && !parts.some((p) => p.id === asked)) {
    // One this person may not see is not one there is none of.
    if (!['templates', 'integrations', 'audit'].includes(asked) && ctx.notFound(view)) return undefined;
    return ctx.navigate('/settings', { replace: true });
  }
  ctx.setTitle('Settings · Overlays');
  if (elsewhere) parts.unshift({ id: asked, build: elsewhere });
  const boxes = parts.map((p) => ({ ...p, el: h('div', { id: `part-${p.id}`, dataset: { part: p.id }, tabindex: '-1' }) }));
  mount(view,
    pageHead(ctx.sectionName('studio-settings') ?? 'Settings', { intro: 'Your overlays: where they open, the templates you use, and how these pages look.' }),
    linkTabs(ctx.tabsOf('settings'), 'studio-settings', 'Settings sections'),
    h('div.stack', boxes.map((b) => b.el)));
  // Each part loads on its own, and the one the address names comes into view once those above it
  // have their height.
  let arrived = asked === undefined;
  const stops = boxes.map((b) => load(b.el, async (panel, life) => {
    await b.build(panel, ctx, life);
    b.done = true;
    if (arrived || !life.alive || !boxes.slice(0, boxes.findIndex((x) => x.id === asked) + 1).every((x) => x.done)) return;
    arrived = true;
    const at = boxes.find((x) => x.id === asked).el;
    at.scrollIntoView({ block: 'start' });
    at.focus({ preventScroll: true });
  }));
  return () => { for (const stop of stops) stop(); };
}

// Relay Pro's own chat page, from before overlays were made here: the links to it are still in use.
async function basicChat(panel) {
  mount(panel, card('Basic chat overlay',
    h('p', 'The plain chat page from before the Chat template. Links to it keep working. For a new chat overlay, use the template.'),
    h('div.row',
      h('a.btn', { href: '#/templates/com.dprtmnt.chat' }, 'Open the Chat template'),
      h('a.btn', { href: relaySettings('overlay') }, 'Open the basic one'))));
}

async function accountMoved(panel) {
  mount(panel, h('div.stack', card('Your account',
    h('p', 'Your password, two-factor and where you are signed in are in My account.'),
    h('div.row', h('a.btn.primary', { href: '/profile' }, 'Open My account')))));
}

// ---- Through Relay Pro: what is set in Relay Pro's own settings ----------------------------------
// A card at the old address of a tab that is not listed: what is set there, and the way to it for
// an admin (Relay Pro's Settings page is its admins'; anyone else asks one of them).
// links: [a tab of Relay Pro's settings, the button's words].
function movedCard(ctx, title, text, links, ...more) {
  return card(title,
    h('p', text),
    opensRelaySettings(ctx.session)
      ? h('div.row', links.map(([tab, label], i) => h(i ? 'a.btn' : 'a.btn.primary', { href: relaySettings(tab) }, label)))
      : h('p.muted', 'Ask an administrator.'),
    more);
}

async function usersMoved(panel, ctx) {
  mount(panel, h('div.stack', movedCard(ctx, 'Users',
    `People are managed in ${productName()}'s settings: who signs in, their roles, passwords and two-factor.`,
    [['users', 'Open Users']])));
}

async function securityMoved(panel, ctx) {
  mount(panel, h('div.stack', movedCard(ctx, 'Security',
    `Who can reach ${productName()}, and HTTPS, are set in ${productName()}'s settings.`,
    [['remote', 'Open Remote access'], ['https', 'Open HTTPS']],
    spaced(h('p.small.muted', `The addresses ${obsName()} opens the overlays at are in `, h('a', { href: '#/settings/about' }, ctx.proShell ? 'Overlay addresses' : 'About'), '.')))));
}

async function auditMoved(panel, ctx) {
  mount(panel, h('div.stack', movedCard(ctx, 'Audit log',
    `What was done to overlays and shows is in ${productName()}'s audit log, with everything else.`,
    [['audit', 'Open Audit log']])));
}

// ---- Appearance (08 §8.6) ----------------------------------------------------------------------
async function appearanceTab(panel, ctx, life) {
  let prefs = { ...(ctx.session?.user?.preferences || {}) };

  const theme = segmented('Theme', [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']], prefs.theme || 'system',
    { hint: 'System follows this device\'s light or dark setting.' });
  const density = segmented('Density', [['comfortable', 'Comfortable'], ['compact', 'Compact']], prefs.density || 'comfortable',
    { hint: 'Compact fits more on a screen. Buttons stay big enough to tap.' });
  const accent = h('input', { type: 'color', id: uid('accent'), value: prefs.accent || themeAccent() });
  const accentHint = h('span.hint', { id: `${accent.id}-hint` });
  accent.setAttribute('aria-describedby', accentHint.id);
  const resetAccent = h('button.btn', { type: 'button' }, 'Default');

  const sync = () => {
    theme.set(prefs.theme || 'system');
    density.set(prefs.density || 'comfortable');
    accent.value = prefs.accent || themeAccent();
    accentHint.textContent = prefs.accent ? `Your colour: ${prefs.accent}` : 'The theme\'s own colour.';
    resetAccent.disabled = !prefs.accent;
  };

  // Each choice is saved at once, and applied at once; the message says which.
  const saidAs = (patch) => {
    if ('theme' in patch) return `Theme: ${{ system: 'as this device is set', light: 'light', dark: 'dark' }[patch.theme] || patch.theme}`;
    if ('density' in patch) return `Density: ${patch.density}`;
    return patch.accent ? `Accent colour changed to ${patch.accent}` : 'Accent colour back to the theme\'s own';
  };
  async function save(patch, control) {
    const out = await run(control, () => api.put('/api/v1/auth/preferences', patch), { done: saidAs(patch) });
    if (out && typeof out === 'object') prefs = out;
    ctx.applyPreferences(prefs); // on a failure, this undoes the colour being tried
    if (life.alive) sync();
    if (out) ctx.refreshSession().catch(() => { /* the look is applied already */ });
  }
  theme.onPick((v, b) => save({ theme: v }, b));
  density.onPick((v, b) => save({ density: v }, b));
  accent.addEventListener('input', () => ctx.applyPreferences({ ...prefs, accent: accent.value }));
  accent.addEventListener('change', () => {
    const v = accent.value.toLowerCase();
    if (v !== prefs.accent) save({ accent: v }, accent);
  });
  resetAccent.addEventListener('click', () => save({ accent: null }, resetAccent));
  sync();

  mount(panel, h('div.stack',
    card(ctx.proShell ? 'How the overlay pages look' : 'How the admin looks',
      // Under Relay Pro's header the page is light or dark as the device is and its accent is
      // Relay Pro's, like Relay's own pages and that header (styles.css, app.js): there is neither
      // to choose, so only the density is offered. What was chosen on Overlay's own port is kept
      // for there.
      h('p.muted', ctx.proShell
        ? 'Just for you, on every device you sign in on. Light or dark follows this device\'s setting. Overlays never change.'
        : 'Just for you, on every device you sign in on. Overlays never change.'),
      ctx.proShell ? null : theme,
      ctx.proShell ? null : h('div.field', h('label', { for: accent.id }, 'Accent colour'), h('div.row', accent, resetAccent), accentHint),
      density),
    // The name and logo are in the Studio's own header and its tab title only (app.js applySystem):
    // through Relay Pro both are Relay Pro's, so there is nothing to set from here.
    ctx.can('system:admin') && !throughRelay(ctx.session) ? installationCard(ctx, life) : null));
}

// ---- Templates: which built-in ones Overlays → New overlay offers (templates:write) ------------
// Each box saves at once. Hiding deletes nothing: the template stays installed and in the gallery
// (tagged Hidden), and the overlays already on it keep running.
async function templatesTab(panel, ctx, life) {
  const all = await api.all('/api/v1/templates');
  if (!life.alive) return;
  const builtIn = all.filter((t) => t.bundled).sort((a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id)));
  const row = (t) => {
    const name = t.name || t.id;
    const box = h('input', { type: 'checkbox', name: `list-${t.id}`, checked: !t.hidden });
    const state = h('span.hint');
    const sync = () => {
      box.checked = !t.hidden;
      state.textContent = t.hidden ? 'Hidden: not offered under New overlay. It stays installed, and overlays on it keep working.' : 'Offered under New overlay.';
    };
    box.addEventListener('change', async () => {
      const hidden = !box.checked;
      const out = await run(box, () => api.patch(`/api/v1/templates/${api.seg(t.id)}`, { hidden }), {
        done: hidden ? `"${name}" is hidden from the new-overlay list` : `"${name}" is back in the new-overlay list`,
      });
      if (out && typeof out === 'object') Object.assign(t, out);
      if (life.alive) sync();
    });
    sync();
    // The whole row a 44 px target, the box keeping its size when the words wrap.
    return h('li', h('label.field.check', box, h('span', h('strong', name), ' ', h('span.small.muted', `version ${t.latest}`), h('br'), 'Show in the new-overlay list', h('br'), state)));
  };
  mount(panel, h('div.stack', card('The new-overlay list',
    h('p.muted', `The templates that come with ${overlayName()}, and whether Overlays → New overlay offers them. Untick one you don\'t use so it can\'t be picked by mistake. Hiding one deletes nothing: it stays installed and in `, h('a', { href: '#/templates' }, 'Templates'), ' (tagged Hidden), the overlays already on it keep working, and its own page still makes new ones.'),
    builtIn.length ? h('ul.list', builtIn.map(row)) : h('p.muted', 'No built-in templates are installed.'),
    h('p.small.muted', 'Templates you installed are always offered: uninstall one to take it out.'))));
}

// The installation's name and logo, for everyone (system:admin). Not through Relay Pro: there the
// header and the tab are Relay Pro's (appearanceTab).
function installationCard(ctx, life) {
  const body = h('div');
  const el = card('This installation', h('p.muted', 'The name and logo in the header and the browser tab, for everyone who signs in.'), body);
  const attempt = async () => {
    mount(body, h('p.loading', 'Loading…'));
    const [settingsR, mediaR] = await Promise.allSettled([api.get('/api/v1/system/settings'), api.all('/api/v1/media')]);
    if (!life.alive) return;
    if (settingsR.status === 'rejected') {
      mount(body, notice(settingsR.reason?.message || 'The installation\'s settings could not load.', 'danger'),
        h('button.btn', { type: 'button', onclick: attempt }, 'Try again'));
      return;
    }
    let current = settingsR.value || {};
    const images = mediaR.status === 'fulfilled'
      ? (mediaR.value || []).filter((m) => m?.url && (m.kind === 'image' || String(m.type || '').startsWith('image/')))
      : [];

    const name = h('input', { type: 'text', maxlength: 60, value: current.name || '', placeholder: ownName(), autocomplete: 'off' });
    const logo = h('select',
      h('option', { value: '' }, 'No logo'),
      images.map((m) => h('option', { value: m.url }, m.name || m.url)),
      current.logo && !images.some((m) => m.url === current.logo) ? h('option', { value: current.logo }, 'The current logo') : null);
    logo.value = current.logo || '';
    const preview = h('img', { alt: 'Logo preview' });
    preview.style.maxHeight = '64px';
    preview.style.width = 'auto';
    preview.style.borderRadius = 'var(--radius-sm)';
    const showPreview = () => {
      preview.hidden = !logo.value;
      if (logo.value) preview.src = logo.value;
      else preview.removeAttribute('src');
    };
    logo.addEventListener('change', showPreview);
    showPreview();

    const submit = h('button.btn.primary', { type: 'submit' }, 'Save name and logo');
    const form = h('form', { novalidate: true },
      field('Name', name, { hint: `Up to 60 characters. Empty: "${ownName()}".` }),
      field('Logo', logo, { hint: images.length ? 'One of the images uploaded in Media.' : 'Upload an image in Media first, then choose it here.' }),
      mediaR.status === 'rejected' ? notice(`Your images could not be listed: ${mediaR.reason?.message || 'try again later'}`, 'warn') : null,
      preview,
      h('div.form-actions', submit));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      // Only what was changed here is sent (the server keeps the rest): a page open since before
      // someone else set the logo doesn't put back the old one when its name is saved.
      const patch = {};
      if (name.value.trim() !== (current.name || '')) patch.name = name.value.trim() || null;
      if (logo.value !== (current.logo || '')) patch.logo = logo.value || null;
      if (!Object.keys(patch).length) { toast('Nothing to save: the name and logo are as they were.'); return; }
      const what = Object.keys(patch).length === 2 ? 'name and logo' : 'name' in patch ? 'name' : 'logo';
      const out = await run(submit, () => api.put('/api/v1/system/settings', patch), { done: `Installation ${what} saved` });
      if (!out) return;
      current = out;
      ctx.applySystem(out);
      ctx.setTitle('Settings · Appearance');
    });
    mount(body, form);
  };
  attempt();
  return el;
}

// ---- Account (07 §7.3, §7.4) -------------------------------------------------------------------
async function accountTab(panel, ctx, life) {
  const [session, info] = await Promise.all([
    api.get('/api/v1/auth/session'),
    api.get('/api/v1/system/info').catch(() => null), // only for the two-factor nudge
  ]);
  if (!life.alive) return;
  let me = session?.user || ctx.session?.user || {};

  // Relay Pro (managed mode): signed in through Relay Pro, whose account this is. Its password,
  // two-factor and sessions are Relay Pro's; signing out is too.
  if (session?.via === 'relay') {
    const relayRole = me.role || session.role;
    mount(panel, h('div.stack', headed('You', h('a.btn', { href: '/' }, `Open ${productName()}`),
      kv([
        ['Username', me.username || 'Unknown'],
        ['Role', [h('strong', roleLabel(relayRole)), ROLES[relayRole] ? [h('br'), h('span.small.muted', ROLES[relayRole].text)] : null]],
      ]),
      h('p.small.muted', ctx.proShell
        ? `You are signed in through ${productName()}. Your password, two-factor and sessions are ${productName()}'s: change them there. Log out is in the menu under your name, at the top.`
        : `You are signed in through ${productName()}. Your password, two-factor and sessions are ${productName()}'s: change them, or sign out, there.`))));
    return;
  }

  const sessions = sessionsCard(life);
  const signOut = h('button.btn', {
    type: 'button',
    onclick: async () => {
      const out = await run(signOut, () => api.post('/api/v1/auth/logout'));
      if (out !== undefined) leave();
    },
  }, 'Sign out');
  const role = me.role || session?.role;
  const you = headed('You', signOut,
    kv([
      ['Username', me.username || 'Unknown'],
      ['Role', [h('strong', roleLabel(role)), ROLES[role] ? [h('br'), h('span.small.muted', ROLES[role].text)] : null]],
      session?.expiresAt ? ['Signed in until', dateTime(session.expiresAt)] : null,
    ]));

  // ---- two-factor
  const twoFactor = h('section.card');
  const nudge = info?.exposure === 'public' && (role === 'owner' || role === 'admin');
  const showTwoFactor = () => {
    if (me.totp) {
      mount(twoFactor,
        h('div.card-head', h('h2', 'Two-factor sign-in'),
          h('div.actions', menu('More', [{ label: 'Turn off two-factor…', danger: true, onSelect: turnOff }], { ariaLabel: 'More for two-factor sign-in' }))),
        statusLine('ok', 'On', h('strong', 'On.'), ' Signing in asks for a code from your authenticator app.'));
      return;
    }
    const on = h('button.btn.primary', { type: 'button', onclick: () => turnOn(on) }, 'Turn on');
    mount(twoFactor,
      h('div.card-head', h('h2', 'Two-factor sign-in'), h('div.actions', on)),
      nudge ? notice('This platform can be reached from the internet: turn two-factor on, so a stolen password isn\'t enough to take over your stream.', 'warn') : null,
      statusLine(undefined, 'Off', h('strong', 'Off.'), ' Signing in needs only your password. With two-factor on, it also asks for a six-digit code from an app on your phone.'));
  };

  async function turnOn(button) {
    const answer = await prompt({
      title: 'Turn on two-factor',
      intro: 'You need an authenticator app on your phone (Google Authenticator, Microsoft Authenticator, 1Password …). First, your password:',
      fields: [passwordField],
      submitLabel: 'Continue',
    });
    if (!answer) return;
    const enrolled = await run(button, () => api.post('/api/v1/auth/totp/enroll', { password: answer.password }));
    if (enrolled && life.alive) showEnroll(enrolled);
  }

  function showEnroll({ secret, uri } = {}) {
    const key = String(secret || '');
    const code = h('input', { type: 'text', name: 'code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, spellcheck: 'false' });
    const verify = h('button.btn.primary', { type: 'submit' }, 'Turn on two-factor');
    const form = h('form', { novalidate: true },
      field('Six-digit code', code, { hint: 'The code the app shows now; it changes every 30 seconds.' }),
      h('div.form-actions', h('button.btn', { type: 'button', onclick: showTwoFactor }, 'Cancel'), verify));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const value = code.value.replace(/\s+/g, '');
      if (!/^\d{6}$/.test(value)) {
        toast('Enter the six digits the app shows.', { kind: 'error' });
        code.focus();
        return;
      }
      const out = await run(verify, () => api.post('/api/v1/auth/totp/verify', { code: value }));
      if (!out) { code.select(); return; }
      // Two-factor ends every session and starts this one again: read it, for the new CSRF token.
      await ctx.refreshSession().catch(() => { /* the next request says if it is gone */ });
      me = out.user || { ...me, totp: true };
      if (life.alive) { showTwoFactor(); sessions.refresh(); }
      await recoveryCodes(out.recoveryCodes);
      toast('Two-factor is on. Your other devices were signed out.');
    });
    const keyEl = h('code', key.replace(/(.{4})(?=.)/g, '$1 '));
    keyEl.style.fontSize = '1.05rem';
    mount(twoFactor,
      h('h2', 'Turn on two-factor'),
      h('ol',
        h('li', h('p', 'Add this platform to your authenticator app.'),
          uri ? h('p', h('strong', 'On this phone: '), h('a.btn', { href: uri }, 'Open in authenticator app')) : null,
          h('p', h('strong', 'On a computer: '), 'in the app on your phone, add an account by hand and type this key:'),
          h('p.row', keyEl, h('button.btn.small', { type: 'button', onclick: () => copy(key, 'Key copied') }, 'Copy key'))),
        h('li', h('p', 'Enter the code the app shows, within ten minutes.'), form)));
    code.focus();
  }

  async function turnOff() {
    const answer = await prompt({
      title: 'Turn off two-factor?',
      intro: 'Signing in will need only your password, and your other devices will be signed out. Enter your password to turn it off.',
      fields: [passwordField],
      submitLabel: 'Turn off',
    });
    if (!answer) return;
    const out = await run(null, () => api.del('/api/v1/auth/totp', { body: { password: answer.password } }),
      { done: 'Two-factor is off. Your other devices were signed out.' });
    if (!out) return;
    await ctx.refreshSession().catch(() => { /* the next request says if it is gone */ });
    me = out.user || { ...me, totp: false };
    if (life.alive) { showTwoFactor(); sessions.refresh(); }
  }

  showTwoFactor();
  mount(panel, h('div.stack', you, passwordCard(ctx, () => sessions.refresh()), twoFactor, sessions));
}

// The ten recovery codes, once (07 §7.4).
async function recoveryCodes(codes) {
  const list = Array.isArray(codes) ? codes : [];
  const ol = h('ol.mono', list.map((c) => h('li', c)));
  ol.style.columns = '2';
  await dialog({
    title: 'Your recovery codes',
    body: h('div',
      notice('Save these now: they are shown once.', 'warn'),
      h('p', 'Each code signs you in once if you lose your phone. Keep them somewhere safe, like a password manager or on paper.'),
      ol,
      h('p', h('button.btn', { type: 'button', onclick: () => copy(list.join('\n'), 'Recovery codes copied') }, 'Copy all'))),
    actions: [{ label: 'I saved them', value: true, kind: 'primary' }],
    dismissable: false,
  });
}

function passwordCard(ctx, after) {
  const current = h('input', { type: 'password', name: 'current', autocomplete: 'current-password' });
  const next = h('input', { type: 'password', name: 'password', autocomplete: 'new-password' });
  const again = h('input', { type: 'password', name: 'again', autocomplete: 'new-password' });
  const message = h('div', { 'aria-live': 'polite' });
  const submit = h('button.btn.primary', { type: 'submit' }, 'Change password');
  const form = h('form', { novalidate: true },
    field('Current password', current),
    field('New password', next, { hint: 'At least 12 characters; a few words make a good one. Your other devices will be signed out.' }),
    field('New password again', again),
    message,
    h('div.form-actions', submit));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    mount(message);
    const problems = [];
    if (!current.value) problems.push('Enter your current password.');
    if (next.value.length < 12) problems.push('The new password needs at least 12 characters.');
    else if (next.value !== again.value) problems.push('The two new passwords are different.');
    if (problems.length) {
      mount(message, notice(problems.join(' '), 'danger'));
      return;
    }
    const out = await run(submit, () => api.post('/api/v1/auth/password', { current: current.value, password: next.value }),
      { done: 'Password changed. Your other devices were signed out.' });
    if (!out) return;
    // A new password ends every session and starts this one again: read it, for the new CSRF token.
    await ctx.refreshSession().catch(() => { /* the next request says if it is gone */ });
    current.value = '';
    next.value = '';
    again.value = '';
    after?.();
  });
  return card('Password', form);
}

// Where you're signed in, and ending a session (07 §7.3).
function sessionsCard(life) {
  const box = h('div', h('p.loading', 'Loading…'));
  const el = card('Where you\'re signed in', box);

  async function end(s) {
    const ok = await confirm({
      title: s.current ? 'Sign out on this device?' : 'End this session?',
      consequence: s.current
        ? 'You will be signed out here, and need your password to sign in again.'
        : `${device(s.device)} will be signed out, and need the password to sign in again.`,
      confirmLabel: s.current ? 'Sign out' : 'End session',
    });
    if (!ok) return;
    const out = await run(null, () => api.del(`/api/v1/auth/sessions/${api.seg(s.id)}`),
      { done: s.current ? undefined : 'Session ended: that device is signed out.' });
    if (!out) return;
    if (out.current) { leave(); return; }
    refresh();
  }

  const row = (s) => h('li',
    lines(
      h('div.row', h('strong', { title: s.device || '' }, device(s.device)), s.current ? badge('This device', 'accent') : null),
      h('span.small.muted', [
        s.ip ? `IP ${s.ip}` : null,
        s.current ? 'active now' : s.lastSeenAt ? `last seen ${ago(s.lastSeenAt)}` : null,
        s.createdAt ? `signed in ${dateTime(s.createdAt)}` : null,
      ].filter(Boolean).join(' · '))),
    menu('More', [{ label: s.current ? 'Sign out here…' : 'End this session…', danger: true, onSelect: () => end(s) }],
      { ariaLabel: `More for ${device(s.device)}${s.current ? ' (this device)' : ''}` }));

  async function refresh() {
    try {
      const list = await api.all('/api/v1/auth/sessions');
      if (!life.alive) return;
      mount(box, list.length ? h('ul.list', list.map(row)) : empty('No sessions', 'Nobody is signed in as you.'));
    } catch (err) {
      if (!life.alive) return;
      mount(box, notice(err.message, 'danger'), h('button.btn', { type: 'button', onclick: refresh }, 'Try again'));
    }
  }
  el.refresh = refresh;
  refresh();
  return el;
}

// ---- Users (users:admin; 07 §7.5) --------------------------------------------------------------
// Not through Relay Pro (usersMoved): people, their roles, passwords and two-factor are Relay Pro's.
async function usersTab(panel, ctx, life) {
  const myId = ctx.session?.user?.id;
  const box = h('div');
  const path = (u) => `/api/v1/users/${api.seg(u.id)}`;

  const show = (users) => mount(box, users.length ? h('ul.list', users.map(row)) : empty('No users yet', 'Add the people who help run the show.'));
  async function refresh() {
    try {
      const users = await api.all('/api/v1/users');
      if (life.alive) show(users);
    } catch (err) {
      if (life.alive) toast(err);
    }
  }
  // A change to an account sends it as listed (H16), and an account changes whenever its person
  // signs in: a 412 reads the list again, so the next try is made on the account as it is now.
  const onError = (u) => (err) => {
    if (err?.status !== 412) { toast(err); return; }
    toast(`${u.username}'s account changed since you opened this list (signing in changes it too). The list is up to date now: try again.`, { kind: 'error', ms: 10000 });
    refresh();
  };

  async function changeRole(u) {
    const answer = await prompt({
      title: `Change ${u.username}'s role`,
      intro: 'They will be signed out everywhere, and sign in again with the new role.',
      fields: [{
        name: 'role', label: 'Role', type: 'select', value: u.role,
        options: ASSIGNABLE.map((r) => ({ value: r, label: roleLabel(r) })),
        hint: 'Admin: also templates, media and connections. Operator: runs the show. Viewer: watches only.',
      }],
      submitLabel: 'Change role',
    });
    if (!answer || answer.role === u.role) return;
    const out = await run(null, () => api.patch(path(u), { role: answer.role }, { ifMatch: u }),
      { done: (x) => `${x?.username || u.username} is now ${roleLabel(x?.role || answer.role).toLowerCase()}, and was signed out everywhere.`, onError: onError(u) });
    if (out) refresh();
  }

  async function setPassword(u) {
    const answer = await prompt({
      title: `New password for ${u.username}`,
      intro: 'They will be signed out everywhere. Tell them the new password; they can change it in Settings, Account.',
      fields: [
        { name: 'password', label: 'New password', type: 'password', required: true, autocomplete: 'new-password', hint: 'At least 12 characters.' },
        { name: 'again', label: 'New password again', type: 'password', required: true, autocomplete: 'new-password' },
      ],
      submitLabel: 'Set password',
    });
    if (!answer) return;
    if (answer.password.length < 12) { toast('The password needs at least 12 characters. Nothing was changed.', { kind: 'error' }); return; }
    if (answer.password !== answer.again) { toast('The two passwords are different. Nothing was changed.', { kind: 'error' }); return; }
    const out = await run(null, () => api.patch(path(u), { password: answer.password }, { ifMatch: u }),
      { done: `New password set for ${u.username}. They were signed out everywhere.`, onError: onError(u) });
    if (out) refresh();
  }

  async function resetTwoFactor(u) {
    const ok = await confirm({
      title: `Turn off two-factor for ${u.username}?`,
      consequence: 'They can sign in with only their password until they turn it on again, and they are signed out everywhere. Do this when they lost their phone.',
      confirmLabel: 'Turn off two-factor',
    });
    if (!ok) return;
    const out = await run(null, () => api.patch(path(u), { totp: false }, { ifMatch: u }),
      { done: `Two-factor is off for ${u.username}. They were signed out everywhere.`, onError: onError(u) });
    if (out) refresh();
  }

  async function remove(u) {
    const ok = await confirm({
      title: `Remove ${u.username}?`,
      consequence: `${u.username} can't sign in any more, and their sessions and API tokens stop working at once. This can't be undone.`,
      confirmLabel: 'Remove',
    });
    if (!ok) return;
    const out = await run(null, () => api.del(path(u)), { done: `Removed ${u.username}`, onError: (err) => { toast(err); refresh(); } });
    if (out) refresh();
  }

  function row(u) {
    const self = u.id === myId;
    const actions = self
      ? h('a.btn', { href: '#/settings/account' }, 'Your account')
      : u.role === 'owner'
        ? null
        : menu('More', [
          { label: 'Change role…', onSelect: () => changeRole(u) },
          { label: 'Set a new password…', onSelect: () => setPassword(u) },
          u.totp ? { label: 'Turn off two-factor…', danger: true, onSelect: () => resetTwoFactor(u) } : null,
          { label: `Remove ${u.username}…`, danger: true, onSelect: () => remove(u) },
        ], { ariaLabel: `More for ${u.username}` });
    return h('li',
      lines(
        h('div.row', h('strong', u.username || u.id), badge(roleLabel(u.role), u.role === 'owner' ? 'accent' : undefined),
          self ? badge('You') : null, u.totp ? badge('Two-factor on', 'ok') : badge('No two-factor')),
        h('span.small.muted', [
          u.createdAt ? `Added ${day(u.createdAt)}` : null,
          u.lastLoginAt ? `last signed in ${ago(u.lastLoginAt)}` : 'never signed in',
        ].filter(Boolean).join(' · '))),
      actions);
  }

  show(await api.all('/api/v1/users'));
  if (!life.alive) return;
  mount(panel, h('div.stack',
    card('Users', h('p.muted', 'Everyone who can sign in, and what they may do.'), box),
    addUserCard(refresh)));
}

function addUserCard(onAdded) {
  const username = h('input', { type: 'text', name: 'username', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', maxlength: 64 });
  const password = h('input', { type: 'password', name: 'password', autocomplete: 'new-password' });
  const group = uid('role');
  const radios = ASSIGNABLE.map((r) => h('input', { type: 'radio', name: group, value: r, checked: r === 'operator' }));
  const message = h('div', { 'aria-live': 'polite' });
  const submit = h('button.btn.primary', { type: 'submit' }, 'Add user');
  const form = h('form', { novalidate: true },
    field('Username', username, { hint: 'Lower-case letters, digits, dots, dashes and underscores. They sign in with it.' }),
    field('Password', password, { hint: 'At least 12 characters. Tell them the password; they can change it in Settings, Account.' }),
    h('fieldset', h('legend', 'Role'), radios.map((input, i) => choiceRow(input, h('strong', roleLabel(ASSIGNABLE[i])), ROLES[ASSIGNABLE[i]].text))),
    message,
    h('div.form-actions', submit));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    mount(message);
    const name = username.value.trim().toLowerCase();
    const role = radios.find((r) => r.checked)?.value;
    const problems = [];
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(name)) problems.push('Choose a username: lower-case letters, digits, dots, dashes and underscores.');
    if (password.value.length < 12) problems.push('The password needs at least 12 characters.');
    if (!role) problems.push('Choose a role.');
    if (problems.length) {
      mount(message, notice(problems.join(' '), 'danger'));
      return;
    }
    const out = await run(submit, () => api.post('/api/v1/users', { username: name, password: password.value, role }),
      { done: (u) => `Added ${u?.username || name} as ${roleLabel(u?.role || role).toLowerCase()}` });
    if (!out) return;
    username.value = '';
    password.value = '';
    for (const r of radios) r.checked = r.value === 'operator';
    onAdded();
  });
  return card('Add a user', form);
}

// ---- API tokens (07 §7.5) ----------------------------------------------------------------------
async function tokensTab(panel, ctx, life) {
  // Whoever manages users (the owner) also sees everyone else's tokens, to revoke one that leaked
  // or belongs to someone who left: GET /api/v1/tokens?all=true.
  const admin = ctx.can('users:admin');
  // Under Relay Pro's header a token is made in Relay Pro's settings, one for the whole product:
  // here only the ones made before are listed, to revoke.
  const inRelay = throughRelay(ctx.session);
  const read = async () => {
    const [own, all] = await Promise.all([api.all('/api/v1/tokens'), admin ? api.all('/api/v1/tokens', { query: { all: 'true' } }) : []]);
    const ownIds = new Set(own.map((t) => t.id));
    return { own, others: all.filter((t) => !ownIds.has(t.id)) };
  };
  let { own: tokens, others } = await read();
  if (!life.alive) return;
  const mine = ctx.session?.scopes || [];
  const box = h('div');
  const othersBox = h('div');
  const formCard = inRelay ? null : h('section.card', { hidden: true });
  let oldCard; // inRelay: the tokens made here before, gone from the page once the last is revoked

  const show = () => {
    if (oldCard) oldCard.hidden = !tokens.length;
    mount(box, tokens.length
      ? h('ul.list', tokens.map((t) => row(t)))
      : empty('No API tokens', `A token lets an app, like a Stream Deck or a chat bot, use ${thisPlatform()} without your password.`));
    mount(othersBox, others.length
      ? h('ul.list', others.map((t) => row(t, { whose: true })))
      : h('p.muted', 'Nobody else has an API token.'));
  };
  async function refresh() {
    try {
      ({ own: tokens, others } = await read());
      if (life.alive) show();
    } catch (err) {
      if (life.alive) toast(err);
    }
  }

  async function revoke(t, whose) {
    const ok = await confirm({
      title: `Revoke "${t.name}"${whose && t.user ? ` of ${t.user}` : ''}?`,
      consequence: whose ? `Apps ${t.user || 'its owner'} uses with this token will stop working.` : 'Apps using this token will stop working.',
      confirmLabel: 'Revoke',
    });
    if (!ok) return;
    const out = await run(null, () => api.del(`/api/v1/tokens/${api.seg(t.id)}`), { done: `Token "${t.name}" revoked` });
    if (out) refresh();
  }

  function row(t, { whose } = {}) {
    const scopes = Array.isArray(t.scopes) ? t.scopes : [];
    const expired = t.expiresAt && Date.parse(t.expiresAt) <= Date.now();
    const everything = !whose && scopes.length && mine.length && mine.every((s) => scopes.includes(s));
    const name = t.name || 'Unnamed token';
    return h('li',
      lines(
        h('div.row', h('strong', name), whose ? badge(t.user ? `Belongs to ${t.user}` : 'Belongs to no account') : null, expired ? badge('Expired', 'danger') : null),
        h('div.row', everything ? badge('Everything you can do') : scopes.map((s) => h('span.badge', { title: s }, SCOPE_SHORT[s] || s))),
        h('span.small.muted', [
          t.createdAt ? `Created ${day(t.createdAt)}` : null,
          t.expiresAt ? `${expired ? 'expired' : 'expires'} ${day(t.expiresAt)}` : 'never expires',
          t.lastUsedAt ? `last used ${ago(t.lastUsedAt)}` : 'never used',
          Array.isArray(t.ips) && t.ips.length ? `only from ${t.ips.join(', ')}` : null,
        ].filter(Boolean).join(' · '))),
      menu('More', [{ label: 'Revoke…', danger: true, onSelect: () => revoke(t, whose) }], { ariaLabel: `More for token ${name}${whose && t.user ? ` of ${t.user}` : ''}` }));
  }

  if (inRelay) {
    // Relay Pro's Settings page is its admins'; anyone else asks one of them.
    const mayOpen = opensRelaySettings(ctx.session);
    if (tokens.length) oldCard = card('Older tokens', h('p.muted', 'Made here before. They keep working; revoke the ones you no longer use.'), box);
    show();
    // On the one Settings page the API tab is beside this one: said here only to someone who came
    // to the old address for tokens.
    const pointer = !ctx.proShell || ctx.params?.tab === 'tokens';
    mount(panel, h('div.stack',
      !pointer ? null : card('API tokens',
        h('p', `API tokens are made in ${productName()}'s settings, for the whole product: streams, chat, overlays and shows.`),
        mayOpen ? h('a.btn.primary', { href: `${relaySettings('api')}#api-tokens` }, 'Open API settings') : h('p.muted', 'Ask an administrator for one.')),
      oldCard,
      admin && others.length ? card('Everyone else\'s tokens', h('p.muted', 'The tokens of the other people who sign in here. Revoke one that leaked, or that belongs to someone who no longer helps run the show.'), othersBox) : null));
    return;
  }

  const newButton = h('button.btn.primary', { type: 'button' }, 'New token');
  const form = tokenForm(mine, {
    onCreated: async (created) => {
      formCard.hidden = true;
      refresh();
      await secretDialog(created);
      toast(`Token "${created.name}" created`);
      if (life.alive) newButton.focus();
    },
    onCancel: () => { formCard.hidden = true; newButton.focus(); },
  });
  newButton.addEventListener('click', () => {
    formCard.hidden = false;
    form.querySelector('input')?.focus();
  });
  mount(formCard, h('h2', 'New API token'), form);
  show();
  mount(panel, h('div.stack', headed('Your API tokens', newButton, box), formCard,
    admin ? card('Everyone else\'s tokens', h('p.muted', 'The tokens of the other people who sign in here. Revoke one that leaked, or that belongs to someone who no longer helps run the show.'), othersBox) : null));
}

function tokenForm(mine, { onCreated, onCancel }) {
  const have = new Set(mine);
  const name = h('input', { type: 'text', name: 'name', maxlength: 80, autocomplete: 'off' });
  const boxes = [];
  const groups = SCOPE_GROUPS.map(([title, scopes]) => {
    const rows = scopes.filter(([id]) => have.has(id)).map(([id, text]) => {
      const input = h('input', { type: 'checkbox', value: id });
      boxes.push(input);
      return choiceRow(input, typeof text === 'function' ? text() : text);
    });
    return rows.length ? h('div', h('h3', title), rows) : null;
  });
  const days = h('input', { type: 'number', name: 'days', min: 1, max: 3650, step: 1, value: '90', inputmode: 'numeric' });
  const never = h('input', { type: 'checkbox', name: 'never' });
  never.addEventListener('change', () => { days.disabled = never.checked; });
  const ips = h('input', { type: 'text', name: 'ips', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', placeholder: exampleRange() });
  const message = h('div', { 'aria-live': 'polite' });
  const submit = h('button.btn.primary', { type: 'submit' }, 'Create token');
  const form = h('form', { novalidate: true },
    field('Name', name, { hint: 'What it\'s for, like "Stream Deck" or "Chat bot".' }),
    h('fieldset', h('legend', 'What it can do'),
      h('p.muted.small', 'Choose only what the app needs. A token can never do more than you can.'),
      groups),
    field('Expires after (days)', days, { hint: 'From 1 to 3650 days.' }),
    choiceRow(never, 'Never expires'),
    field('Only from these addresses (optional)', ips, { hint: `Addresses or ranges separated by commas, like ${exampleAddress()} or ${exampleRange()}. Empty: any address.` }),
    message,
    h('div.form-actions', h('button.btn', { type: 'button', onclick: () => { reset(); onCancel(); } }, 'Cancel'), submit));

  function reset() {
    name.value = '';
    for (const b of boxes) b.checked = false;
    days.value = '90';
    days.disabled = false;
    never.checked = false;
    ips.value = '';
    mount(message);
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    mount(message);
    const problems = [];
    const label = name.value.trim();
    if (!label) problems.push('Give the token a name.');
    const scopes = boxes.filter((b) => b.checked).map((b) => b.value);
    if (!scopes.length) problems.push('Choose at least one thing it can do.');
    let expiresInDays;
    if (!never.checked) {
      expiresInDays = Number(days.value);
      if (!Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > 3650) problems.push('Expiry is a whole number of days from 1 to 3650, or tick "Never expires".');
    }
    const ipList = ips.value.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
    if (problems.length) {
      mount(message, notice(problems.join(' '), 'danger'));
      return;
    }
    const body = { name: label, scopes, ...(expiresInDays ? { expiresInDays } : {}), ...(ipList.length ? { ips: ipList } : {}) };
    const out = await run(submit, () => api.post('/api/v1/tokens', body));
    if (!out) return;
    reset();
    onCreated(out);
  });
  return form;
}

// A new token's secret, once.
async function secretDialog(created) {
  const id = uid('secret');
  await dialog({
    title: 'Copy your new token',
    body: h('div',
      h('p', `"${created?.name || 'The token'}" is ready.`),
      notice('Copy it now: it won\'t be shown again.', 'warn'),
      h('label.sr-only', { for: id }, 'Your new token'),
      copyField(created?.token || '', { label: 'Copy', copied: 'Token copied', id }),
      h('p.muted.small', 'Paste it into the app that needs it. Anyone who has it can do what it allows: keep it private, and revoke it here if it leaks.')),
    actions: [{ label: 'I copied it', value: true, kind: 'primary' }],
    dismissable: false,
  });
}

// ---- Integrations: GitHub (04 §4.13, 07 §7.7) --------------------------------------------------
// The token templates from a private GitHub repository are installed and updated with. Whoever
// installs templates (templates:write) sees whether one is used and tests a repository; only the
// owner (system:admin) saves, replaces or removes it. A saved token is never shown again.
const TOKEN_PAGE = 'https://github.com/settings/personal-access-tokens/new';
const APPS_PAGE = 'https://github.com/settings/developers';

async function integrationsTab(panel, ctx, life) {
  let status = await api.get('/api/v1/integrations/github');
  if (!life.alive) return;
  const owner = ctx.can('system:admin');
  const body = h('div.stack');
  const deviceBox = h('div', { 'aria-live': 'polite' });
  let stopPoll;
  let stopCount;
  const stopDevice = () => { stopPoll?.(); stopPoll = undefined; clearInterval(stopCount); stopCount = undefined; };
  const reload = async () => {
    status = await api.get('/api/v1/integrations/github');
    if (life.alive) draw();
  };

  function state() {
    const saved = status?.saved;
    if (status?.using === 'saved' && saved) {
      return [
        statusLine('ok', 'Connected', h('strong', `Connected as @${saved.login || 'unknown'}`),
          ` · saved ${day(saved.savedAt)}${saved.savedBy ? ` by ${saved.savedBy}` : ''}${saved.method === 'device' ? ' · signed in with GitHub' : ''}`),
        h('p.small.muted', `${usingText(status)}, for installing templates and checking them for updates.${status.env ? ' The server\'s SKP_GITHUB_TOKEN is set too; the token saved here is used instead.' : ''}`),
      ];
    }
    if (status?.using === 'env') {
      return [
        statusLine('ok', 'Connected', h('strong', usingText(status)), '.'),
        h('p.small.muted', 'Save a token here to use another one: it is used instead.'),
      ];
    }
    return [statusLine(undefined, 'Not connected', h('strong', `${usingText(status)}.`), ' Connect GitHub to install templates from a private repository and keep them updated.')];
  }

  function tokenForm({ replacing } = {}) {
    const input = h('input', { type: 'password', name: 'github-token', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', placeholder: 'github_pat_…' });
    const message = h('div', { 'aria-live': 'polite' });
    const save = h('button.btn.primary', { type: 'submit' }, replacing ? 'Save new token' : 'Save');
    const form = h('form', { novalidate: true },
      field('GitHub token', input, { hint: 'It is checked with GitHub, then kept encrypted on this server. It is never shown again, here or anywhere.' }),
      message,
      h('div.form-actions', replacing ? h('button.btn', { type: 'button', onclick: () => draw() }, 'Cancel') : null, save));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      mount(message);
      const token = input.value.trim();
      if (!token) { mount(message, notice('Paste the token GitHub showed you.', 'danger')); input.focus(); return; }
      const out = await run(save, () => api.put('/api/v1/integrations/github/token', { token }), {
        onError: (err) => mount(message, notice(err.message, 'danger')),
      });
      input.value = '';
      if (!out || !life.alive) return;
      status = out;
      toast(`GitHub connected as @${out.saved?.login || 'unknown'}`);
      draw();
    });
    return h('div',
      form,
      h('details.more',
        h('summary', 'How to make a token'),
        h('ol',
          h('li', 'On GitHub, open ', h('a', { href: TOKEN_PAGE, target: '_blank', rel: 'noopener noreferrer' }, 'Fine-grained personal access tokens → Generate new token'), '.'),
          h('li', `Give it a name ("${overlayName()} templates") and an expiry.`),
          h('li', 'Repository access: Only select repositories, and choose the template\'s repository (for a repository of an organisation, choose the organisation as Resource owner first).'),
          h('li', 'Repository permissions: Contents: Read-only. Metadata: Read-only is added by itself.'),
          h('li', 'Generate it, copy it, and paste it above.')),
        h('p.small.muted', 'A classic token with the repo scope works too, but can read every repository you can.')));
  }

  async function disconnect() {
    const ok = await confirm({
      title: 'Disconnect GitHub?',
      consequence: `Templates from private repositories can't be installed or updated any more${status?.env ? ' with this token (the server\'s SKP_GITHUB_TOKEN is used instead)' : ''}. Installed templates and overlays keep working. The token still works on GitHub until you delete it there.`,
      confirmLabel: 'Disconnect',
    });
    if (!ok) return;
    const out = await run(null, () => api.del('/api/v1/integrations/github/token'), { done: 'GitHub disconnected' });
    if (out && life.alive) { status = out; draw(); }
  }

  // Signing in with GitHub (the device flow): a code to enter at github.com/login/device.
  function countdownTo(iso) {
    const left = h('span.countdown');
    const update = () => {
      const ms = Date.parse(iso) - api.serverNow();
      left.textContent = ms > 0 ? `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}` : 'no time';
    };
    update();
    clearInterval(stopCount);
    stopCount = setInterval(() => { if (life.alive) update(); else stopDevice(); }, 1000);
    return left;
  }

  function showDevice(d) {
    stopDevice();
    const code = String(d.userCode || '');
    const cancel = h('button.btn', { type: 'button' }, 'Cancel');
    cancel.addEventListener('click', async () => {
      stopDevice();
      await run(cancel, () => api.del('/api/v1/integrations/github/device'));
      if (life.alive) drawDevice();
    });
    mount(deviceBox,
      h('p', 'On any device, open ', h('a', { href: d.verificationUri, target: '_blank', rel: 'noopener noreferrer' }, d.verificationUri), ', sign in to GitHub, and enter this code:'),
      h('p.device-code', { 'aria-label': `Code ${code.split('').join(' ')}` }, code),
      h('p.small.muted', 'Waiting for you to approve it on GitHub. The code works for ', countdownTo(d.expiresAt), '.'),
      h('div.row', h('button.btn', { type: 'button', onclick: () => copy(code, 'Code copied') }, 'Copy code'), cancel));
    stopPoll = every(2000, async () => {
      if (!life.alive) { stopDevice(); return; }
      const s = await api.get('/api/v1/integrations/github/device');
      if (!life.alive || s.status === 'pending' || s.status === 'saving') return;
      stopDevice();
      if (s.status === 'connected') {
        toast(`GitHub connected as @${s.login || 'unknown'}`);
        await reload();
        return;
      }
      drawDevice(s.message || 'Signing in didn\'t finish. Start again.');
    });
  }

  function drawDevice(problem) {
    if (!owner || !status?.clientId) { mount(deviceBox); return; }
    const go = h('button.btn', { type: 'button' }, 'Sign in with GitHub');
    go.addEventListener('click', async () => {
      const out = await run(go, () => api.post('/api/v1/integrations/github/device', {}), { onError: (err) => drawDevice(err.message) });
      if (out && life.alive) showDevice(out);
    });
    mount(deviceBox,
      problem ? notice(problem, 'danger') : null,
      h('p.muted', `Or sign in on GitHub instead of making a token: GitHub shows the account and asks you to approve. This gives ${thePlatform()} the repo scope: it can read every repository your account can.`),
      h('div.row', go));
  }

  function appForm() {
    const input = h('input', { type: 'text', name: 'client-id', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', value: status?.clientIdFrom === 'saved' ? status.clientId : '', placeholder: status?.clientIdFrom === 'env' ? status.clientId : 'Ov23li…' });
    const save = h('button.btn', { type: 'submit' }, 'Save client ID');
    const form = h('form', { novalidate: true },
      field('OAuth app client ID', input, { hint: status?.clientIdFrom === 'env' ? 'Set on the server (SKP_GITHUB_CLIENT_ID). One saved here is used instead.' : 'Empty removes it.' }),
      h('div.form-actions', save));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const clientId = input.value.trim() || null;
      const out = await run(save, () => api.put('/api/v1/integrations/github/app', { clientId }), { done: clientId ? 'Client ID saved: Sign in with GitHub is ready' : 'Client ID removed' });
      if (out && life.alive) { status = out; draw(); }
    });
    return h('details.more',
      h('summary', status?.clientId ? 'The GitHub app for signing in' : 'Set up Sign in with GitHub (optional)'),
      h('p.small', 'Signing in with GitHub needs an OAuth app of your own, once: on GitHub open ', h('a', { href: APPS_PAGE, target: '_blank', rel: 'noopener noreferrer' }, 'Settings → Developer settings → OAuth Apps'),
        `, choose New OAuth App (any name; homepage and callback URL can be ${thisPlatform()}'s address), tick Enable Device Flow, register it, and copy its Client ID here. No client secret is needed.`),
      form);
  }

  function draw() {
    const saved = status?.using === 'saved' && status?.saved;
    const formBox = h('div');
    const replace = () => {
      mount(formBox, tokenForm({ replacing: true }));
      formBox.querySelector('input')?.focus();
    };
    const actions = owner && saved
      ? [h('button.btn', { type: 'button', onclick: replace }, 'Replace token'),
        menu('More', [{ label: 'Disconnect…', danger: true, onSelect: disconnect }], { ariaLabel: 'More for GitHub' })]
      : [];
    if (owner && !saved) mount(formBox, tokenForm());
    mount(body,
      h('div.card-head', h('h2', 'GitHub'), h('div.actions', actions)),
      h('p.muted', `For templates shipped as releases of a private GitHub repository: ${thisPlatform()} installs them, and checks them for updates, with a token you give it here.`),
      state(),
      formBox,
      owner ? deviceBox : h('p.small.muted', 'Only the owner can connect or disconnect GitHub.'),
      owner ? appForm() : null);
    if (owner && !stopPoll) {
      if (status?.device?.status === 'pending') showDevice(status.device);
      else drawDevice();
    }
  }

  // Test a repository: can it be read, and its releases (nothing is installed).
  const repo = h('input', { type: 'text', name: 'repo', inputmode: 'url', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', placeholder: 'owner/name' });
  const tester = repoTest({ input: repo, here: true });
  repo.addEventListener('input', () => tester.reset());
  repo.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); tester.button.click(); } });
  const testCard = card('Test a repository',
    h('p.muted', `Check that ${thisPlatform()} can read a repository, and see its releases. Nothing is installed.`),
    h('div.inline-form', field('GitHub repository (owner/name)', repo), tester.button),
    tester.results);

  draw();
  mount(panel, h('div.stack', h('section.card', body), testCard));
  return undefined;
}

// The addresses apps (the CTD OBS plugin, through CTD Relay) open the overlays at, and which one
// they use unless told otherwise (system/info appAddresses: app.js shareBase).
function appAddressRows(a) {
  if (!a || typeof a !== 'object') return [];
  if (a.problem) return [['Overlay address for apps', a.problem]];
  const tag = (kind) => (a.default === kind ? [' ', badge('default for apps', 'ok')] : []);
  // Relay Max (a.builtin: app.js shareBase): its OBS runs on this server and needs no address
  // set. With none for the local network, that is said instead of what to set.
  const noLocal = a.builtin ? 'Not set. Only a video program on another computer needs it.' : a.localProblem || 'Not set (SKP_HOSTS)';
  return [
    ['Overlays on your network', a.local ? [h('code', a.local), ...tag('local')] : noLocal],
    ['Overlays on the internet', a.public ? [h('code', a.public), ...tag('public')] : `Not set: set SKP_PUBLIC_URL (https://) for ${farProgram()} outside your network`],
  ];
}

// ---- Security & exposure (07 §7.8; read only) --------------------------------------------------
// Not through Relay Pro (securityMoved): who can reach it and HTTPS are set in Relay Pro's settings.
async function securityTab(panel, ctx, life) {
  const info = await api.get('/api/v1/system/info');
  if (!life.alive) return;
  const mode = info?.exposure;
  const about = EXPOSURE[mode] || { title: mode ? `"${mode}"` : 'Unknown', text: '' };
  const me = ctx.session?.user || {};
  const tls = Boolean(info?.capabilities?.tls);
  const https = location.protocol === 'https:';
  const needsTwoFactor = (mode === 'public' || info?.plainInternet) && !me.totp && (me.role === 'owner' || me.role === 'admin');

  mount(panel, h('div.stack',
    card('Who can reach this platform',
      h('p.row', badge(mode || 'unknown', mode === 'public' ? 'warn' : 'ok'), h('strong', about.title)),
      about.text ? h('p', inMaxWords(about.text)) : null,
      info?.plainInternet ? notice('Also open to the internet without encryption (SKP_ALLOW_PLAIN_INTERNET, for a port forward): from outside your network, passwords and overlay links cross the internet unencrypted. Turn on two-factor, and move to HTTPS (a tunnel and SKP_EXPOSURE=public) when you can.', 'warn') : null,
      needsTwoFactor ? notice(h('span', 'You don\'t have two-factor on yet. ', h('a', { href: '#/settings/account' }, 'Turn it on in Account'), '.'), 'warn') : null,
      kv([
        ['Exposure', h('code', mode || 'unknown')],
        ['Public address', info?.publicUrl ? h('a', { href: info.publicUrl, rel: 'noopener' }, info.publicUrl) : 'Not set (only needed for the internet)'],
        ...appAddressRows(info?.appAddresses),
        ['HTTPS', tls ? 'On: this platform has its own certificate' : mode === 'public' ? 'From the reverse proxy in front of it' : 'Off: traffic stays on this computer or your network'],
        ['This connection', `${https ? 'Encrypted (HTTPS)' : 'Not encrypted (HTTP)'} to ${location.host}`],
      ])),
    card('How to change it',
      h('p', 'Exposure is set when the platform starts: on its command line, in its environment, or in config.json in its config directory. Change it, then restart the platform.'),
      kv(OPTIONS.map(([label, flag, env]) => [label, [h('code', flag), ' or ', h('code', env)]])),
      spaced(h('h3', 'Examples')),
      command('Phones on your Wi-Fi can reach it', 'npm start -- --exposure lan'),
      command('The same, as an environment variable (Docker, a NAS)', 'SKP_EXPOSURE=lan'),
      command('The internet, with its own certificate', 'npm start -- --exposure public --public-url https://overlays.example.com --tls-cert cert.pem --tls-key key.pem'),
      h('p.muted.small', 'The internet needs HTTPS: a certificate (--tls-cert and --tls-key), or a reverse proxy such as Caddy that serves HTTPS, named with --trust-proxy and its address.'))));
}

// ---- Audit log (audit:read; 07 §7.12) ----------------------------------------------------------
async function auditTab(panel, ctx, life) {
  const PAGE = 50;
  let filter = '';
  let next;
  const list = h('ul.list');
  const more = h('button.btn', { type: 'button', hidden: true }, 'Load more');
  const status = h('p.muted.small', { 'aria-live': 'polite' });
  const box = h('div');

  const row = (e) => {
    const words = ACTIONS[e.action];
    const plain = typeof words === 'function' ? words() : words;
    const target = typeof e.target === 'string' && !INTERNAL_ID.test(e.target) ? e.target : undefined;
    const what = e.details?.username || e.details?.name || target;
    const reason = e.details?.reason ? REASONS[e.details.reason] || e.details.reason : null;
    return h('li', lines(
      h('div.spread', h('strong', plain || e.action),
        h('time.small.muted', { datetime: e.at }, dateTime(e.at))),
      h('span.small.muted', [
        `by ${e.actor || 'unknown'}`,
        what ? `on ${what}` : null,
        reason,
        e.ip ? `IP ${e.ip}` : null,
      ].filter(Boolean).join(' · '))));
  };

  const fetchPage = (cursor) => api.get('/api/v1/system/audit', { query: { limit: PAGE, cursor, action: filter || undefined } });
  const showPage = (page, append) => {
    const items = Array.isArray(page?.items) ? page.items : [];
    if (!append) list.replaceChildren();
    list.append(...items.map(row));
    next = page?.next;
    more.hidden = !next;
    if (!list.children.length) {
      const label = AUDIT_FILTERS.find(([v]) => v === filter)?.[1];
      mount(box, empty('Nothing recorded', filter ? `Nothing of "${label || filter}" in the log. Choose Everything to see what is.` : 'Sign-ins and changes show up here.'));
    } else {
      mount(box, list);
    }
    status.textContent = list.children.length ? `${list.children.length} shown, newest first${next ? '' : '. That\'s all of them'}.` : '';
  };

  more.addEventListener('click', async () => {
    const page = await run(more, () => fetchPage(next));
    if (page && life.alive) showPage(page, true);
  });

  const input = h('select', { name: 'action' }, AUDIT_FILTERS.map(([value, label]) => h('option', { value }, label)));
  const apply = h('button.btn', { type: 'submit' }, 'Show');
  const form = h('form.inline-form', { role: 'search' }, field('What', input), apply);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    filter = input.value;
    const page = await run(apply, () => fetchPage(undefined));
    if (page && life.alive) showPage(page, false);
  });

  showPage(await fetchPage(undefined), false);
  if (!life.alive) return;
  mount(panel, card('Audit log',
    h('p.muted', 'Who did what, and when: sign-ins, users, tokens, overlays and media. Kept 90 days unless set otherwise.'),
    form,
    box,
    status,
    h('div.row', more)));
}

// ---- About -------------------------------------------------------------------------------------
// only: on the one Settings page this is in two places: what a person comes for (the addresses, and
// trouble when there is any) 'first', and what is running 'last', folded away.
async function aboutTab(panel, ctx, life, only) {
  const [infoR, healthR] = await Promise.allSettled([api.get('/api/v1/system/info'), api.get('/api/v1/system/health')]);
  if (!life.alive) return;
  if (infoR.status === 'rejected' && healthR.status === 'rejected') throw infoR.reason;

  // The half these pages are, by the name Relay Pro's settings give it (relay/shared/shell.ts
  // STUDIO_SETTINGS_TITLE): its version and what is in it, not Relay Pro's (its own About has that).
  const platformTitle = () => (inRelayPro() ? 'Overlays and shows' : 'This platform');
  let platform;
  if (infoR.status === 'fulfilled') {
    const info = infoR.value || {};
    const store = info.store || {};
    const caps = info.capabilities || {};
    const counts = info.counts || {};
    const storeName = store.kind === 'sqlite' ? 'SQLite' : store.kind === 'json' ? 'JSON files' : store.kind || 'Unknown';
    platform = card(platformTitle(), kv([
      ['Version', info.version || 'Unknown'],
      ['Standard', info.standard || 'Unknown'],
      ['Running for', duration(info.uptimeS) || 'Unknown'],
      ['Data store', `${storeName}${store.schemaVersion !== undefined ? `, schema version ${store.schemaVersion}` : ''}`],
      ['Video conversion', caps.ffmpeg
        ? `ffmpeg${caps.ffmpegVersion ? ` ${caps.ffmpegVersion}` : ''}: phone videos are converted for ${obsName()}`
        : `ffmpeg not found: phone videos are kept as uploaded, and ${obsName()} may not play them. Install ffmpeg, or set SKP_FFMPEG.`],
      ['Contents', [plural(counts.overlays ?? 0, 'overlay'), plural(counts.shows ?? 0, 'show'), plural(counts.templates ?? 0, 'template')].join(' · ')],
      ['API', h('a', { href: api.url('/api/v1/openapi.json'), target: '_blank', rel: 'noopener' }, 'The API description (OpenAPI)')],
    ]));
  } else {
    platform = card(platformTitle(), notice(infoR.reason?.message || 'It could not load.', 'danger'));
  }

  let health;
  const well = healthR.status === 'fulfilled' && healthR.value?.status === 'ok';
  if (healthR.status === 'fulfilled') {
    const hv = healthR.value || {};
    const ok = hv.status === 'ok';
    const off = Array.isArray(hv.overlaysOffAir) ? hv.overlaysOffAir : [];
    health = card('Health',
      statusLine(ok ? 'ok' : 'warn', ok ? 'All good' : 'Degraded', h('strong', ok ? 'All good' : 'Something needs attention')),
      off.length
        ? [h('p', 'These overlays are off air: their template is missing. Install it again, or move them to another template.'),
          h('ul', off.map((slug) => h('li', h('a', { href: `#/overlays/${encodeURIComponent(slug)}` }, slug))))]
        : !ok ? h('p', `${inRelayPro() ? 'It' : 'The platform'} reports "${hv.status || 'unknown'}".`) : null);
  } else {
    health = card('Health', notice(healthR.reason?.message || 'It could not load.', 'danger'));
  }

  // Through Relay Pro there is no Security tab, where these are otherwise: the addresses OBS is
  // given for the overlays are the Studio's own (SKP_HOSTS, SKP_PUBLIC_URL) and shown nowhere else.
  const addresses = throughRelay(ctx.session) && infoR.status === 'fulfilled' ? appAddressRows(infoR.value?.appAddresses) : [];
  if (only === 'last') {
    mount(panel, h('details.more', h('summary', 'Technical details'), h('div.stack', platform)));
    return;
  }
  mount(panel, h('div.stack', only && well ? null : health, only ? null : platform,
    addresses.length ? card('Overlay addresses', h('p.muted', `Where ${obsName()}, or another app, opens the overlays.`), kv(addresses)) : null));
}
