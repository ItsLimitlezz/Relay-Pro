# Admin UI conventions

The admin UI (standard 08) is plain ES modules, no build step and no dependencies, served from this
directory by `src/http/ui.js` (`GET /` is `index.html`, `GET /ui/<file>` everything else, all
`no-store`). It talks to the platform **only** through the public API (03), signed in with the
session cookie like any other client.

It works at `/` and behind a proxy that serves the platform under a path (`SKP_BASE_PATH`, Relay
Pro's `/studio/`): `index.html` loads its files by relative URLs, and `api.js` prefixes every API
path with `BASE`, the page's own path (`api.url(path)` for a link). Overlay pages, the SDK and media
(`/o/`, `/sdk/`, `/media/`) keep their root addresses: they are permanent, and such a proxy serves
them at its root too.

## Files

| File | What it is |
|---|---|
| `index.html` | The shell: header, navigation, `<main data-view>`, the toast region. |
| `styles.css` | Design tokens (`:root` custom properties) and every class the pages use, on Relay Pro's design system (below). |
| `app.js` | Session, preferences, the hash router, the error boundary; which header is shown. |
| `pro-shell.js` | Relay Pro's page frame (header, banner, footer), drawn from Relay's `GET /api/pro/shell` and `GET /api/pro/status` when the UI is opened through Relay Pro (below); and what this browser remembers of it (`recall`, `remember`, `forget`). |
| `sections.js` | Relay Max only: the Library's tabs and the sections of the one Settings, drawn beside the pages here that are part of them (`sectionsAt`, `framePage`), from the shell's `files` and `settings`. Relay's own pages draw the same (`relay/web/src/components/SectionFrame.tsx`); the "SECTIONS" block of `styles.css` is that component's stylesheet word for word (`test/ui-sections.test.js`). A framed page's `view` is the element beside the list, not `<main>`. |
| `first-paint.js` | The one classic script, in `<head>`: under a path (`/studio/`), in a browser that has been here through Relay Pro, it holds the frame's place and Relay's colours before anything is drawn, names the product in the tab and asks for the header's fonts and mark. Does nothing on the UI's own port. |
| `names.js` | The product names in the pages' own words: CTD Overlay and CTD Relay, or the product's name (Relay Pro, Relay Max) for both under its header; whether that header is shown (`inRelayPro()`), what a sentence calls the overlay half and this UI's Settings page, and what shows the overlays: OBS, the one inside it in Relay Max and the one on a person's own computer anywhere else (`obsName()`, `obsWord()` and the others: one for each place in a sentence). A new sentence about OBS asks them, never writes "OBS" itself; a constant with such a sentence is a function, since the answer comes with the header. Text that comes from elsewhere (a template's description, a setting's help, the server's answers) goes through `inMaxWords()`, which changes it in Relay Max only. |
| `through-relay.js` | Whether the person came through Relay Pro (managed mode, a session through Relay), who may open Relay Pro's settings, and the addresses of its pages. The Settings and Connections pages ask it, to not offer what Relay Pro's own pages do. |
| `api.js` | The API client: CSRF, If-Match, problems, paging, server time, live events. |
| `dom.js` | Building blocks: `h()`, dialogs, menus, toasts, previews, time, polling. |
| `schema-form.js` | The settings form generated from a template's schema (04 §4.3). |
| `streams.js` | A stream's status in words (On air / Offline / Unknown, CTD Relay profiles, platforms, viewers, what OBS shows, connections) and the "Fed by" form. |
| `obs.js` | Follow OBS (09 §9.7): what OBS shows in words (`obsStrip(stream)`, `byObsWords(sceneByObs)`) and the "Follow OBS" card (`followObsCard`) of a show's Details and of an overlay outside a show (its Scenes tab). |
| `show-day.js` | A show's day (09 §9.2): the show's night now in its zone and with its day boundary, dates in words, the date field with its quick picks, the time zone control, and a new show's date and zone (`newNight()`), for Shows and for a show made from an overlay. |
| `show-from-overlay.js` | An overlay that reads a show but is in none: what it reads in words, the notice (the show plainly its first, `suggestedShow`), and the dialogs **Make a show from this overlay** (also the Shows list's) and **Add it to a show**; a show whose night has passed (`nightPassed`, `passedLine`). |
| `action-needs.js` | What an action needs of an overlay's settings to show anything, by template where the manifest doesn't say: the media a setting names (`MEDIA_ACTIONS`), TAKEOVER's chips and Now playing in its event look (`notDrawn(overlay, id)`), in words for an upgrade (`needsWords`). |
| `time-field.js` | A time of day typed as text (`timeInput()`), the same in every browser: reads "9pm", "9:30 PM", "21:30", "2130"; on a 12-hour clock "10:30" asks for AM or PM. Its value is "HH:MM" (or "HH:MM:SS" with `seconds`), "" when empty, or "?" and the text as typed when it can't be read: never time-shaped, so a page's own check refuses it, and setting it back keeps it as typed. What's wrong shows right under the box once it's left (`inline: false` when the page says it; `timeError(value)` gives the words), and a form sent with it says the same words naming the box (`timeProblem(value, what, { missing })`), never a "like 22:30" of its own. Use it instead of `<input type="time">`, whose AM/PM in Safari looks set before it is; the lineup, Details, cues, plans and a template's time settings do. |
| `github.js` | GitHub for templates: which token is used (`usingText`), **Test** for a repository with its releases to pick from (`repoTest`), and `problemNotice(err)`, which links a problem whose `fix` is `"connect-github"` to Settings → Integrations. |
| `pages/<section>.js` | One file per section; one exported function per route. `pages/live-overlay.js` is Live's overlay panel. |

## Relay Pro's header

Opened through Relay Pro (the session says `managed: true` and `via: "relay"`), the UI asks Relay
for its shell, `GET /api/pro/shell` at the origin's root (`relay/shared/shell.ts`: `{ brand, user:
{ username, role }, nav: [{ id, label, href }], account: [the same], logout: { method, path, csrf:
{ header, from, field }, next }, live: { path, everyMs, profileKey, home, profiles, pairings },
version }`), and draws Relay's page frame in place of its own header: the same structure as
Relay's `AppShell.tsx`, each class Relay's with `pro-` before it (a state class such as `is-live`
keeps its name), styled by the **Relay Pro header** block at the end of `styles.css` (Relay's
rules under those names, on `--pro-*` tokens of its own). A change to Relay's frame is made in all
three; `test/ui-pro-shell.test.js` compares the two part by part, on Relay's own stylesheet.

- The frame is the header, what Relay shows over every page (`header.banners`: a pairing request
  waiting for an admin) and Relay's footer (`header.footer`, from the shell's `version`). app.js
  puts the banners after the header and the footer after the page's `<main>`.
- The live side (the profile switcher, who is live, test mode, the stream's status with the time on
  air, the banner) comes from `GET <live.path>` (`/api/pro/status`), asked by the header itself
  every `live.everyMs` while the tab shows and when it shows again; `readStatus()` checks it. The
  profile on screen is the one Relay's web UI remembers (`localStorage[live.profileKey]`), and
  choosing one here is remembered there. Not answering: "Reconnecting…". A shell without `live`
  or `version` draws the header without those parts.
- The account menu has Relay's `account` links after "Account & security" (the UI's own Settings
  and Connections pages, for someone with no Settings page in Relay).
- The tab's icon is Relay's while this header is shown (`useIcons` in app.js), and the pages' own
  words name one product (`names.js`: `relayName()`, `overlayName()`).

- The tab's title and the brand are Relay Pro's; the installation's own name and logo are not shown.
- An item whose page is this app's (`/studio/#/live` on `/studio/`) is a link of the router's
  (`#/live`); the others are page loads. The item of the page shown is marked
  (`aria-current="page"`); the UI's own Settings and Connections pages are no items and mark
  Relay's Settings (`settings`), whose page links to them.
- **Log out** signs out of Relay as its own web UI does (the session's CSRF token read from Relay,
  then the sign-out), after asking about edits not saved, and goes to Relay's sign-in page. A
  session that ends goes there too and comes back to the page (`?next=`), at most once in a row.
- The answers are untrusted input: `readShell()` and `readStatus()` keep only same-origin absolute
  paths (`safePath`: starting with one `/`, no backslash, no control character), every label and
  name is text, a profile's colour is six hex digits (set through the CSSOM) or none, and the
  footer's link is this file's own `REPO_URL` (Relay Max: `MAX_REPO_URL`) with the answer's commit (hex digits) after it.
- No shell (Relay not answering with one within 5 s, Overlay opened on its own port, the owner's
  break-glass sign-in, where it isn't asked for at all): the UI's own header, as before. Outside
  managed mode nothing is asked and nothing changes.

**From the first paint.** Coming from a page of Relay's is a page load, so the frame is drawn
before anything is asked, from what this browser remembers (`localStorage`, only under a path):

- `relaypro.brand` (`BRAND_KEY`): the product, "Relay Pro" or "Relay Max"; Relay's web UI writes
  it too. `first-paint.js` reads it before the first paint: `data-header="pro"` (Relay's faces and
  colours), `data-frame="held"` (the header's place, `body::before` in `styles.css`) and the tab's
  title. Nobody's own, so it stays after a sign-out.
- `skp.pro.frame` (`FRAME_KEY`): `{ v, id, role, shell }`, Relay's last answer as `readShell()`
  checked it and the session it was for. `recall()` runs it through `readShell()` again: what is in
  storage is as untrusted as the answer. Nothing in it is secret.
- `start()` in app.js draws the header from it (`setShell`), then asks for the session, the shell,
  the settings and the page's file at once. `app.js` is asked for with `blocking="render"` and its
  imports with `modulepreload`, so this is in the first frame where the browser knows that.
- The session's answer (`sessionAnswered`): signed out or not through Relay, no frame; another
  person or another role, the remembered menu goes at once and `bareHeader()` (the name, an empty
  menu row marked busy, the same height) stays until Relay answers. Relay's answer (`loadShell`)
  replaces the header only when `sameShell()` says it differs, and is what is remembered next.
  No shell from Relay on this page load: the UI's own header, and the memory is dropped.
- Forgotten (`forget()`): Log out, a session that ended, a status read that says signed out; Relay's
  web UI drops it when someone signs out there.
- A page that is loading (`p.loading.loading-page`, in `index.html` and `freshView()`): the words
  on the UI's own port; under Relay Pro's header a ring in the middle of the room between header
  and footer, where Relay's pages have theirs. A part of a page that loads keeps `p.loading` alone.

`ctx.proShell` is true while Relay Pro's header is the one shown.

Under that header a page is drawn and worded as one of Relay's own. A page does not branch for
most of it: `dom.js` asks `names.js` (`inRelayPro()`) and `styles.css` has the rules (the block
"under Relay Pro's header: a page of Relay's", on `:root[data-header="pro"]`).
- `pageHead(title, { intro })`: one line under the title saying what the page is for (Relay's
  `.page-header p`). A page of the menu gives one; it is not drawn on the UI's own header.
- `emptyState({ icon, title, text, actions })`: an empty list with what it is a list of drawn over
  it (`EMPTY_ICONS`), an uppercase title and a card of its own unless it is in one. `empty()` is
  the same without an icon. On the UI's own header neither has an icon, a card or capitals.
- `dialog()`, `prompt()` and `formDialog()` get a ✕ named "Close" as their first element
  (`closeButton(d, { blocked })`, which a page's own `<dialog>` calls too); a button of a dialog
  that is neither `.primary` nor `.danger` is Relay's quiet one; a `.field` holding a required,
  enabled control has a red asterisk after its label (CSS, not read out).
- Words: `thisPlatform()` and `thePlatform()` for the overlay half in a sentence ("this platform"
  on its own, the product's name here), `settingsName()` for this UI's Settings page ("Overlay
  settings" here, where "Settings" is Relay's page). A role is named as the person's sign-in names
  it: through Relay Pro (`throughRelay(session)`) "an administrator", on its own "owners and admins".
- Live's "Go live on the Dashboard" reads the header's status pill (`a[data-pro-status]`: its
  `aria-label` ends in the status, its `href` is the Dashboard) instead of asking Relay again: a
  change to that pill in `pro-shell.js` is a change to `dashboardLink()` in `pages/live.js`. In Relay
  Max it is "Go live in the Studio" and leads to `/`; the pill leads to the Status page there.

## The look

One look with Relay's web UI: `styles.css` takes the tokens and the component look of
`relay/web/src/styles.css` (and its `pages/settings/admin.css`), so a page here reads as a page of
Relay's. A change to Relay's look is made here too.

- **Tokens** carry Relay's names and values (`--bg`, `--bg-elev`, `--border-strong`, `--text-muted`,
  `--accent`, `--accent-fg` for a label on an accent fill, `--accent-text` for the accent as text,
  `--magenta` for what is on air, the tones' `--success` / `--warn` / `--danger` with their `-soft`
  fills…), plus `--input-border` (a field's edge, 3:1 against the field and the page, which
  `--border-strong` is not on Night; Relay's fields have the same) and a few of this UI's: `--tap`, `--tap-sm` and `--control-h`
  (Relay's 38, 30 and 40 px; 44 px on a touch screen and below 760 px), `--gap`, `--pad`,
  `--text-size`.
- **Themes**: Night by default, Paper when the system is light, as Relay. A user's own choice
  (Settings → Appearance, 08 §8.6): `data-theme` on `<html>` picks one whatever the system says,
  but only on the UI's own header. Under Relay Pro's header the page follows the system alone, as
  that header and Relay's pages do, and Appearance offers no theme. `data-density="compact"`
  tightens, and an accent sets `--accent` and `--accent-fg` with `data-accent="own"`, from which
  the sheet derives the hover, soft and text shades. An accent, too, is for the UI's own header
  only: under Relay Pro's it is kept but not applied (`applyPreferences` in app.js), so the page,
  its header and Relay's pages are all Relay's cyan, and Appearance offers none.
- **Fonts**: Relay's faces (Space Mono, Space Grotesk, Chakra Petch) are Relay's files at
  `/fonts/*.woff2`, asked for only while Relay Pro's header is shown (`data-header="pro"`). On its
  own port the system's monospace and sans-serif faces stand in, and nothing is requested.
- **Capitals** are the style's (`text-transform`), never typed: buttons, badges, tabs, a field's
  label, a card's or a dialog's title, the page title. A name someone gave keeps its case (a show's
  or an overlay's on its card, a file's, an OBS scene's: `h2.truncate`, `h2 > a`), and so does a
  checkbox's words. A test that reads `innerText` reads the capitals.
- **Classes** are this UI's own, each with the look of Relay's counterpart: `.btn` (`.primary` the
  cyan fill with the magenta offset, `.danger`, `.ghost`, `.small`; `aria-pressed` the one chosen,
  magenta in a `.pad` for the scene on air), `.card`, `.field`, `.badge` (`.ok`, `.warn`, `.danger`,
  `.accent`, and `.live`, the solid magenta pill for what is on air), `.chip`, `.notice` (Relay's
  alert), `.tabs`, `dialog` (Relay's modal, the cyan offset), `.toast`, `.list`, `.kv`.
- The focus ring is Relay's (2 px of the accent, 2 px off the control), drawn as an outline.

## A page

```js
// pages/example.js — route { path: '/example/:id', page: 'example', fn: 'detail' } in app.js
import * as api from '../api.js';
import { h, mount, pageHead, every, run, toast } from '../dom.js';

export async function detail(view, ctx) {
  ctx.setTitle('Example');
  const item = await api.get(`/api/v1/examples/${api.seg(ctx.params.id)}`);
  mount(view, pageHead(item.name, { crumbs: [{ label: 'Examples', href: '#/examples' }] }), …);
  const stop = every(2000, refresh);   // polling pauses while the tab is hidden
  return () => stop();                  // cleanup: runs when the user leaves the page
}
```

`ctx` is `{ params, query, session, system, can(scope), alive(), navigate(path, { replace }),
setTitle(t), guardLeave(fn), confirmLeave(consequence), refreshSession(), signedOut(),
applyPreferences(prefs), applySystem(settings), proShell }` (`signedOut()` after a deliberate sign-out: back
to sign-in without the "session ended" error). `ctx.session` is `GET /api/v1/auth/session`:
`{ user: { id, username, role, preferences, totp… }, role, scopes, csrf, expiresAt }`.

**Edits not saved yet.** A page with a form says what leaving it would lose:
`ctx.guardLeave(() => (dirty ? 'Your changes to the lineup are lost; it stays as it was saved.' : ''))`
(it returns a function that takes it back; it goes with the page anyway). Then a link, the
browser's Back or the page's own `ctx.navigate(path)` asks "Leave without saving?" first, with
those words; **Cancel** stays: the page as it is, its edits and its address, not drawn again, and
the history as it was: each entry the app shows carries its place (`{ i }` in `history.state`), so
a Back or Forward is undone by as many entries the other way (`history.go`) and a page's own move
with a Back; **Leave** makes the move again the same way. A page that changes its address with
`history.replaceState` passes `history.state` on, so its entry keeps its place. Reloading or
closing the tab gets the browser's own question (a `beforeunload` listener, there only while a
page has guards; Safari on iOS doesn't ask). One question at a time: a move made while one is
open is undone. A move inside the page that would lose edits (another tab of it)
asks with `ctx.confirmLeave(consequence)` → true to leave, the same question. `ctx.navigate(path,
{ replace: true })`, after a rename or a delete, doesn't ask. Shows' Details, Lineup and plan
editor and an overlay's Settings tab (its settings, Fed by, its role in OBS) use it; the guard
says nothing once a change is saved. A session that ends sends to `#/login?next=` with the page's
whole address, its query too (a show's console, a show's tab), where signing in comes back to.

Each render gets a `view` (`<main>`) of its own. A page the user leaves while it still loads keeps
drawing into its view, which is out of the document by then, and its `ctx.navigate` and
`ctx.setTitle` do nothing; `ctx.alive()` is false. Anything else that reaches outside the view
(`history.replaceState`, for instance) checks `ctx.alive()` first.

A page that throws while rendering gets the error boundary ("This page could not load", with Try
again); a page should still catch what it expects (a 404 → "There is no overlay "x"", with a
link back) and show it in the page.

## Rules

- **CSP.** The admin pages run under `default-src 'self'`: no inline scripts, no `style="…"`
  attributes, no `innerHTML` with anything that isn't a constant. Build DOM with `h()` (text is
  always text). Set a computed size or colour through the CSSOM (`el.style.width = …`), never an
  attribute. Images and frames load from this origin only.
- **Only the public API.** Every request goes through `api.js`. Paths take
  `api.seg(value)` for each dynamic segment.
- **H16 · If-Match on every edit.** PATCH and PUT of a resource pass the resource as last read:
  `api.patch(path, body, { ifMatch: overlay })`. On a 412 (`err.status === 412`), say "It changed
  since you opened it", reload it and let the user redo the change; never retry blindly. A DELETE
  of a resource sends it too. A 404 on a change means it was deleted meanwhile: show the page's
  "missing" view, not the server's words about an id. Commands (take a scene, fire an action, REC,
  the slot) carry no If-Match.
- **H17 · Defensive pages.** A missing optional field, a template without scenes, an empty list,
  a show without overlays — none of these may throw. Use `?.` and defaults; render an empty state
  (`empty(title, text, …actions)`).
- **H20 · Destructive actions.** Delete, reset, rotate key, revoke, remove: inside a `menu()`
  (never a top-level button), then `confirm({ title, consequence, confirmLabel })` whose
  consequence names what breaks ("OBS sources using this URL will stop working.").
- **H13 · Previews.** Use `preview(url, { width, height, label })`: on a phone it loads lite, on
  tap. Never put more than two live previews on one screen at once without `eager: false`.
- **Phones first.** Everything works one-handed at 390 px wide: tap targets ≥ 44 px (the `.btn`
  classes do this), no sideways scrolling, forms in one column. The navigation collapses under
  760 px by itself.
- **Permissions.** Hide or disable what the user's role can't do: `ctx.can('overlays:write')`.
  Scopes: `overlays:read|write|control`, `templates:read|write`, `connections:read|write`,
  `timeline:read|write`, `events:read|publish`, `state:write`, `media:write`, `audit:read`,
  `users:admin`, `system:admin`. Roles: viewer < operator < admin < owner (src/auth/roles.js).
- **Copy (08 §8.8).** Name things as users know them ("Viewer count", "Title card"), never
  internals ("state key", "envelope", "rev"). Success says what changed ("Scene changed to BRB").
  Errors are the problem's `detail` (`toast(err)` does this), which says what to do. A problem
  with `fix: "connect-github"` (a private repository, a token that can't read it) also links to
  `#/settings/integrations`: show it with `problemNotice(err)` from `github.js`.
- **Secrets typed in.** A token or password field is `type="password"`, emptied after it is sent,
  and what the server saved is never shown again (Settings → Integrations shows whose it is).
- **Accessibility (WCAG 2.2 AA).** Every control has a label (`field(label, input)`, or text, or
  `aria-label`); state is not colour alone (a dot has a label); headings in order (one `h1` per
  page, from `pageHead`); dialogs from `dialog()`/`confirm()`/`prompt()` (focus handled).
- **Busy buttons.** Wrap a request a button starts in `run(button, fn, { done })`: no double fire
  from a double tap, the outcome toasted.
- **Cleanup.** Return a function that stops polling, closes event streams and unloads previews.
- **Times.** Instants from the API are ISO 8601. Show them in the show's time zone with
  `clock(iso, show.timezone)`; countdowns use `serverNow()` from `api.js`.

## Building blocks (dom.js)

- `h(spec, attrs?, ...children)` — `h('button.btn.primary', { type: 'button', onclick }, 'Save')`.
- `mount(el, ...children)`, `q(selector, root)`.
- `toast(messageOrError, { kind, ms })`. The same words already showing (a button pressed twice)
  move to the end and stay up longer, rather than a second copy.
- `dialog({ title, body, actions, describe })`, `confirm({ title, consequence, confirmLabel, danger })`,
  `prompt({ title, intro, fields: [{ name, label, type, value, hint, required, options }], submitLabel })`.
  Closing one gives the focus back to what opened it (once `run()` enables it again); a page's own
  `<dialog>` does the same with `const back = focusBack()` when it opens and `back()` when it closes.
- `formDialog({ title, body, submitLabel, focus, submit, onError })` → submit's result, or
  undefined when cancelled: a form in a dialog that stays open while it saves (the button busy, a
  problem said in the dialog, success closes it); `onError(err, { say, close })` → true when it
  handled the problem itself. A problem about one box (`err.field`, as shows.js's `failAt(el,
  message)` throws) puts the focus on that box, in view. It opens at its top with the focus on
  `focus` (New show, a cue, Make a show from this overlay).
- `menu(label, [{ label, onSelect, danger, disabled }], { buttonClass, ariaLabel })` (ariaLabel
  tells a list of "More" buttons apart: "More for clip.mp4"). It opens on the side with room,
  focuses its first item; arrows, Home and End move, Escape closes.
- `run(button, asyncFn, { done, onError })`.
- `copy(text, message)`, `copyField(value, { label, copied })`.
- `preview(url, { width, height, label, eager, title })` → element with `.unload()`, `.reload(url?)`;
  `settingsParam(values)` for `?settings=` (a preview of unsaved settings); `isPhone()`.
- `countdown(ms)`, `clock(iso, timeZone)`, `ago(iso)`, `bytes(n)`.
- `every(ms, fn)` → stop.
- `empty(title, text, ...actions)`, `notice(text, kind)`, `badge(text, kind)`,
  `emptyState({ icon, title, text, actions })`,
  `statusDot(kind, label)`, `pageHead(title, { crumbs, actions, intro })`,
  `tabs([{ id, label, render(panel) → cleanup? }], { selected, onChange })`,
  `field(label, input, { hint, error })`.

Classes (styles.css): `.card .card-head .grid .grid.wide .stack .row .spread .muted .small
.btn(.primary|.danger|.ghost|.small|.block|.active) .pad (big console buttons) .list .table-wrap
.badge(.ok|.warn|.danger|.accent) .dot(.ok|.warn|.danger) .chips .chip .notice(.warn|.danger|.ok)
.countdown .kv .copy-field .preview .thumb(.contain|.icon) .tabs .inline-form .form-actions .field
.empty .row.center .main.dropping .needs-show .show-times .also-change .also-box .upgrade-slot
.upgrade-note`. A `.card` inside a `.grid` has no top margin.

## The API client (api.js)

- `get/post/put/patch/del(path, body?, { ifMatch, query, raw, contentType, headers, signal })` → JSON;
  throws `ApiProblem { status, code, message (the detail), body }`. A change refused for a CSRF
  token another tab replaced (it signed in, changed the password, turned two-factor on or off) is
  sent once more with the session's new token; if someone else is signed in now, it isn't, and
  `onSessionChanged(fn)` tells the app.
- `onSessionEnded(fn)`: the session is over (signed out, a 401, someone else's session): drop
  what belongs to it (Media's upload queue). `endSession()` after a deliberate sign-out.
- `all(path, { query })` — every item of a paged list.
- `etagOf(resource)`, `seg(value)`, `serverNow()`.
- `events(types, onEvent, { onStatus })` → stop; exact event types, e.g.
  `['show.scene', 'system.connection']`.

## Settings form (schema-form.js)

```js
import { schemaForm } from '../schema-form.js';
const form = schemaForm({
  schema,          // the template's settings schema (an object schema; $ref into definitions resolved)
  definitions,     // the manifest's definitions, for $ref
  values,          // the overlay's saved settings ({} when none)
  resolved,        // what the overlay sees now (defaults and bound values applied), shown as placeholders
  onChange,        // (values, { live }) — live is true for x-skp-preview: "live" fields while typing
  mediaList,       // async () => [{ url, name, type }] for media fields (may be undefined)
  saved,           // names of writeOnly (secret) fields that hold a value: "Saved" as their placeholder
});
form.el;           // the form's element, a <div> (no submit button: the page adds Save/Reset;
                   // put it in a <form> if Enter should save)
form.values();     // the current values, only fields the user set (empty → left out); may hold
                   // invalid ones: validate() first
form.validate();   // [] or [{ path, message }] (JSON pointers, '/' for the 24 KiB limit); marks
                   // the fields and opens their sections
form.reset(values, resolved) // show these values (and, given resolved, update the placeholders)
```

The same form edits a connection's settings (a connector's `fields`). A `writeOnly` field is a
secret: a password input that is never filled in (the API never sends a secret back), and left
empty keeps what is saved. The Connections page splits `values()` into `config` and `secrets` by
`writeOnly`.

## Live (pages/live.js, pages/live-overlay.js)

Several streams at once: a stream is a show, or an overlay outside a show, fed by the connections
its overlays are bound to. `#/live` lists every stream (`stream` on `GET /api/v1/shows` and
`/overlays`: `onAir` true, false, or absent for "Unknown", never shown as "Offline"; viewers absent,
never 0), polled every 3 s and on `system.connection`. `#/live?show=<id>&overlay=<slug>` is a
show's console, the whole show or one member's panel (`overlayPanel(ctx, { ref, show,
onWholeShow, onOverlay })`: preview, URLs, actions, Simulate, what feeds it); the choice is kept
with `history.replaceState` after `ctx.alive()`. `#/live?overlay=<slug>` is an overlay outside a
show (a member opens in its show's console). What feeds an overlay is edited on its settings tab
("Fed by", `fedByForm()` from `streams.js`, If-Match) or for every member on the show's Details.
A CTD Relay connection that follows every profile (`everyProfile` and `profiles` in `GET
/api/v1/system/health`) is offered whole ("All its profiles, including new ones") and profile by
profile ("Relay · DPRTMNT (Live)"), saved as `"<connection id>/<profile id>"`; while the
whole connection is ticked its profiles show ticked and "included", not changeable; a profile
saved that it doesn't follow any more is kept and says so. `bindingName()` names an entry.

A stream whose connections report OBS (`stream.obs`, CTD Relay's OBS events) shows a line per
feed: "OBS · landscape: Live · vertical: BRB V · Streaming · Recording". A show's console (and an
overlay's panel outside a show) says "Set by OBS (BRB, landscape) at 9:41 PM" while the scene on
now is one OBS took (`sceneByObs`). **Follow OBS** (`followObsCard()` from `obs.js`, on the show's
Details and an overlay's Scenes tab): on or off, whose OBS (the one that feeds it, or one picked
when several do), the canvas that drives it, and per OBS scene a select of the templates' scenes
("Leave the scene as it is" for none). The OBS scenes listed are those OBS has shown
(`stream.obs[].seen`), the one on now marked, plus the mapped ones and any typed in with **Add**;
"Any other OBS scene" is `otherwise`. Saved with If-Match; a 412 says so and shows it as it is now.

An action pressed says what it did (`firedText(action)` from `live-overlay.js`, its label first):
"on air" for one with a `durationMs`, "on air until hidden" for a card without one (`ACT_CARDS`:
`titleCard`, `nowPlaying`, `nowPlayingHold`, a copy of `src/shows/timeline.js`'s, as shows.js has
one), done for an untimed one labelled "Hide …" or "Stop …" ("Title card and now playing
hidden", "The Line's clip stopped"), "sent" for any other (Play The Line's clip: what it does is
its template's). An overlay outside a show whose template reads who's on (`needsShow`) says
"sent" for a timed action, and for a card "It has no act to name until the overlay is in a
show"; its Actions note names only the cards. An action that plays the media a setting names
(`MEDIA_ACTIONS` from `action-needs.js`: `linePlay` → `lineClip`) reads the overlays it reached
again (`withoutMedia(name, refs)`, `resolvedSettings` when there are) and says, as an error toast,
where none is chosen ("The Line's clip isn't set, so nothing plays. Choose one in the overlay's
settings."). One their settings draw nothing for (`notDrawn`: TAKEOVER's chips outside its event
look, its Now playing there with the lower third off) reads them again too (`readDrawn`) and says
"Opening DJ chip sent, but it shows nothing: the chips show in the Headliner event look only.";
`quietLine(actions, members)` says it under the buttons. In a show, an overlay of the same
template the trigger didn't reach (`overlays` in its answer: its version doesn't have the action)
is named: "It didn't reach takeover-v: its version of the template doesn't have it."

Who's on: **Next act** (the act after the one on; with nobody picked, the act whose set the
lineup's times are in, said so: "Nobody picked yet: by the lineup's times, it is Opener's set."),
**Put on** per act, **Nobody on** (`PUT …/slot`; null is `nobodyOn`, 09 §9.1). An act put on
early says what it skipped (`cuesSkipped` in the answer: "Headliner DJ is on. 6 cues still to
come for Opener were skipped"). On Auto past its go-live with no REC, the status card says the
overlays show it live with no REC, and what starts it.

An overlay on an older version of its template than the newest installed says so quietly:
`installedTemplates(ctx)` (`GET /api/v1/templates`, read once when Live opens, and only for a role
with `templates:read` and `overlays:write`; a viewer sees nothing), `olderOf(overlays, templates)`
(by each template's version list, newest first, not by comparing version numbers; an overlay whose
version isn't installed is left out) and `upgradeNote(groups, { show, live, compact })`, a muted
`.upgrade-note` per template in an `.upgrade-slot`, each name a link to
`#/overlays/<slug>?tab=version`. It is on a stream's card (`compact`: without the why), in a show's
status card and in a lone overlay's console (with its 3 s poll), each drawn again only when it
changes; a show's members' versions are read when its console opens. Before going live it says to
upgrade a show's overlays of a template together (or the one still behind); while the stream runs
(on air, or REC), after the show (or the stream, for an overlay outside a show).

## Integrations: GitHub (pages/settings.js, github.js)

`#/settings/integrations` (whoever has `templates:write`): the GitHub card says which token template
installs and update checks use ("Connected as @login · saved <date>", "Using SKP_GITHUB_TOKEN from
the server's environment", "Not connected: public repositories only"). The owner (`system:admin`)
saves a token (a password field, checked by the server with GitHub, never shown again), replaces
it, or disconnects (in a menu, behind a confirmation); with an OAuth app's client ID saved (or
SKP_GITHUB_CLIENT_ID) also **Sign in with GitHub**: the code, the link to github.com/login/device,
a countdown, polled every 2 s. **Test a repository** reads a repository's releases without
installing. The Templates page's install dialog has the same **Test** beside its GitHub field: a
release (newest published one chosen) and its file (chosen when there is one) install by its
download link, and "Install its new releases by themselves" follows the repository after.

## Connections (pages/connections.js)

`#/connections` (list, live from `system.connection`), `#/connections/new/:connector` (the setup
guide: warnings first, steps, the redirect URI with Copy, scopes and why; then the form) and
`#/connections/:id` (status, sign-in: a device code with its countdown, or a redirect with the
always-visible **Finish sign-in** paste box; what it feeds; actions; settings with If-Match).
A connector that pairs (`auth: 'pairing'`, CTD Relay) is set up with its address and
**Connect** (the whole form under **Paste a token instead**); its page shows the code, the link
to approve it and the countdown, then **Connect again**. A connection's `info` shows the profile
it follows, or every profile with each one's status (`profileChip()` from `streams.js`: its
colour, never alone), the values each profile sets (`feeds`), and what it shares with the OBS
plugin; a setting marked `x-skp-choices` is a select of `info.choices[field]`, hidden
(its value kept) while the connection offers none. The settings form is drawn again when the
connection's version changes and nobody is editing it.
Owners and admins only (`connections:read`/`write`); operators get each connection's status
from `GET /api/v1/system/health`. Delete and Sign out are in a menu, behind a confirmation that
names the consequence.

## Shows (pages/shows.js)

`#/shows` lists the shows (live first, then the latest night) and, above them, the overlays that
read a show and are in none, with "Make a show from tk-h and tk-v" per template (`makeShow`, below)
and first, for a show plainly theirs (`suggestedShow`), "Add tk-h and tk-v to DPRTMNT Saturday"
(`addToShow` with it picked); **New show** (any overlays) is a `formDialog` with `newNight()`. A
form's problem with one box throws `failAt(el, message)` (the box focused, in view); a time box's
is `checkTime(input, what, missing)`, in its own words (`timeProblem`). One show is
`#/shows/<id>?tab=<tab>` (details, lineup, timeline, plans), the tab kept with
`history.replaceState`. Each tab, as it draws, sets `unsaved()` (what leaving it would lose, ''
for nothing) and `reshow()` (draw it again for the show as it is now, keeping its edits when what
they were made on hasn't changed). A tab change asks first with `ctx.confirmLeave`, and leaving
the page is guarded with `ctx.guardLeave()` over `unsaved()`. A night that has passed says so in
the head with "Move it to Sat, Oct 31" (its next night on the same weekday, a `PATCH` of `date`
with If-Match), then `reshow()`. After a save a tab draws at once from the saved show, so nothing
asks while the rest loads, then again with what it loaded (the overlays, the acts) only if that
same draw is still showing and untouched.

`lineupEditor({ rows, night, images, acts, disabled, onChange })` is the Lineup's and a plan's: an
act per fieldset, its time (`timeInput`, its problem right under it), name and B2B (a `<datalist>`
of `GET /api/v1/acts`: saved DJs first), logo (a known act's comes with its name to a row without
one; another act's name changes it unless it was picked by hand),
headliner, closer, up, down and Remove in a menu; under it when it plays, and, with `night().goLive`,
that it is before the go-live (the countdown covers it). `sort()` puts it in the order of the night,
from the day boundary; `check()` fails at the first act that can't be saved, by number and name
("Act 2, Headliner DJ: add AM or PM: …"), its box focused. Details' hints (the go-live's day, the
boundary's words, acts before the go-live) follow the form as it is edited. A plan is
edited in its tab, not a dialog (a lineup is too long for one): its date (`dateField()` with
`future`: no Tonight), go-live, "A lineup of its own" or the show's; saved whole with `PUT` and
its If-Match; "Make it the show now" (`POST …/plans/<id>/apply`) in its menu, disabled while the
show is live. The timeline: Build from lineup (the recipe in a `formDialog`), Add a cue (a card's act, and
"Put them on as it shows", a `sequence` of `show.slot` and the card, 09 §9.3), and "Re-arm all cues
still to come" (`POST …/cues/rearm`) in its menu, behind a confirmation that says how many;
"Clear old cues" and "Delete all cues" (`POST …/cues/clear`) are there too, each confirmed. Details has the
weekdays the show repeats on (`repeatDays`): the server moves it to its next night.

## An overlay that reads a show (show-from-overlay.js)

Set times, who's on, the countdown, REC and title cards live on a show; its members read them as
`show.*` state. A template that reads who's on (`readsLineup(manifest)`: `consumes.state` matching
`show.lineup`, `show.currentSlot` or `show.headliner`) gets none of it on an overlay outside a
show, so the UI says so: `showParts(manifest)` / `showWords(manifest)` name what it reads ("Set
times, the countdown, REC and title cards come from a show."), `needsShow(overlay, manifest)` is
true outside a show, and `showNotice(ctx, { overlay, manifest, shows, overlays, compact, times,
onAdded })` is the notice with **Make a show from this overlay** and (there are shows) **Add it to
a show**; `suggestedShow(overlay, shows, overlays)` is the show plainly its (the one its twin is
in, else one with no overlays yet), and then **Add it to DPRTMNT Saturday** comes first (primary
on the loud notice), with why ("DPRTMNT Saturday has 2 acts in its lineup and no overlays yet.").
It is first on the overlay's page (above the previews), on its Live card (`compact`),
and first in its Live console (`overlayPanel(…).needs`, which reads the shows again while it is
on, so a show made meanwhile brings **Add it to a show**), whose Actions add why a title card
shows nothing (actions outside a show fire with no act named, and say "sent", not "on air").

A template that reads only a show's times (`show.goLiveAt`, `show.recStartedAt`: a clock) may have
a time of its own: `wantsShowTimes(overlay, manifest)`, and `showNotice(…, { times: true })` is a
quiet line instead (`.show-times`: "With no time of its own, the countdown runs to a show's
go-live…", the same two buttons, not primary), on the overlay's page only. `sampleWords(manifest)`
is what Sample data makes up of a show, for the preview's note.

`makeShow(ctx, overlay, { manifest })` is a form dialog like Shows' New show (name: the template's,
free among the shows; date and time zone: `newNight()` from `show-day.js`, as New show has them:
the show's night now in this device's zone, before the 12:00 day boundary the night before, in
words with the quick picks, following the zone until picked; go-live: optional) with the
template's other overlays in no show ticked; `POST /api/v1/shows`, then `#/shows/<id>?tab=lineup`.
The Shows list opens the same dialog for the overlays it names as in no show ("Make a show from
tk-h and tk-v", one button per template); its own **New show** (any overlays) has the same night,
and comes with those overlays picked when they are of one template.
`addToShow(ctx, overlay, { manifest, prefer })` picks a show (`prefer`, else the one an overlay of
the same template is in; the same twins ticked; a night that has passed marked "· passed", and
said in words under the select) and `PATCH`es its `overlays` with the show as listed for
If-Match; a 412 or 404 keeps the dialog open, says so, and lists the shows again. In both, a 409
`in-other-show` (a twin put in another show meanwhile) reads the overlays again, unticks and greys
that twin ("in "Sneaky" now") and says so in plain words. Both open at their top (the focus on
the first field without scrolling), never touch `connections` (a show is fed by what feeds its
members), and say what feeds them.

`show-day.js` is the show-day rules, Shows' and these dialogs': `browserZone()`, `partsIn(date,
zone)`, `showDayNow(zone, boundary)`, `dateLabel(ymd, long)`, `addDays(ymd, n)`,
`weekdayName(ymd)`, `onWeekday(from, like)`, `dateField(label, input, { hint, zone, boundary,
weekdays, future })` (the date in words and its quick picks, each counted from tonight so the one
picked shows pressed: Next week is a week after the next night on the date's weekday;
`.refresh()` after the zone changes; `future`: a plan's, no Tonight, "Next Monday" and "In two
weeks" on tonight's weekday), `zoneInput(value, { disabled })` and `newNight()`.

On the overlay page, sample data on such an overlay says what it makes up; an overlay in a show
links its show's Lineup and Details, and, when the show's night has passed (`nightPassed(show)`),
says so with "Move it to Sat, Oct 31" (`passedLine(ctx, show, { onMoved })`: a `PATCH` of the
show's `date` with its If-Match). The upgrade dialog says what the version brings beside its
settings: its new scenes and actions, each with what it needs (`needsWords`). Settings are each overlay's own: after a save, the settings
that changed (compared key by key) are offered to the other overlays of the same template in the
show it is in now (`overlay.show` from the save's answer, not the page's first read) that hold
something else (`.also-change`: "Also change: takeover-v"), read fresh for the offer, and only
the keys each one's own version has (its pinned manifest; one on an older version is told what it
lacks and that upgrading gives it); taking it PATCHes each with its own If-Match and only those
keys, says what was refused and why in plain words, and offers the refused ones again as they are
now, but not one refused with a 422 (its version can't take the value).
