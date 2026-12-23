# The Studio: Relay runs Overlay

In Relay Pro, CTD Overlay (the **Studio**: overlays, templates, shows, the Live console) runs as a
child process of CTD Relay, the way Relay already runs MediaMTX and FFmpeg. One container, one
address to open; Overlay's code is the same as in `overlay/`. Plan: [docs/PLAN.md](../PLAN.md)
section 1. Code: `relay/server/src/studio/`. Relay Max runs CTD OBS the same way, beside it:
[OBS.md](OBS.md).

"The Studio" is this document's name for that half. People see one product, **Relay Pro**, with
one header and one menu on every page of both halves: [One interface](#one-interface) below.

## How it runs

- Once Relay is listening, it starts `node <OVERLAY_DIR>/src/main.js` with its own Node.
- The Studio is **starting** until Overlay answers `GET /healthz` on its port, then **running**.
  If Overlay exits, Relay starts it again after 1 s, then 2, 4, 8, 16 and 30 s at most
  (**restarting**); a run that lasted a minute starts the count again. A configuration error
  (Overlay exits with 78) **stops** it: fix the setting and restart Relay.
- Overlay's log lines go into Relay's log, under `mod: "studio"` (with Overlay's own `component`
  and `context`).
- When Relay shuts down it sends Overlay SIGTERM, and SIGKILL after 10 s. If Relay exits without
  its shutdown (a crash), it sends SIGTERM on its way out; if Relay is killed outright, stopping
  the container ends Overlay with it (in development, a left-over Overlay keeps its port until
  it is stopped).
- **Overlay never affects streaming.** Nothing on the go-live path waits on it; its crash is a
  state on Relay's status, and Relay's `/healthz` stays `ok` (the container is never restarted
  for it).
- `STUDIO=off` turns it off: nothing is started, and `/studio/` answers 503.

State: `GET /api/system/studio` (any signed-in user) gives `{ state, pid, port, restarts,
lastExit: { code, signal, at, uptimeMs }, problem, since }`, with `state` one of `starting`,
`running`, `restarting`, `stopped`, `disabled`. `GET /healthz` adds `"studio": "<state>"`.

**One health view.** A Studio that should run and doesn't is one of Relay's issues, kind
`studio.down` (relay/docs/API.md §17.2; `relay/server/src/studio/health.ts` decides, looking at the
supervisor's state every second): "Overlays and shows aren't running", with what to do, on the
Dashboard, in the issue history, the sound and notification alerts and the API's `issue.*` events.
It is raised once the Studio has not been running for 20 s (a run shorter than 10 s doesn't count
as up, so a crash loop is caught), at once when it stopped on a configuration error or could not be
set up (Overlay's files not found, a wrong `STUDIO` or `OVERLAY_PORT`), and cleared when it has run
for 10 s. A normal start, a single restart and `STUDIO=off` raise nothing. It is server-wide, so it
is open in every profile: critical where a session is running, a warning elsewhere. Its text never
carries the supervisor's `problem` (that can name paths): the log has it. Settings → About shows
the state in a row, "Overlays and shows".

## Addresses

| Path on Relay's port (8443) | Goes to Overlay at |
| --- | --- |
| `/studio/…` (admin UI and its API: `/studio/api/v1/…`) | `/…`, with `X-Forwarded-Prefix: /studio` |
| `/studio` | a redirect to `/studio/` |
| `/o/…`, `/sdk/…`, `/media/…` (overlay pages, the SDK, media) | the same path |
| `/api/v1/studio/…` (the Studio's API with a Relay token: [API.md](API.md)) | `/api/v1/…` |

Overlay's own port, **4848**, stays published: OBS on the LAN keeps opening overlays at
`http://<server>:4848/o/…` (overlay URLs are permanent). Overlay's admin UI also still works
there, at `/`.

What the proxy does (`studio/proxy.ts`):

- Forwards over loopback (`127.0.0.1:<OVERLAY_PORT>`) as raw HTTP: bodies stream (uploads over
  Relay's 1 MiB body limit), Server-Sent Events arrive as they are sent, and a client that goes
  away closes its upstream request. Overlay uses no WebSockets.
- Takes off: hop-by-hop headers (and those the client's `Connection` header names, but never an
  end-to-end one such as `Authorization` or `Cookie`: [SIGN-IN.md](SIGN-IN.md)), the client's `X-Forwarded-*`/`Forwarded`/`X-Real-IP`/`Via`,
  every `x-relaypro-*`, every `x-skp-*` except `x-skp-csrf` and `x-skp-filename` (Overlay's own
  client headers), and Relay's session cookie (`ctd_session`).
- Sets: `Host` to Overlay's own address; `Origin` to Overlay's own when it was Relay's own, scheme
  and host (else it is left as it was, and Overlay refuses it); `X-Forwarded-For`/`-Proto`/`-Host`
  as Relay saw the client (Relay's `TRUST_PROXY` applies; through the Cloudflare tunnel the scheme
  is `https` and the client is Cloudflare's visitor, else `192.0.2.1`: [SIGN-IN.md](SIGN-IN.md) →
  Tunnel visitors); then `studioRequestHeaders()` (`studio/identity.ts`):
  on `/studio/`, Relay's signed identity header for the signed-in person (section 2,
  [SIGN-IN.md](SIGN-IN.md)).
- Answers with Overlay's own headers (its CSP, CORS on overlay pages), not Relay's. Overlay picks its
  admin headers or an overlay page's on the path as it routes it (`/o/%2e%2e/` is the admin UI, with
  its CSP and `frame-ancestors`), on its own port and behind any proxy alike.
- One thing is taken out of Overlay's answer: a `Set-Cookie` that names Relay's own session cookie
  (`ctd_session`; `isRelaySetCookie`, the same check the `/obs/` proxy uses). Overlay's pages are
  on Relay's origin, so an Overlay with a bug, or one taken over, could otherwise sign a person out
  of Relay or put their browser in another session. Overlay's own cookies (`skp_session`,
  `__Host-skp_session`, anything else it sets) pass exactly as sent.
- Overlay down: **502** `{ "error": "…", "code": "studio_unavailable", "studio": { "state",
  "restarts" } }`. Studio off: **503** `{ "code": "studio_disabled" }`. A path that leaves its
  prefix after `..` is resolved: **404**. A person's browser loading a page under `/studio/` (a
  GET with `Sec-Fetch-Dest: document`, or accepting `text/html` where that header isn't sent)
  gets the same status as a small page in Relay Pro's name instead of the JSON: what happened,
  that streaming is not affected, a link back to `/`, and while Overlay is down a reload every 5 s
  (`studio/unavailable-page.ts`; static, with its own strict CSP). Scripts, the API's clients and
  overlay pages at Relay's root (`/o/…`, which OBS loads as a document) get the JSON as before.
- `/studio/…` needs a Relay sign-in (signed out: a page load goes to `/login?next=/studio/…`, an
  API call gets Relay's 401; Overlay's own `skp_pat_` tokens on `/studio/api/` pass through for
  Overlay to check, except to its setup, sign-in, session and account routes). `/o/`, `/sdk/` and `/media/` need none. One sign-in:
  [SIGN-IN.md](SIGN-IN.md).

Overlay behind the prefix: with `SKP_BASE_PATH=/studio`, a request its trusted proxy
(`SKP_TRUST_PROXY`) forwards with `X-Forwarded-Prefix: /studio` has its redirects under
`/studio/`, and the overlay URLs it gives are at the address the person reached Relay at
(`X-Forwarded-Host`), where Relay serves `/o/` too. The admin UI loads its files by relative
URLs and sends its API calls under its own page's path, so it works at `/` and at `/studio/`
alike. Overlay sees the real client address, so its LAN-only rules hold: with
`SKP_EXPOSURE=lan`, someone reaching Relay from the internet gets Overlay's "local network only",
except on a request Relay signed for a signed-in person (section 2: Relay has authenticated them,
through its tunnel too).

## CTD OBS Web under `/obs/` (RELAY MAX)

RELAY MAX runs CTD OBS headless in the same image, as a second child Relay supervises (lane
R1). Its web UI, **CTD OBS Web**, is served on Relay's port under `/obs/` only. The proxy is
`studio/obs-routes.ts` and `studio/obs-proxy.ts`. It finds CTD OBS through R1's supervisor
(`obsOf(services)`, `studio/obs.ts`, [OBS.md](OBS.md)): its web port, its status, and its
signer (`obs.identity`, audience `ctd-obs`).

The contract with CTD OBS Web:

- It listens on loopback (`127.0.0.1`) on `CTD_OBS_WEB_PORT` (default **4860**, Relay's
  `RELAY_PRO_OBS_WEB_PORT`), with base path
  `CTD_OBS_WEB_BASE_PATH=/obs` (for the links it builds). Relay forwards `/obs/…` with **the
  prefix stripped**, as for `/studio/` ([MAX-INTEGRATION.md](MAX-INTEGRATION.md)): `/obs/x` arrives
  as `/x` with `X-Forwarded-Prefix: /obs`, and the page's WebSocket `/obs/ws` as `/ws`. `/obs`
  redirects to `/obs/`.
- It answers `GET /healthz` on that port. That is the supervisor's readiness check, which Relay
  reads straight from the port. Through the proxy `/obs/healthz` is a path like any other: for
  signed-in admins and operators only.
- It trusts only Relay's signed `x-relaypro-identity` header for audience `ctd-obs`, with the secret
  in the file `CTD_OBS_IDENTITY_FILE` names: `$DATA_DIR/obs-config/relay-identity.key`
  ([SIGN-IN.md](SIGN-IN.md) → CTD OBS).

What the proxy does:

- Connects to `127.0.0.1:<the web port>` only, and only while the supervisor says its own child is
  there (state `starting` or `running`). While CTD OBS is stopped or between restarts nothing is
  connected, so whatever else might hold that port gets no request and no signed header.
- Forwards plain HTTP, **Server-Sent Events** (each event as it comes) and **WebSockets** (the
  upgrade, a GET with no body, goes upstream on a connection of its own with its own identity
  header, then bytes flow both ways). Bodies stream up to **8 MiB** (`OBS_MAX_BODY_BYTES`). It
  does not use Relay's 1 MiB body limit.
- Strips hop-by-hop headers, the client's `X-Forwarded-*`/`Forwarded`/`X-Real-IP`/`Via` and
  Cloudflare's visitor headers (`CF-Connecting-IP`, `True-Client-IP`), every `x-relaypro-*` and
  `x-ctd-*`, `Authorization`, and Relay's session cookie. It sets `Host`, `Origin` (when it was
  Relay's own), `X-Forwarded-For/-Proto/-Host/-Prefix`, and a fresh identity header for this one
  request. Nothing is forwarded without one.
- Answers with CTD OBS Web's own headers, except a `Set-Cookie` for Relay's own session cookie
  (`ctd_session`), which is dropped: the page is on Relay's origin, and its child never gets to
  sign anyone out of Relay or into another session.
- Gives CTD OBS Web **30 s** to begin an answer (`OBS_RESPONSE_TIMEOUT_MS`) and **10 s** to answer
  a WebSocket upgrade (`OBS_WS_HANDSHAKE_TIMEOUT_MS`). An answer that has begun is not timed.
- Keeps at most **256** WebSockets open at once (`OBS_MAX_TUNNELS`).
- An event stream or WebSocket ends within 30 s once the person signs out of Relay, is removed, or
  their role changes, and at once when Relay shuts down.

| Request | Answer |
| --- | --- |
| Signed out, a page load | 302 to `/login?next=/obs/…` |
| Signed out, anything else (a bearer token included) | 401 `unauthenticated` |
| Signed in, a role without CTD OBS (see SIGN-IN.md) | 403 `forbidden` |
| A change (not GET/HEAD/OPTIONS), or any WebSocket, from a foreign `Origin` or `Sec-Fetch-Site: cross-site`; a WebSocket with no `Origin` | 403 `origin` |
| A path that leaves `/obs/` after `..` (`%2e%2e` too) | 404 `not_found` |
| An encoded `/`, `\` or NUL (`%2f`, `%5c`, `%00`), a `\`, or an empty segment (`//`) in the path | 400 `bad_path` |
| A request target over 2 KiB / a body over 8 MiB / headers over Node's 16 KiB | 414 / 413 `too_large` / 431 |
| A WebSocket upgrade that is not a GET / that says it carries a body | 405 `method_not_allowed` / 400 `bad_request` |
| CTD OBS off (Relay Max runs it always; `RELAY_PRO_OBS=0` with the saved switch off is the one way), or not bound | **503** `obs_disabled` |
| CTD OBS on, but not running (restarting, stopped), not reachable, or not answering in time | **502** `obs_unavailable`, `Retry-After: 5`, `{ obs: { state, restarts } }` |
| A request whose body stops coming for 30 s | 408 `request_timeout` |
| One WebSocket more than 256 | 503 `obs_busy`, `Retry-After: 5` |

Every refusal and error is JSON (`{ error, code }`), except for a browser loading a page, which
gets a short HTML page saying the same thing. A WebSocket's refusal is written on its socket
before the upgrade.

Settings: CTD OBS's own (`RELAY_PRO_OBS`, `RELAY_PRO_OBS_WEB_PORT`, the Settings toggle) are the
supervisor's: [OBS.md](OBS.md). The proxy adds none.

## One interface

Plan: [docs/PLAN.md](../PLAN.md) section 9. A page under `/studio/` and a page of Relay's web UI
have the same header, the same menu and the same look, and each item of the menu leads to its
page in whichever half it is.

(Relay Max has another menu: [Relay Max: five items](#relay-max-five-items), below. There "the Studio"
is the one screen that runs a show, [ONE-SCREEN.md](ONE-SCREEN.md), and this half's pages are part of
the Library and of the one Settings.)

**The menu** is defined once, in `relay/shared/shell.ts` (`SHELL_NAV`): Dashboard, Live, Shows,
Overlays, Templates, Media, Chat, Reports, Destinations, Accounts, Assets, Settings, My account.
Live, Shows, Overlays, Templates and Media are Studio pages (`/studio/#/live` …), shown to every
signed-in person while the Studio is on; the rest are Relay's pages, with Destinations, Accounts
and Settings for Relay admins. Relay's web UI renders it from that file (Studio pages are full
page loads; `web/src/state/shell.ts` asks whether the Studio is on and remembers the answer in the
browser). The Studio gets it from Relay:

`GET /api/pro/shell` (Relay's session cookie; `401` signed out; `cache-control: no-store`) →
`{ brand, edition, words?, user: { username, role }, nav: [{ id, label, href }], account: [{ id, label, href }],
logout: { method, path, csrf: { header, from, field }, next }, studio: { enabled }, live: { path,
everyMs, profileKey, home, profiles, pairings }, version: { version, commit, buildDate,
apiRevision } }`. `nav` is already filtered for the person's role and the Studio's state.
`edition` is `"pro"` or `"max"` and `brand` is that product's name, "Relay Pro" or "Relay Max"
([OBS.md](OBS.md) → Relay Pro or Relay Max); the Studio's pages write the name they were given
(`overlay/src/ui/names.js`), and a page that gets no `edition` is Relay Pro's. Relay Max's
answer also has `words: { switcher, video }`, its two words for the video engine
([OBS.md](OBS.md) → The words a person reads); Relay Pro's has no such field.
Relay Max only: `videoOverlays: { path }`, where the Studio's overlays are put into
OBS ([OBS.md](OBS.md) → Overlays in OBS). It is there while the Studio and video
are both on, for admins and operators; the Studio's "Add to OBS" is drawn only with it
(`overlay/src/ui/switcher.js`). Relay Pro's answer never has it.
`account` is more links of the account menu for this person; `settings` and `files` are the tabs of
the Settings and Media pages (below). `live` says where the live side of
the header is read from (below); `version` is the build, for the footer. The whole answer for an
admin is in the plan, section 9.

`GET /api/pro/status` (the same session; `no-store`; read-only) → `{ profiles: [{ id, name,
color, status, startedAt, testMode }], pairings: [{ id, appName, code, expiresAt }] }`: every
streaming profile with its live situation, the default one first, and for an admin the pairing
requests still waiting (nobody else gets any). Relay's web UI has these from its live socket; a
Studio page asks this route every `live.everyMs` (5 s) while its tab shows. In Relay Max, while video is on,
the answer also has `video: { label, tone, pulse, quiet, href? }`: the header's Video chip, the same
word as on Relay's own pages (`relay/shared/server-obs.ts` `videoChip`), and for an admin where to
read more. Never the reason of a problem.

**The Studio's side.** In managed mode ([SIGN-IN.md](SIGN-IN.md)) the admin UI fetches
`/api/pro/shell` at the origin's root with the session cookie and draws Relay's header from it
instead of its own brand and menu. It uses only `href`s that start with one `/` and have no
backslash or control character, and sets labels as text. When the fetch fails (Overlay opened on
its own port 4848, the owner's break-glass sign-in) it keeps its own header. Its own Settings and
Connections pages are not items of the menu: they are two sections (**Overlays**, **Connections**) of
the product's one Settings. The shell's `settings` is the list of sections for this person, each
with its `group`, Relay's and these two; both halves draw it beside the page, each section a link,
and the menu marks Settings (the item with id `settings`, by its `covers`) on all of them. Under Relay's header the
Studio's Settings page is one page with everything on it (addresses, templates, integrations, how
the pages look, tokens, what is running), and the addresses its own tabs have (`#/settings/about`…)
lead to that part of it, or say where in Relay the thing is. Relay's **Basic
chat overlay** is not listed while the Studio is on (Relay Pro): a chat overlay is made from the Chat
template. Its address (`/settings?tab=overlay`) still opens, and the Studio's Settings page leads an
admin to it. Someone who is not an admin has the two
and their own account, and gets to them by **Settings** in the menu, which everyone has. In the same
way `files` is the row of tabs of the Library: the Studio's Overlays, Templates and Media, and
Relay's Assets, which is an item of the menu only while the Studio is off.

Live, Shows and Overlays are of the profile on screen (`overlay/src/ui/profile.js`): they show what
it feeds (a stream's `profiles`), say "Profile: …" under the title, and have "Show N from other
profiles". What no profile of this Relay is known to feed is always shown. On its own port there is
no profile, and every page shows everything.

The live side of the header (the profile switcher, who is live, test mode, the stream's status
with the time on air, the pairing banner) is drawn from `GET /api/pro/status`, checked like the
shell (a profile's colour is six hex digits or none, names are text). The profile on screen is
the one Relay's web UI remembers in this browser (`localStorage`, the shell's `live.profileKey`);
choosing another in the Studio's switcher is remembered there too, so Relay's pages open on it.
While Relay doesn't answer the status says "Reconnecting…", as Relay's own does. The footer is
drawn from the shell's `version`; its build link is Relay Pro's repository with the commit.
Under Relay Pro's header the tab's icon is Relay's (`/favicon.svg`: this product's, Relay Max's in
Relay Max; both are made by `npm run icons` in `relay/`), the page's own words say
Relay Pro (`overlay/src/ui/names.js`), and a theme or an accent chosen in the Studio is not
applied (the page, like its header, has Relay's colours and follows the system).

**The frame from the first paint.** Going between a page of Relay's and a page of the Studio's is
a full page load, and that stays. So that the frame doesn't vanish on each one, both halves draw it
before anything has been asked, from what this browser remembers (`localStorage`, this origin):

| Key | Written by | What |
|---|---|---|
| `relaypro.brand` | both | The product, "Relay Pro" or "Relay Max". Nobody's own: it stays after a sign-out. |
| `relaypro.who` | Relay's web UI | `{ v, id, username, role }`: who the frame was last drawn for. |
| `relaypro.build` | Relay's web UI | `{ v, version, commit, buildDate, apiRevision }`: the footer's line. |
| `skp.pro.frame` | the Studio | `{ v, id, role, shell }`: the last `GET /api/pro/shell` answer as the Studio checked it, and the Studio session it was for. |

Nothing in them is secret (a name, a role, a menu, a build), and none of them decides what a
person may do: the pages behind the frame check the session as they always did. The three that are
a person's are dropped at a sign-out in either half and when a session turns out to be over.

- **Relay's web UI** (`web/src/App.tsx`, `state/frame.ts`): while `GET /api/auth/me` is on its way,
  the frame is drawn for the person remembered (their menu by role, their name, the footer), with
  the page's spinner inside it; the answer takes its place in the same elements. With nobody
  remembered it is the spinner alone, as before (signed out, the next page is the sign-in page,
  which has no frame). The built page's `<script>` has `blocking="render"` (`vite.config.ts`) and
  the first render is synchronous (`main.tsx`), so the first thing a browser draws is the frame.
- **The Studio** (`overlay/src/ui/first-paint.js`, `pro-shell.js`: `recall`, `remember`, `forget`;
  `app.js`): a small script in `<head>` holds the frame's place and Relay's colours before anything
  is drawn; `app.js`, asked for with `blocking="render"`, then draws the header from the remembered
  shell and asks for the session, the shell, the settings and the page's file at once. What is read
  back from storage is checked exactly as Relay's answer is. When the session answers and it is
  someone else's (another person, or another role), the remembered menu goes at once and the frame
  alone stays (the name, an empty menu row marked busy) until Relay's answer says what theirs is.
  Relay's answer replaces the header only where it differs. If Relay gives no shell on that page
  load, the Studio's own header is the one, as with nothing remembered, and the memory is dropped.
  Only under a path (`/studio/`): on the Studio's own port nothing is read and nothing changes.
- **One loading look**: a 32 px ring in the middle of the room between the header and the footer,
  in both halves (`.main > .full-center` in Relay, `.loading-page` in the Studio). The header's
  fonts and mark are asked for with the page (`<link rel="preload">` in Relay's page; the Studio's
  first script adds the same), so its words don't change face a moment after they appear.
- A browser that doesn't know `blocking="render"` draws once before the script has run, and one
  that does may still, now and then, draw a frame between having the script and running it. In the
  Studio that frame has the header's place held (the bar's height and colours, the spinner) and
  the header's content comes a frame or two later; in Relay it is the empty page. Nothing moves
  in either.

**The page frame**, as Relay's web UI builds it (`relay/web/src/components/AppShell.tsx`; the
header's rules are the block "The header, the same in both halves" in `relay/web/src/styles.css`).
The Studio draws the same structure with the same look, each class with `pro-` before it
(`.pro-topbar` is `.topbar`; a state class such as `.is-live` keeps its name) and each token with
`--pro-` before it, in the block **RELAY PRO HEADER** of `overlay/src/ui/styles.css`. A change to
one half's frame is a change to both; `overlay/test/ui-pro-shell.test.js` compares the two part by
part on Relay's own stylesheet.

```
header.topbar                       sticky; two rows on wide screens (--topbar-h = --bar-h + --nav-h)
  div.topbar-inner                  the top bar (--bar-h, 56px)
    button.icon-btn.nav-toggle      the menu button, shown at 1100px and below (aria-controls="main-nav", aria-expanded)
    a.brand[href="/"]               img (/favicon.svg, 26×26) + span.brand-text "Relay Pro"
    div.profile-switcher            button.profile-button (dot, name, a live dot when another profile is on air)
                                    + div.menu.profile-menu (every profile with its status; "Manage profiles" for admins)
    div.spacer
    a.live-pill.live-summary        "2 live: …", when a profile other than the one on screen is on air
    a.live-pill.is-test             "TEST MODE", while the profile on screen is in test mode
    a.live-pill                     the stream's status; .is-live with span.live-elapsed (the time on air)
    div.user-menu
      button.user-button            span.avatar (first letter) + span.user-name.truncate
      div.menu[role="menu"]         div.menu-header (name, "Administrator" / "Operator"),
                                    a.menu-item "Account & security" (/profile),
                                    a.menu-item … the shell's `account` links (not an admin, the Studio on),
                                    button.menu-item.is-danger "Log out"
  nav#main-nav.nav[aria-label="Main"]   the menu row (--nav-h, 40px); .is-open = the drop-down at 1100px and below
                                    (Relay Max: in div.topbar-inner, after a.brand; below)
    div.nav-inner
      a.nav-link …                  one per item, in order; aria-current="page" on the current one
      div.nav-mobile-footer         in the drop-down only: "Signed in as <name> (<role>)" + Log out
main.main
  div.pairing-banner                admins, while an app asks to pair: its words + a.btn "Review"
  …                                 the page
footer.app-footer                   "Relay Pro v… · build … · API …"
```

In the Studio the banner is in `div.pro-banners` between the header and the page's `<main>`, and
the footer (`footer.pro-app-footer`) after it (the page's `<main>` is replaced on every route).

The menu has its own row because thirteen items do not fit beside the brand, the profile switcher
and the user menu in a 1280 px window. From 1101 to 1240 px the items are a little tighter; at
1100 px and below the row is gone (`--nav-h: 0px`) and the menu opens under the top bar from the
menu button; at 760 px and below the brand is its mark alone.

**Relay Max has one row.** Its five items do fit, so on a window wider than 1100 px `nav.nav` stands in
`div.topbar-inner`, after the brand, and the header is 48 px high instead of 96 (`--nav-h: 0px`,
`--bar-h: 48px`): in the Studio that height is the picture's. The bar is as wide as the window. The
profile switcher, the chips and the account stand together at its right end, so the brand and the menu
never move, whatever comes or changes there. The document has the parts in that same order: the Tab key
goes from left to right. When the row gets crowded the chips say less first (the names of the other
profiles on air below 1800 px, "Running" below 1440 px, the second word of each below 1280 px, and there
the Video chip steps back while all is well), then the profile's name and the person's are cut, and only
then the menu scrolls. At 1100 px and below it is Relay Pro's drop-down. The styles know by where the
menu is (`.topbar-inner > .nav`) and, for the height, by `data-edition="max"` on the page's root: set by
`relay/web/src/edition.ts`, and in the Studio by `app.js` and, before the first paint, `first-paint.js`.

**Log out** signs out of Relay, from either half, the way Relay's web UI does it
(`relay/web/src/api.ts`): `GET /api/auth/me` gives the session's `csrfToken`; `POST
/api/auth/logout` with it in the `x-csrf-token` header and the session cookie (no body) ends the
session and clears the cookie; then the page goes to `/login`, Relay's sign-in. The shell's
`logout` says exactly this, so the Studio does not hard-code it. A `/studio/` page loaded after
that is sent to Relay's sign-in like any signed-out page load.

**The look.** Overlay's admin stylesheet uses Relay's design tokens (`:root` in
`relay/web/src/styles.css`: Night by default, Paper with `prefers-color-scheme: light`) and Relay's
fonts from `/fonts/*.woff2`, which Relay serves on the same origin; with fallbacks for when the
admin UI is opened on Overlay's own port. Overlay pages for OBS (`/o/`, `/sdk/`, templates) keep
their own styles.

### Relay Max: five items

Relay Max ([ONE-SCREEN.md](ONE-SCREEN.md)) has five items for everyone who signs in (`SHELL_NAV_MAX`):
**Studio** (`/`), **Shows** (`/studio/#/shows`), **Library** (`/library`), **Reports** (`/reports`)
and **Settings** (`/settings`). Its answer differs from Relay Pro's in this:

- An item of `nav` can have `covers`: the other addresses it is marked on, each with everything
  under it. `/status`, `/chat`, `/obs` and `/studio/#/live` are the Studio's. `shellCurrent`
  (Relay's pages) and `currentOf` (`overlay/src/ui/pro-shell.js`) read it the same way.
- `files` has the tabs of the Library, which are Media's and more, and `settings` the sections of
  Settings for this person: the same tabs as Relay Pro's, with Destinations, Accounts, Streaming
  profiles and My account among them, each with the `group` it is listed under (`shellFiles`,
  `shellSettings`).
- `video: { href: "/obs/" }` while video is on, for admins and operators. OBS is no item of
  the menu, so this is how a page knows video is on (`shellHasObs`) and where OBS is.
- `account` is **Account & security** (`/profile`), and `live.home` is `/status`: the old
  dashboard, which the header's status chip opens.
- The Studio's item has the id `obs`. OBS's own page, built in another repository, draws
  this menu too and marks the item with that id as the page shown.

**The Library and Settings are made of pages with an address each**, some Relay's and some the
overlay pages'. Both halves draw the same list beside such a page: the Library's tabs above it, the
sections of Settings at its left, or behind one button at 900 px and below
(`relay/web/src/components/SectionFrame.tsx`, `overlay/src/ui/sections.js`; one block of styles in
both, `section-frame.css` and "SECTIONS" in `overlay/src/ui/styles.css`, compared by
`overlay/test/ui-sections.test.js`). So there is one header, no page inside a page, and every old
address is still the page's own. `/library` opens the first tab. The Library's tabs are drawn by what
draws Media's in Relay Pro (`FileTabs.tsx`, `linkTabs`). A new settings tab is one line in
`SETTINGS_TABS` and its place in `MAX_SETTINGS_GROUPS`, and both halves list it.

What the overlays need is the section **Overlays** (`/studio/#/settings`), the same page as Relay
Pro's tab of that name; `/studio/#/settings/users`, `security`, `audit` and `account` say there where
those settings are. An address with no page says "Page not found" in both halves; in Relay Pro it
opens the dashboard or Live, as it always did.

## Settings

On Relay (Relay Pro's container):

| Variable | Default | What |
| --- | --- | --- |
| `STUDIO` | on | `off` (or `false`, `0`, `no`) turns the Studio off |
| `OVERLAY_DIR` | `./overlay`, else `../overlay`, from Relay's working directory | Where Overlay is (`src/main.js` in it); `/app/overlay` in the image, the repository's `overlay/` when Relay runs from `relay/` |
| `OVERLAY_PORT` | `4848` | Overlay's own port (`SKP_PORT`) |
| `RELAY_INTERNAL_PORT` | `0` (a free port picked at each start) | The internal link's loopback-only plain-HTTP listener (`127.0.0.1`, `/api/v1` only), which the Studio's built-in CTD Relay connection uses (docs/PLAN.md §3, relay/docs/API.md §20.2). Never map or forward it |
| `SKP_*` | | Passed on to Overlay as they are (`SKP_HOSTS`, `SKP_PUBLIC_URL`, `SKP_GITHUB_TOKEN`, `SKP_LOG_LEVEL` …), except those Relay sets itself, below |

What Overlay gets (`studio/config.ts`, `studioChildEnv`):

| Variable | Value |
| --- | --- |
| `SKP_DATA_DIR` | `$DATA_DIR/overlay` (made 0700) |
| `SKP_CONFIG_DIR` | `$DATA_DIR/overlay-config` (made 0700): `config.json` and Overlay's master key |
| `SKP_PORT` | `OVERLAY_PORT` |
| `SKP_BASE_PATH` | `/studio` |
| `SKP_TRUST_PROXY` | the operator's list, plus `127.0.0.1,::1` |
| `SKP_EXPOSURE` | `lan` unless set |
| `SKP_HOST` | `0.0.0.0` unless set (the proxy connects to 127.0.0.1, so it must include loopback) |
| `SKP_FFMPEG` | Relay's `FFMPEG_BIN` unless set |
| `SKP_LOG_LEVEL` | from Relay's `LOG_LEVEL` unless set |
| `SKP_HOSTS` | unless set (in Relay's environment or `hosts` in Overlay's `config.json`), what Relay knows: the OBS ingest host setting, `LAN_HTTP_HOST`, this machine's LAN addresses (not inside a container), the public address' host; LAN ones first (`studio/hosts.ts`, read at every start). Overlay builds the overlay URLs it shares with CTD OBS for them |
| `SKP_RELAY_IDENTITY_FILE` | `$DATA_DIR/overlay-config/relay-identity.key` (0600): the identity header's secret; turns on Overlay's managed mode ([SIGN-IN.md](SIGN-IN.md)) |
| `SKP_RELAY_INTERNAL_URL` | `http://127.0.0.1:<RELAY_INTERNAL_PORT>/api/v1`: Relay's API on the internal link. With the next one, Overlay keeps the connection **Relay Pro (built in)** (**Relay Max (built in)** in Relay Max: see `SKP_PRODUCT_NAME`), following every profile, with no pairing (`overlay/src/connectors/builtin-relay.js`; a non-loopback address is a startup error) |
| `SKP_RELAY_INTERNAL_TOKEN_FILE` | `$DATA_DIR/overlay-config/relay-internal.token` (0600): the built-in token Relay issues at startup, named "Relay Pro Studio (built in)" in Relay Pro and "Relay Max overlays (built in)" in Relay Max (Settings → API shows this product's name for it, whichever it was issued as; Relay finds it by its id). Overlay re-reads it when Relay answers 401 and every 30 s; delete it and restart Relay to rotate the token |
| `SKP_RELAY_EDITION` | `pro` or `max`: which product this Relay is (`RELAY_EDITION`). Always set by Relay, whatever its own environment says. With `max`, Overlay also shares its overlays at `http://127.0.0.1:<OVERLAY_PORT>`, for the video engine on the same machine: see below |
| `SKP_PRODUCT_NAME` | Always set, last (an operator's own value never reaches Overlay): `Relay Pro` or `Relay Max`, the product this server is (`RELAY_EDITION`). Words only: see below |

### The product's name in Overlay's own words (`SKP_PRODUCT_NAME`)

Overlay's server does not know which of the two products it is a part of; its pages learn it from
the header's answer (`GET /api/pro/shell`), but what the server writes itself has no header to ask:
a connection's name, a connector's name and guide, a refusal's message, a line of the log. So Relay
says it at every start, and `overlay/src/product.js` is where those words ask.

- **What follows it.** The built-in connection is made as **`<name> (built in)`**, and one this
  code named before (`Relay Pro (built in)`, `Relay Max (built in)`, `CTD Relay (built in)`) is
  renamed at the next start; a name a person gave it stays. The `ctd-multistream` connector's name,
  settings help and guide say the product, never "CTD Relay" (on Connections and in an overlay's
  Fed by: "Relay Max · feeds chat, alerts…"). Messages about being run by Relay say it ("sign in to
  Relay Max"), and so do the log's lines.
- **What never follows it.** Ids, scopes, stored values, API fields and anything a client matches
  on: the connector is still `ctd-multistream`, the connection's `source` still `relay-pro`. Overlay
  does nothing differently for the name, and it is not how anything learns the edition.
- **Checked.** 2 to 40 characters: letters, digits and single spaces, starting with a letter. A
  value that is anything else is left out with a warning at startup, and so is one set without
  Relay's own variables (`SKP_RELAY_IDENTITY_FILE` or the internal link): a name never stops
  Overlay, and CTD Overlay on its own keeps its words whatever the variable says.
- **Without it** every word is what it was before Relay Max: "Relay Pro" where a sentence is about
  being run by Relay, "CTD Relay" and "CTD Overlay" elsewhere.
- **Which OBS a sentence means** is not decided here. In Relay Max's pages it is the one inside it, by
  the word in the header's answer (`words.switcher`, `overlay/src/ui/names.js`), and in Relay Pro's
  the one on a person's own computer: the server's own words name the product only.

Nothing else of Relay's environment reaches Overlay (only `PATH`, `HOME`, `TZ`, locale and the
like): Relay's own secrets stay with Relay. More variables for Overlay are added in `main.ts`,
in `studioChildEnv` (functions read at every start).

**`SKP_RELAY_EDITION=max`: the overlays are shared with OBS with nothing set.** The
video engine of Relay Max runs on the same machine as Overlay, so Overlay's own port on loopback
always works for it. In Relay Max that address is one of the addresses Overlay shares
(`addresses.builtin` beside `local` and `public`: `overlay/src/app.js` `shareBase`):

- With an address on the local network (`SKP_HOSTS`) or a public one (`SKP_PUBLIC_URL`), those
  are what the overlay URLs use, exactly as in Relay Pro. An OBS plugin on another machine gets
  an address it can open, never loopback. `builtin` is only named beside them.
- With neither, the overlay URLs use the loopback address (`default: "builtin"`). So the overlays
  are shared all the same, and no warning asks for `SKP_HOSTS`. An app on another machine reads
  `builtin` as what it is; it never passes for a local network address.
- Relay gives the engine's own built-in token the loopback address in every case: on
  `GET /api/v1/profiles/{id}/overlays` over the internal link, the origin of each URL (and of its
  scene URLs) is the `builtin` one, and `meta.addresses` says `local` is that
  (`relay/server/src/api/obs-builtin.ts`). No other token gets that answer.

In Relay Pro (`SKP_RELAY_EDITION=pro`) none of this exists: no `builtin` address, and what is
shared and warned about is as it was. Putting an overlay into a scene is Relay's own doing in
Relay Max: [OBS.md](OBS.md) → Overlays in OBS.

Moving over from regular CTD Overlay: `relay-pro import` puts its `/data` in `$DATA_DIR/overlay`
and its `/config` (with its master key) in `$DATA_DIR/overlay-config`, and makes its paired CTD
Relay connection the built-in one ([MOVING-OVER.md](MOVING-OVER.md)).

## Ports

| Port | What |
| --- | --- |
| 8443 | Relay's web UI and API; the Studio under `/studio/`; `/o/`, `/sdk/`, `/media/`; CTD OBS Web under `/obs/` |
| 4848 | Overlay's own port, published for OBS on the LAN (`OVERLAY_PORT`). Never forwarded on the router |
| 4860 | CTD OBS Web (`RELAY_PRO_OBS_WEB_PORT`): loopback inside the container only, reached through `/obs/` on 8443. Never published |
| `RELAY_INTERNAL_PORT` | Loopback inside the container only (the internal link); never published |

## Running it

- From the repository: `cd relay && npm run dev` starts Relay, which finds `../overlay` and runs
  it. Open `http://localhost:8443/studio/` (with `TLS_MODE=off`) and sign in to Relay: the Studio
  opens as that person (Relay's setup code is the only one).
- The image: `docker build -t relay-pro .` from the repository root (the root `Dockerfile`:
  Relay's image with Overlay copied to `/app/overlay`; nothing is installed for it). Publish 4848
  besides Relay's ports: the root `docker-compose.yml` (`docker compose up -d --build`) and
  `deploy/truenas/relay-pro.yaml` do.

## Tests

- `relay/server/src/studio/*.test.ts` (Vitest): the supervisor with a stand-in child, the
  proxy, the settings.
- `relay/server/src/studio/obs-routes.test.ts` (Vitest): the `/obs/` proxy against a stand-in CTD OBS
  Web that checks the identity header as CTD OBS must, and against the real stub (R5). It covers roles, header stripping, replay,
  audience mix-up (against Overlay's own verifier too), path traversal, oversized requests,
  cross-site requests, SSE and WebSockets (both ended with the session, and with Relay), the
  child's cookies, the timeouts and limits, and the 503 and 502.
- `relay/server/src/studio/obs-proxy.e2e.test.ts`: Relay's app with the real stand-in CTD OBS
  started by its supervisor, on Relay's own port, the LAN port, the tunnel's listener and the
  internal link (a few seconds).
- `relay/server/src/studio/studio.e2e.test.ts`: Relay's app with the real Overlay (a few
  seconds). `SKIP_STUDIO_E2E=1` skips it.
- One interface: `relay/server/src/http/routes/shell.test.ts` (`GET /api/pro/shell`: signed out,
  per role, the Studio off, the sign-out it describes), `relay/web/src/components/app-shell.test.tsx`
  (the menu Relay's web UI draws), `relay/web/src/router.test.ts` (the menu and Relay's pages agree).
- `overlay/test/base-path.test.js` (`node --test`): `SKP_BASE_PATH`, and the admin UI signing in
  through a proxy at `/studio/` in a real browser.
