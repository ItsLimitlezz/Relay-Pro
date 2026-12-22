// Relay Max: "Add to the Switcher". In Relay Max the picture is put together on the server, in
// the Switcher, and the Studio runs beside it. So nobody copies an overlay's URL there: one button
// asks Relay to put the overlay into the scene that is on air, as a source at the overlay's own
// size, on top. Relay's server does it (docs/relay-pro/OBS.md → Overlays in the Switcher): this
// page sends the overlay's id and nothing else, never a URL, a size or a scene's settings.
//
// Whether there is such a button comes with Relay's header (pro-shell.js readShell: the shell's
// "videoOverlays", Relay Max only, while video runs there and for the people who may use it).
// Without it (Relay Pro, CTD Overlay on its own) switcherPlace() is null and nothing here is drawn.

import { h, mount, notice, run } from './dom.js';
import { switcherName } from './names.js';

// How Relay's own pages send a change (the shell's logout.csrf says the same): the session's
// token, read fresh, in a header.
const CSRF = { from: '/api/auth/me', field: 'csrfToken', header: 'x-csrf-token' };

let place = null;

// app.js sets it with the header: shell is readShell()'s answer, or nothing.
export function setSwitcher(shell) {
  const path = shell?.edition === 'max' ? shell.videoOverlays?.path : undefined;
  const name = shell?.words?.switcher;
  place = path && name
    ? { path, name, page: shell.nav?.find((item) => item.id === 'obs')?.href, csrf: shell.logout?.csrf || CSRF }
    : null;
}

// { path, name, page?, csrf } while Relay Max offers to add overlays to its Switcher; else null.
export const switcherPlace = () => place;

// One sentence for a person from Relay's answer to a refused request.
function refusal(status, body, name) {
  if (status === 401) return 'You are signed out. Sign in again, then add it.';
  if (body?.code === 'csrf') return 'This page is out of date. Reload it, then add it again.';
  const said = typeof body?.error === 'string' ? body.error.trim().slice(0, 300) : '';
  return said || `The ${name} did not answer. Try again in a moment.`;
}

// Asks Relay to add the overlay: { result: 'added' | 'already', scene }. Throws with a sentence
// for the person when it could not.
async function add(id) {
  const { path, name, csrf } = place;
  const unreachable = () => new Error(`The ${name} could not be reached. Check the connection and try again.`);
  const ask = async (url, init = {}) => {
    try {
      return await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...init, headers: { accept: 'application/json', ...init.headers } });
    } catch {
      throw unreachable();
    }
  };
  const me = await ask(csrf.from);
  if (me.status === 401) throw new Error(refusal(401));
  const token = me.ok ? (await me.json().catch(() => null))?.[csrf.field] : undefined;
  const res = await ask(`${path}/${encodeURIComponent(id)}/add`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(typeof token === 'string' && token ? { [csrf.header]: token } : {}) },
    body: '{}',
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(refusal(res.status, body, name));
  if ((body?.result !== 'added' && body?.result !== 'already') || typeof body.scene !== 'string') throw unreachable();
  return { result: body.result, scene: body.scene.slice(0, 200) };
}

// The card that puts an overlay on stream, on its own page and on Live: the button in Relay Max;
// the URLs to copy in Relay Pro and on its own. In Relay Max while there is no button (video is
// off, or it isn't this person's to do) the URLs are there, for the only program they are for: one on
// another computer.
export const addCard = (overlay, manual) => (place ? switcherCard(overlay, manual)
  : h('section.card.stack', h('h2', switcherName() ? 'For another computer' : 'Add to OBS'), manual));

// The card with the button: the button, what happened, and a way to pick another scene.
// manual: what the page shows for OBS on another computer (the URLs to copy), kept below, closed.
function switcherCard(overlay, manual) {
  const { name, page } = place;
  const said = h('div', { 'aria-live': 'polite', dataset: { switcherResult: '' } });
  const open = () => (page ? [' ', h('a', { href: page }, `Open the ${name}`)] : []);
  const button = h('button.btn.primary', { type: 'button', dataset: { switcherAdd: '' }, onclick: () => run(button, async () => {
    mount(said, null);
    const done = await add(overlay.id);
    mount(said, notice(done.result === 'added'
      ? [`Added to "${done.scene}" in the ${name}, on top.`, ...open()]
      : [`It is already in "${done.scene}" in the ${name}. Nothing was added.`, ...open()], done.result === 'added' ? 'ok' : undefined));
  }, { onError: (err) => mount(said, notice(err?.message || `The ${name} could not add it.`, 'danger')) }) }, `Add to the ${name}`);
  return h('section.card.stack', { dataset: { switcherCard: '' } },
    h('h2', `Add to the ${name}`),
    h('p', `Puts this overlay into the scene that is on air in the ${name}, at its own size, on top of what is there.`),
    h('div.inline-form', button, page ? h('a', { href: `${page}#add-overlay=${encodeURIComponent(overlay.id)}` }, `Choose a scene in the ${name}`) : null),
    said,
    h('details.group',
      h('summary', 'For another computer'),
      h('div.group-body.stack',
        h('p.small.muted', `Only for a video program that runs somewhere else. The ${name} needs none of this.`),
        manual)));
}
