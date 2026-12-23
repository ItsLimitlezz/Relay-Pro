// The streaming profile on screen, for the pages (Relay Pro's header has the switcher, as on
// Relay's own pages: pro-shell.js says here which one it is). Under that header Live, Shows and
// Overlays are of that profile too: they show what it feeds, say which profile it is, and count
// what only other profiles feed, one click away. On its own, and until Relay has said its
// profiles, there is no profile and every page shows everything, as it always did.
import { h, mount } from './dom.js';

let current; // { id, name, color, known: [every profile's id] }
const listeners = new Set();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export const profileOnScreen = () => current;
export function setProfileOnScreen(profile) {
  if (same(current, profile)) return;
  current = profile;
  for (const fn of [...listeners]) fn();
}
export function onProfileChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// Whether a stream (a show's or an overlay's `stream`) is this profile's: the profile feeds it, by
// the connection built in (another server's profiles can have the same ids: "default"), or
// no profile of Relay's does (nothing says whose it is, so no profile hides it).
export function ofProfile(stream, profile = current) {
  if (!profile) return true;
  const feeding = (Array.isArray(stream?.profiles) ? stream.profiles : []).filter((p) => p?.builtIn === true).map((p) => p.profile).filter((id) => profile.known.includes(id));
  return !feeding.length || feeding.includes(profile.id);
}

// The line under a page's title: "Profile: Main", as Relay's pages have it, and what is not shown.
// → { el, all(), update(hidden) }: hidden: how many are left out now, all(): whether the person
// asked for every profile's (then none is left out). onToggle(): they asked, or asked back.
export function profileBar({ onToggle }) {
  const el = h('div.row.profile-bar', { hidden: true });
  let all = false;
  let key;
  const toggle = h('button.btn.small', { type: 'button', onclick: () => { all = !all; onToggle(); } });
  const tag = h('span.pro-profile-tag', { title: 'Streaming profile shown on this page (switch it in the top bar)' });
  return {
    el,
    all: () => all,
    update(hidden) {
      const next = JSON.stringify([current, hidden, all]);
      if (next === key) return;
      key = next;
      el.hidden = !current;
      if (!current) return;
      const dot = h('span.pro-profile-dot', { 'aria-hidden': 'true' });
      if (current.color) dot.style.setProperty('background', current.color);
      else dot.classList.add('is-empty');
      mount(tag, dot, h('span.pro-muted', 'Profile:'), h('strong', all ? 'Every profile' : current.name));
      toggle.textContent = all ? `Only ${current.name}` : `Show ${hidden} from other profiles`;
      if (!el.firstChild) el.append(tag, toggle); // the button keeps its focus
      toggle.hidden = !all && !hidden;
    },
  };
}
