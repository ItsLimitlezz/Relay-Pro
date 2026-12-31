# Changelog

CTD Overlay's versions, newest first (numbering: the hub's CONVENTIONS). How a release is made and
deployed: [`docs/RELEASE.md`](docs/RELEASE.md). Versions before 0.15.10 are described in their pull
requests (0.10.0: #21 and #22; 0.15.0: #23).

## Unreleased: Relay Pro

Not released yet: `package.json` stays 0.25.0. Releasing is a separate step with the owner. Per the
version rule (a feature added: +0.10.0), the release will be **0.35.0** unless the owner decides
otherwise. These changes run inside Relay Pro (CTD Relay and CTD Overlay as one install, the
repository's `docs/PLAN.md`); standalone CTD Overlay works as before when none of the new settings
is set.

- **No D/PRTMNT in the platform itself.** The TAKEOVER show package no longer comes with it. An overlay
  already on it keeps working: its template is kept in the data folder. Chat and Alerts are 1.0.1 with
  CTD Overlay as their author (same look, same ids), and examples and sample data no longer name
  D/PRTMNT. Importing v0 needs TAKEOVER installed first (README, Moving from v0).
- **Recurring shows.** A show can repeat every week on the days you pick (New show, or Details). Once a
  night is over and off air, the show moves to its next night by itself with the same lineup, REC and
  who's on reset, and the old cues cleared. API `repeatDays`, command line `--repeat fri,sat`.
- **Old cues can be cleared.** Timeline → More has "Clear old cues" (finished ones that won't come again)
  and "Delete all cues" (an empty timeline). API `POST /shows/{id}/cues/clear`, command line
  `skp show clear`.
- **In Relay Pro, one way to make a chat overlay: the Chat template.** The basic chat overlay is no
  longer listed in Settings. Links to it keep working, and Settings → Overlays has the way to it for an
  admin. In Relay Max, and on CTD Overlay's own address, nothing changes.
- **Inside Relay Pro too, these pages are part of the Library and of the one Settings.** What the
  entry below says of Relay Max holds for Relay Pro: Overlays, Templates and Media under the
  Library's tabs, Overlays and Connections as sections of Settings. Its menu has seven items. An
  address with no page still opens Live there.
- **In Relay Max, "OBS" in place of "the Switcher".** "Add to OBS", "Role in OBS", "Follow OBS": the OBS
  inside Relay Max. The word comes with Relay's header, as before. Entries further down that say "the
  Switcher" are about the same page.
- **In Relay Max the pages say only Relay Max's words.** A template's description, a setting's help and
  an error message are written once for every edition; Relay Max reads them with its own names (OBS,
  Relay Max), and leaves out references to this project's specification. Links for another
  computer are under **For another computer**. Relay Pro and CTD Overlay on its own are unchanged.
- **Inside Relay Max, these pages are part of the Library and of the one Settings.** Overlays,
  Templates and Media have the Library's tabs above them; Overlays and Connections are sections of
  Settings, in a list beside the page. An address with no page says so. Inside Relay Pro and on its
  own nothing of this changes anything.
- **In Relay Pro, one app instead of two side by side.** Live, Shows and Overlays follow the profile
  chosen in the header, and what other profiles feed is one click away. Settings and Connections are
  tabs of Relay Pro's one Settings page, everything about overlays on one of them; Media has Relay's
  Assets beside it. A show that is on air says so in Shows as it does on Live. The connection to
  Relay Pro itself is called "Your streams". On CTD Overlay's own address nothing changes.
- **By keyboard, you stay where you were.** Connections no longer drops the focus when it refreshes
  or after Turn off. Under Relay Pro's header the small-screen menu closes on a press outside it
  and when the focus leaves it.
- **The header stays when a page opens.** In Relay Pro, opening Live, Shows, Overlays, Templates or
  Media from another page no longer shows an empty page with "Loading…" in a corner that then jumps
  down when the header arrives. The header and menu are there from the first moment (the browser
  remembers them from the last visit; Relay still decides what is shown, and signing out forgets
  them), and a page that is loading shows the same spinner in the same place as the rest of Relay
  Pro. The page also asks for everything it needs at once, so it is ready sooner. On CTD Overlay's
  own address nothing changes.
- **Inside Relay Max, "Add to the Switcher".** An overlay's page has one button that puts the
  overlay into the scene on air in the Switcher, at its own size, on top, and says what happened.
  The page sends the overlay's id only; Relay's server does the rest. The URLs to copy stay,
  closed, under "For OBS on another computer". Inside Relay Pro and on its own the page is as it
  was ("Add to OBS").
- **Inside Relay Max, the Video chip is in the header here too**: Running, Starting, Restarting,
  Stopped or Problem, as on Relay's own pages, and for an admin a link to Health and logs.
- **Inside Relay Max, overlays are shared with nothing set.** Relay now says which product this is
  (`SKP_RELAY_EDITION`: `pro` or `max`). With `max`, the overlays are also shared at this
  platform's own port on loopback (`meta.addresses.builtin`), where Relay Max's video engine
  reaches them. Connections no longer says "0 overlays" or asks for `SKP_HOSTS` there, and says
  "Shared with the Switcher". With `SKP_HOSTS` or `SKP_PUBLIC_URL` set, apps on other machines get
  those addresses as before, never loopback.
- **Relay Max reads as one app here too.** Relay Max puts the picture together itself, in the
  Switcher, so under its header these pages no longer send anyone to OBS, "CTD Relay" or "CTD
  Overlay": "paste it into a browser source in the Switcher", "Role in the Switcher", "Follow the
  Switcher", "Switcher scenes", "converted for the Switcher", and a template that comes with the
  app is "Made by Relay Max" with no "Works with OBS 30 or newer" line. Under Relay Pro's header,
  at this app's own address and in CTD Overlay on its own every one of these is as it was. Only
  the URLs under "For OBS on another computer" still name OBS.
- **Under Relay, what feeds the overlays is the product, never "CTD Relay".** Relay now tells this
  server which product it is a part of when it starts it (`SKP_PRODUCT_NAME`: `Relay Pro` or `Relay
  Max`; `docs/RUNNING.md`). The built-in connection is "Relay Max (built in)" in Relay Max (one
  named by this app before is renamed at the next start; a name you gave it stays), its connector
  reads "Relay Pro" or "Relay Max" on Connections and in an overlay's Fed by, and this server's own
  messages ("sign in to Relay Max", "is built into Relay Max and can't be deleted") and log lines
  say the same. Words only: no id, scope, stored value or API field changes, and without the
  variable nothing does. A value that isn't short plain text is left out with a warning.
- **Under Relay Pro, accounts follow Relay's users.** Someone removed in Relay Pro has their
  account here turned off at once: its API tokens are refused and its sessions end, while the
  account, what they made and the audit log stay. A role changed in Relay Pro is changed here at
  once, and a token never does more than its user's role. Relay Pro sends the list of its users
  itself, signed (`PUT /api/v1/relay/people`, managed mode only; nobody else can call it), at each
  start, on each change and every 30 s. `GET /api/v1/users` marks an account that is off with
  `disabled: true`. Accounts from before Relay Pro are left alone, and the owner's account is never
  turned off.
- **Under Relay Pro, the Users page's API adds nobody.** `POST /api/v1/users` answers
  `409 managed`: an account made here could never sign in. People are added in Relay Pro.
- **Phones.** Settings lists (About, Security) put each name over its value on a phone, and a long
  badge wraps instead of pushing the page sideways. A checkbox or radio stays beside its words when
  they take more than one line. The Settings tabs fade at the edge they scroll past. Under Relay
  Pro, the header's menu items and Log out are 44 px tall on a touch screen and its top-bar controls
  take a press 44 px tall, as in Relay. Light theme: green, amber and red are a step darker, so
  badges are 4.5:1 on their tint.
- **Relay Pro's logo from the first moment.** Under Relay Pro the browser tab no longer shows CTD
  Overlay's icon while the page loads, and the built-in connection has Relay Pro's logo.
- **Saved DJs.** Shows → **Saved DJs** keeps DJ names, each with its logo. Pick one in a lineup or in
  Acts tonight and the logo comes with the name. Deleting or changing one leaves lineups already
  saved as they are. API: `/api/v1/djs`; `GET /api/v1/acts` lists them first (`saved: true`).
- **One interface with Relay Pro** (the repository's `docs/PLAN.md` §9). Opened through Relay Pro,
  the admin UI draws Relay Pro's page frame instead of its own header: the brand, the one menu
  (Dashboard, Live, Shows … Settings, the same items in the same order as on Relay's pages), the
  profile switcher, who is live, test mode, the stream's status with the time on air, the account
  menu with a Log out that signs out of Relay, the pairing banner and Relay's footer. It reads them
  from Relay (`GET /api/pro/shell`, `GET /api/pro/status`) and takes both answers as untrusted
  input. Its stylesheet has Relay's look (tokens, buttons, fields, cards; Night, or Paper when the
  system is light). Under that header the tab's title and icon are Relay Pro's, the pages' own
  words say Relay Pro, and a theme or an accent chosen here is not applied. Its own Settings and
  Connections pages are reached from Relay's Settings page (admins) or the account menu (everyone
  else). When Relay can't be asked (opened on its own port, the owner's break-glass sign-in) it
  keeps its own header; outside managed mode nothing changes.
  Four details of the look are Relay's too: a page's title stays at the top of its row beside
  taller buttons (the same place on every page), an empty list's title is in the heading face (as
  written on Overlay's own port, where it can carry a name; uppercase under Relay Pro's header, see
  below), a tab is as tall as Relay's (41 px), and on a phone the title keeps its size.
- **Pages that read as Relay Pro's own.** Under Relay Pro's header (on Overlay's own port every
  page is as it was):
  - Live, Shows, Overlays, Templates, Media and Connections say what they are for in one line under
    the title, as Relay's pages do.
  - An empty list is drawn as Relay's: an icon of what it is a list of, an uppercase title, in a
    card.
  - A dialog has a ✕ (named "Close") in its title bar, Cancel is the quiet button, and a box that
    must be filled in has a red asterisk after its label.
  - The Settings page is headed **Overlay settings**, as the link to it says, and so is the
    browser tab; sentences that point to it say "Overlay settings" too.
  - **Live** has **Go live on the Dashboard** while the profile on screen is offline.
  - A template's "Connections it can use" says where they are connected now: the platforms under
    Accounts, Spotify and OBS in Settings (links for an admin; "Ask an administrator" otherwise),
    not "on the Connections page".
  - The pages' own sentences say Relay Pro where they said "this platform" or "the platform", the
    About tab's card is "Overlays and shows", and where a role is named it is Relay Pro's ("An
    administrator sets connections up", not "Owners and admins").
  A toast's words are the same size as before; the toast itself is the page's text size, as Relay's.
- **Settings and Connections, through Relay Pro, without what Relay Pro's own pages do.** For
  someone who came through Relay Pro (not on Overlay's own port, where every page is as it was):
  - **Users** is no tab: people, their roles, passwords and two-factor are managed in Relay Pro's
    settings. Its address (`#/settings/users`) says so, with a button to Relay Pro's Users tab.
  - **Security** is no tab: who can reach it, and HTTPS, are Relay Pro's Remote access and HTTPS
    tabs. Its address (`#/settings/security`) says so, with buttons to both. The addresses OBS
    opens the overlays at, which only that tab had, are in **About** ("Overlay addresses").
  - **Appearance** has what works under Relay Pro's header, the density. The theme and the accent
    are not listed, and the installation's name and logo (the Studio's own header only) are away.
  - **Connections** says that Twitch, Kick, YouTube and the other platforms are connected in Relay
    Pro, under Accounts, in place of "Coming in later versions". The connections it has stay; a
    connection to another server is set up from "Connect another server", closed until asked for.
  Relay Pro's Settings and Accounts pages are its admins': anyone else reads "Ask an
  administrator" where an admin gets the link, as on the API tokens tab.
- **Fixed: a template's live preview through Relay Pro.** The preview was asked for at the root
  `/o/~p.…`, which Relay forwards without saying who is signed in, so it stayed empty (401). It is
  asked for under the base path now, like the preview images.
- The page as served is titled "Loading…" until the app sets "<page> · <product>".
- The built-in connection is made as **"Relay Pro (built in)"**. One still named "CTD Relay (built
  in)", as it was made before, is renamed at the next start; a name someone gave it stays.
- **`SKP_BASE_PATH`** (#41): the admin UI and API work behind a trusted proxy under a path (Relay
  Pro's `/studio/`). A request the proxy (`SKP_TRUST_PROXY`, required with it) forwards with
  `X-Forwarded-Prefix` gets its redirects under the path, and the overlay URLs it gives are at the
  address the person reached the proxy at. The admin UI loads its files and API by relative URLs,
  so it works at `/` and under the path alike. Overlay URLs (`/o/…`) are unchanged.
- **Managed mode: one sign-in** (`SKP_RELAY_IDENTITY_FILE`, #43): with the secret Relay Pro writes,
  Overlay takes the person Relay signed in (a signed `x-relaypro-identity` header, refused from
  anywhere but its trusted proxy on loopback) as its user: Relay's admins are admins, operators
  operators, the one who set Relay Pro up the owner. No setup code (`POST /api/v1/setup` answers
  `409 managed`); Overlay's own sign-in is off except the owner's from the local network
  (break-glass). API tokens work as before. The rules that let only the local network in (lan mode,
  setup, break-glass) use **`isLanClient`** (#49): RFC 1918, loopback, link-local, CGNAT and IPv6
  unique-local only, so TEST-NET and other reserved addresses (Relay Pro's `192.0.2.1` for a tunnel
  visitor it can't name) are nobody's LAN.
- **The built-in CTD Relay connection** (#39): with `SKP_RELAY_INTERNAL_URL` (a loopback address)
  and `SKP_RELAY_INTERNAL_TOKEN_FILE` set, Overlay keeps one connection, **Relay Pro (built in)**,
  following every profile, with no pairing. It can be turned off or renamed, not deleted or paired;
  its address and token are Relay Pro's. The token file is re-read when Relay answers 401 and every
  30 s. Set both variables or neither.
- **Shows find their stream** (#38): when a CTD Relay profile goes live, the show it belongs to is
  found by itself (fed by that profile, else the one whose go-live is nearest: within 90 minutes,
  not already live, tonight's); its go-live moves to the real one, REC starts from 0:00, and Live
  says so with Undo (standard 09 §9.1). A setting per show (`findsStream` on POST/PATCH /shows,
  `--finds-stream`), on by default for new shows. **Acts tonight** on a TAKEOVER overlay's page:
  "these acts at these times", with a show made behind the scenes when it has none.
- **Fixed: the admin headers on `/o/%2e%2e/`** (#49). That path is the admin UI at `/`, but it got
  an overlay page's headers (without the admin CSP's `frame-ancestors 'none'`). The admin headers are now decided on
  the routed path, on Overlay's own port and behind any proxy alike.

## 0.25.0 (2026-11-29): built-in templates can be hidden

A feature added (+0.10.0): the largest change in this release. No data moves to a new format, so
rolling back to 0.15.10 needs only the image line (docs/RELEASE.md §4).

- **Hide built-in templates from the new-overlay list** (#25). Settings → Templates lists the
  templates that come with CTD Overlay, each with **Show in the new-overlay list** (on by
  default). A hidden one isn't offered under Overlays → New overlay. Nothing is deleted: it stays
  installed and in Templates (tagged **Hidden**, with **Show in the new-overlay list** to put it
  back), the overlays on it keep running and upgrading, and its own page still makes one. Also
  `PATCH /api/v1/templates/<id>` `{ "hidden": true|false }` (the list gives `bundled` and
  `hidden`), and `skp template hide|unhide <id>`. Templates you installed are uninstalled instead.
- **A template source finds its release past the newest 30** (#26). A source with a tag prefix
  read only a repository's newest 30 releases, so in a repository with two templates (takeover-v…
  and gta-v…), about 30 releases of one hid the other's newest and its source said "no release".
  It now reads 100 a page until a page has one with its prefix, at most 10 pages, with an ETag per
  page: an unchanged check is one 304 per page.
- **Templates → Automatic updates says what each source updates** (#27), as the CTD OBS plugin's
  Overlays dock does: `owner/name · takeover-v → Takeover - DPRTMNT (installed v1.3.0, latest
  v1.4.0)`.
- **Release steps** (docs/RELEASE.md): check nothing is live first, stop the app before the
  snapshot, and check Relay shows CTD Overlay online with the same counts afterwards.

## 0.15.10 (2026-11-24): fixes

- **Phone video is tagged BT.709 again on ffmpeg 8.** Since ffmpeg 7.1, ffmpeg takes a clip's
  colour tags from its pictures, over `-color_primaries` and `-color_trc`. On ffmpeg 8 (the image
  ships 8.1.3) a converted clip came out with its matrix tagged and its primaries and transfer not,
  so a player had to guess them. The tags now go on the pictures as well, with the range, so every
  converted clip says BT.709, limited range, on ffmpeg 6, 7 and 8.
- **Clips in other colours are converted to BT.709, not only tagged.** An SDR clip whose file names
  other colours (BT.601 from an older Android phone, P3, BT.2020) is converted with zscale; full
  range and RGB clips are converted by the scaler. iPhone HDR is tone-mapped as before. Without
  zscale (or if zscale refuses the clip's colours) it is converted without, and tagged all the same.
- **Admin UI: a button pressed before its page finished loading keeps the focus.** Shows' "New
  show", pressed by keyboard while the list was still loading, gave the focus to the page when its
  dialog closed. Seen as a flaky browser test under load.
- **The image's ffmpeg is the one CI tests.** The Dockerfile pins Alpine 3.24 (ffmpeg 8.1.x), and CI
  and the image build run the media tests inside the built image.
- **Image builds:** a `vX.Y.Z` tag (pushed, or chosen when the workflow is run by hand) builds and
  pushes `:X.Y.Z` and `:sha-<short>`; the tag must match `package.json`. Pushes to `main` no longer
  build (prod builds only, per the hub's build policy); run the workflow by hand on `main` for
  `:latest`.
