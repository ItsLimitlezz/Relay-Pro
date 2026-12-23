# Relay Pro: the plan

**Relay Pro** is CTD Relay and CTD Overlay as one product: one install, one address, one sign-in,
and one connection for CTD OBS and the phone app, which get everything from it. Regular Relay and
regular Overlay are sunset once Relay Pro has run real shows. Juan's brief, 2026-12-10:

- **Simple when you don't need power, powerful when you do.** For TAKEOVER: say "these acts at
  these times", and the rest happens. When a stream goes live, Relay Pro finds the show it
  belongs to (go-live at 9:30, a show scheduled for 9:35: the same night) and runs it.
- **CTD OBS connects to one server** and gets everything there: overlays, scenes, the show. OBS
  tells it when it records or stops, with a plain webhook too.
- **Nothing opened on the OBS computer.** Remote access by forwarding 443/80 to Relay's own HTTPS
  (Let's Encrypt, IP certificate, no domain needed); a Cloudflare tunnel is an optional alternative
  (off unless a tunnel token is set). Remote OBS video over encrypted SRT (UDP 8890, plus 5000 only
  for SRTLA). Never 1935 (owner's decisions, 2026-12-11, below).
- **Move over from regular Relay and Overlay**: users, connections and platform API keys, and the
  overlays with their URLs.
- Later: CTD's own platform API keys in release builds, so people download it and sign in.

**The owner's decisions (2026-12-11)**, which every document follows:
- One owner runs this privately.
- Web traffic: the router forwards TCP 443 and 80 to Relay's own HTTPS (a Let's Encrypt
  certificate for the public IP; no domain needed). The Cloudflare tunnel is an optional
  alternative, off unless a tunnel token is set; with a token set Relay skips Let's Encrypt, so it
  is one or the other.
- Remote OBS video: UDP 8890 (SRT) forwarded, plus UDP 5000 only for SRTLA bonding, encrypted with
  Relay's SRT passphrase. 1935 (RTMP) is never forwarded.
- The OBS computer never has a port opened: the CTD OBS plugin dials out to the server (the OBS
  uplink, API §12.3).
- No VPN advice for any of this.

It is built on the two codebases as they are, not rewritten (docs/PLAN-relay-merge.md, under
overlay/docs, has the reasoning): Relay's TypeScript server is the front door; Overlay's
dependency-free JavaScript runs beside it as a process Relay Pro supervises.

## Layout

| Path | What |
| --- | --- |
| `relay/` | CTD Relay (TypeScript, Fastify, React): streaming, platforms, chat, the hub CTD OBS and the phone connect to. Its history comes with it. |
| `overlay/` | CTD Overlay (plain JavaScript, no npm packages): overlays, templates, shows, the Live console. Its history comes with it. |
| `docs/` | Relay Pro's own documents: this plan, then the guide. |
| `.github/workflows/ci.yml` | Both halves' tests on every push and pull request. |

Each half keeps its own tests, conventions and AGENTS.md. Work in one half follows that half's
rules; the joints between them (section 1) are Relay Pro's.

## Sections

Each section is a module: built, micro-reviewed and tested when it is done; the whole is audited
at the end (section 8).

### 0. Foundation (done first, by the senior)
Both trees on one branch with their history; root README, this plan, CI for both halves.

### 1. One server: Relay supervises Overlay (`relay/server/src/studio/`)
**Status: merged (#41).** The supervisor, the proxy (`/studio/`,
`/o/`, `/sdk/`, `/media/`), Overlay's `SKP_BASE_PATH`, the root `Dockerfile`. How it runs, its
settings and ports: [relay-pro/STUDIO.md](relay-pro/STUDIO.md).
- Relay Pro starts Overlay as a child process (`node overlay/src/main.js`) on loopback, with its
  data under `DATA_DIR/overlay` and its key under `DATA_DIR/overlay-config`; restarts it with
  backoff; its health on Relay's status. A crash in Overlay never stops a stream.
- Overlay's admin pages and API are reached through Relay's port under `/studio/` (proxied over
  loopback, WebSockets and SSE included). Overlay learns a base path (`SKP_BASE_PATH=/studio`).
- Overlay pages (`/o/…`) keep working at the addresses OBS already has (hard rule: overlay URLs
  are permanent): Overlay's own port (4848) stays published, and `/o/` is also served through
  Relay's port.
- One image: Relay's Dockerfile, with Overlay copied in and the supervisor as part of Relay.

### 2. One sign-in (Overlay's managed mode)
- People sign in to Relay Pro once. Relay passes who they are to Overlay with a signed header,
  over loopback only, with a secret it writes to a file only the two processes read. The header
  is stripped from every request before Relay adds its own; Overlay refuses it from anywhere else.
- Roles: Relay admin → Overlay admin (the one who set Relay Pro up is the owner), operator →
  operator. Overlay's own sign-in is off in managed mode, except a break-glass owner sign-in
  from the LAN. API tokens of each half keep working
  (and since API 1.24 a Relay token opens the Studio's API too: one token, one address, §22).
- **Status: merged (#43).** Relay: `relay/server/src/studio/identity.ts`
  (the `x-relaypro-identity` header, HMAC-SHA256 over user id, name, role, owner, a session hash,
  issue/expiry 30 s apart, a one-time id, the method and path; its secret in
  `$DATA_DIR/overlay-config/relay-identity.key`, 0600, named to Overlay in `SKP_RELAY_IDENTITY_FILE`),
  `/studio/` behind Relay's sign-in (`routes.ts`, back to the Studio after `/login`). Overlay:
  managed mode (`overlay/src/auth/relay-identity.js`, `auth/index.js`): users by Relay user id,
  no setup code, break-glass owner sign-in from the LAN, the LAN-only rule lifted for signed
  requests only, `X-SKP-CSRF` kept (derived from the Relay session). Guide:
  [relay-pro/SIGN-IN.md](relay-pro/SIGN-IN.md).

### 3. One connection for CTD OBS and the phone
- Overlay links to Relay over loopback with a token Relay issues at startup: no pairing. Relay's
  hub then has the overlays, scenes, addresses and summary at once, as CTD OBS reads them today
  (docs/API.md §9): the plugin needs no change to work.
- OBS recording and streaming: Relay already takes them from the plugin (§10). Add a plain
  webhook for anything else (an OBS script, Advanced Scene Switcher, a Stream Deck):
  `POST /api/v1/hooks/obs/<secret>` with `{ "recording": true }` or `{ "streaming": false }`,
  a secret per profile, made and revoked in Settings.
- The Relay app list and the Live page show one product, not two apps.
- OBS never has a port opened: the CTD OBS plugin dials out (OBS uplink, API §12.3).
  - **Relay side merged (#45)**: `GET /api/v1/apps/{appId}/obs/uplink`
    (`obs:write`, `relay/server/src/api/obs-uplink.ts`), preferred over dialling OBS for the phone's
    OBS socket relay and Test connection; dialling stays as the fallback. API 1.21. Limits from the
    audit (#49): one uplink per token, four in all.
  - **The plugin side lives in the CTD OBS repo and is pending its owner.**
- **Status: merged (#39).** Built and tested; the app list / Live page wording ("one product, not
  two apps") is not done.
  - Relay: `relay/server/src/studio/internal-link.ts`. At startup (main.ts, after listen) Relay
    issues or reuses the token "Relay Pro Studio (built in)" (every profile; `status:read`,
    `chat:read`, `apps:read`, `apps:write`), writes it to `$DATA_DIR/overlay-config/relay-internal.token`
    (0600), and serves `/api/v1` only on `127.0.0.1:$RELAY_INTERNAL_PORT` (default a free port),
    plain HTTP whatever `TLS_MODE`/`LAN_HTTP`. Chosen over the LAN plain-HTTP port because the operator
    can turn that one off or narrow it (`HTTP_PORT=0`, `LAN_HTTP=off`, `LAN_HTTP_CIDRS`), and over
    the HTTPS port because Overlay would have to pin a certificate. The supervisor (section 1) calls
    `internalLinkEnv()` → `{ SKP_RELAY_INTERNAL_URL, SKP_RELAY_INTERNAL_TOKEN_FILE }`.
  - The token can't be revoked in Settings → API (shown as *built in*, `409 builtin_token`), is
    never superseded by the hub, and is recreated at the next start when its file or row is gone
    (rotate: delete the file, restart). What the Studio registers with it is not listed among
    Settings → API's connected apps and can't be removed there (`409 builtin_app`): decided by
    the token, never by the app's name or id.
  - Overlay: `overlay/src/connectors/builtin-relay.js`. With both variables set it makes (or brings
    up to date) one "Relay Pro (built in)" connection following every profile; it can't be deleted
    or paired, its address/token/pin/profile are Relay Pro's, the rest is the operator's. The token
    file is re-read when Relay answers 401 and every 30 s. A non-loopback URL is a startup error.
  - OBS webhook: `POST /api/v1/hooks/obs/<secret>` (relay `server/src/api/obs-webhook.ts`, admin
    routes `server/src/http/routes/obs-webhooks.ts`, card in Settings → OBS), docs/API.md §20.
  - Tests: Relay `studio/internal-link.test.ts`, `api/obs-webhook.test.ts`, and
    `studio/one-connection.e2e.test.ts` (real Relay API + real Overlay: no pairing, overlays in the
    hub, webhook → Overlay's `obs.recording`); Overlay `test/builtin-relay.test.js`.

### 4. Shows that find their stream (Overlay)
- **Acts on the overlay's own page** (issue #34): a TAKEOVER overlay takes "these acts at these
  times"; a show is made for it behind the scenes when it has none.
- **The nearest show**: when a Relay profile goes live, the show it belongs to is found by
  itself: one fed by that profile, else the one whose go-live is nearest (within 90 minutes, not
  already live, tonight's). Its go-live moves to the real one (9:30 instead of 9:35), REC starts
  from 0:00 (as #32 does), the countdown ends, and the timeline's times stay as typed. Said on
  Live, undone in one tap. A setting per show, on by default for new shows; off keeps today's
  behaviour.
- **Status: merged (#38).** Acts tonight on a TAKEOVER overlay's page
  (`overlay/src/ui/acts-tonight.js`); the nearest show (`overlay/src/shows/find-stream.js`, the
  rule in `overlay/docs/standard/09-timeline.md` §9.1), `findsStream` on POST/PATCH /shows and
  `--finds-stream`; Live's line with Undo and "Use this show" for two shows as near
  (`overlay/src/ui/found-stream.js`). Guide: `overlay/docs/GUIDE.md` §4 and §6,
  `overlay/docs/RUNNING.md`.

### 5. Remote access (branch name: `rp/s5-no-port-forwarding`)
- **Web traffic (web UI, API, the phone, the OBS socket relay and uplink, overlays): the router
  forwards TCP 443 and 80 to Relay's own HTTPS**, with its Let's Encrypt certificate for the public
  IP (no domain needed). This is regular Relay's way and stays the main one.
- **Optional alternative: a Cloudflare tunnel** the server opens itself (`cloudflared` in the
  image; paste the tunnel token in Settings → Remote access, or set `TUNNEL_TOKEN`), e.g. behind
  CGNAT. Off unless a token is set. Relay Pro then uses the tunnel's address for the phone's QR
  code and remote overlays. With a token set, `TLS_MODE=auto` skips Let's Encrypt
  (`relay/server/src/tls/tls-manager.ts`, `tunnelSkipsAcme`), so a 443 forward kept beside the
  tunnel serves the self-signed certificate: one or the other.
- The OBS computer never has a port opened: the CTD OBS plugin dials out (section 3, OBS uplink).
  **Remote OBS video goes over a forwarded SRT port** (8890/udp, and 5000/udp only for SRTLA),
  encrypted with Relay's SRT passphrase (on by default; Settings → OBS setup → SRT encryption,
  relay/docs/SRT.md → Encryption). **RTMP 1935 is never forwarded.**
- On the local network everything works with nothing forwarded.
- **Status: merged (#40); SRT encryption merged (#46).** Tunnel: `cloudflared` 2026.11.2 pinned
  and checksum-verified (image + `setup-tools`); `relay/server/src/tunnel/` supervises it (token in
  its environment, redacted logs, restart with backoff, status from its JSON log including the
  dashboard's public hostnames); a dedicated loopback listener (`TUNNEL_PORT`, 8090) whose requests
  are internet traffic for every trust decision; Settings → Remote access (token write-only,
  encrypted; `TUNNEL_TOKEN` wins; public address; status; checklist); `services.publicBaseUrl()`
  falls back to the tunnel's hostname; `TLS_MODE=auto` skips Let's Encrypt while a token is set.
  Guide: [relay-pro/REMOTE-ACCESS.md](relay-pro/REMOTE-ACCESS.md). SRT encryption (#46, API
  1.22): one SRT passphrase per install, MediaMTX `srtPublishPassphrase` / `srtReadPassphrase`, in
  every SRT address Relay shows.

### 6. Moving over from Relay and Overlay
- `relay-pro import --relay <Relay's /data> --overlay <Overlay's /data> --overlay-config
  <Overlay's /config>`: Relay's database and master key become Relay Pro's (users, profiles,
  destinations, platform accounts and their API keys, API tokens); Overlay's data and key move
  under Relay Pro's data directory as they are, so overlays, templates, shows and their URLs and
  keys carry over. Nothing is changed in the old directories. A dry run says what it will do.
- The TrueNAS move: a new app with the imported datasets; the old apps stopped, not deleted.
- **Status: merged (#44); the audit's import fixes in #48.** `relay/server/src/import.ts` (the command:
  `relay-pro import` in the image, `npm run import` from `relay/`) and `relay/server/src/moveover/`.
  Databases copied with `VACUUM INTO` (opened immutable when closed cleanly: nothing is written
  beside them; one in use is refused unless `--live`); everything else copied with its mode; both
  master keys carried and checked to decrypt before anything is written; a newer schema of either
  half refused; `--dry-run` (sizes, counts), `--force` (a `pre-import-<time>/` backup), a staging
  directory moved into place only when complete. The two links become one: Overlay's old paired
  CTD Relay connection becomes the built-in one (its id and bindings kept), others turned off; in
  Relay its pairing token is revoked and its `ctd-overlay` app removed. Guide, TrueNAS steps and
  rollback: [relay-pro/MOVING-OVER.md](relay-pro/MOVING-OVER.md).

### 7. CTD's own platform keys (later; design only now)
- Release builds carry CTD's OAuth client IDs (Twitch, YouTube, Kick…) so people sign in with
  the platform instead of making developer apps. Secrets that can't ship in a build go through
  a small CTD sign-in service. Design first; no code until Juan has the keys. **Design:
  [relay-pro/PLATFORM-KEYS.md](relay-pro/PLATFORM-KEYS.md).**

### 8. Audit
Once sections 1–6 are in: a full review of the joints (proxy, identity header, tunnel, webhook,
import), the hard rules of both halves, a real show on a copy of the data, and the deploy and
rollback steps.
- **Status: reviewed; the findings are fixed** in #48 (operations: `app.db` closed on shutdown,
  a stopped app's `-wal` imported, private data directory, the Studio's `SKP_HOSTS` default,
  `deploy/truenas/relay-pro.yaml`) and #49 (the Studio proxy and tunnel clients, OBS uplink limits
  and profile routing, Overlay's admin headers on `/o/%2e%2e/`, API §12). Then this documentation
  pass (`rp/s8-docs`): remote-access wording, changelogs, OpenAPI, settings, the root
  `docker-compose.yml`.
- **Still needs the owner or other repositories:**
  - the CTD OBS plugin's uplink side (CTD OBS repo; API §12.3);
  - the hub's AGENT-REQUESTS.md entries for API 1.20, 1.21 and 1.22, and for the §12 changes in
    #49 (one uplink per token, four in all, profile routing);
  - the first published image: `ghcr.io/itslimitlezz/relay-pro` (`.github/workflows/docker.yml`:
    a vX.Y.Z tag → :X.Y.Z, :X.Y, :latest; a run by hand → :sha-<commit>), and making the package
    public once it exists;
  - a real TrueNAS move on a copy of the data, with a real show
    ([relay-pro/MOVING-OVER.md](relay-pro/MOVING-OVER.md)).

### 9. One interface
The owner, 2026-12-16: it felt like two apps installed side by side. Relay's web UI and the Studio
had different headers, menus, product names and looks, and no link from one to the other. It is
one app, so it looks and behaves like one.
- **One name: Relay Pro**, wherever a person sees a product name in either half (the top bar, the
  tab title, the sign-in and setup pages, the footer). API names, token names ("Relay Pro Studio
  (built in)"), app ids, log lines, environment variables and file names keep theirs.
- **One menu**, the same items in the same order in the same header on every page of both halves:
  Dashboard, Live, Chat, Shows, Overlays, Templates, Media, Destinations, Accounts, Reports,
  Settings, and My account (the signed-in person's own page; it was called Profile until
  2026-12-22, which read as a streaming profile beside the profile switcher; its id `profile` and
  its address `/profile` stay) last, as Relay always had it. The order is what a person does (the stream, the picture, where it goes),
  not which half a page comes from (2026-12-22: the owner found it still read as two apps).

  | Item | Page | Who |
  | --- | --- | --- |
  | Dashboard, Chat, Reports, Settings | Relay: `/`, `/chat`, `/reports`, `/settings` | everyone signed in |
  | Live, Shows | the Studio: `/studio/#/live`, `/studio/#/shows` | everyone signed in, while the Studio is on (Overlay enforces its own permissions) |
  | Library | Relay: `/library`, which opens its first tab | everyone signed in, while the Studio is on |
  | Assets | Relay: `/assets` | everyone signed in, only while the Studio is off: with it on, the page is a tab of the Library |

  **One Settings and one Library** (since 23 December 2026, after Relay Max's:
  [relay-pro/ONE-SCREEN.md](relay-pro/ONE-SCREEN.md)). The Library has Overlays, Templates, Media
  and Assets as tabs above the page. Settings has its sections in a list beside the page, in groups:
  Destinations, Accounts, Streaming profiles and My account are sections of it, each at the address
  it always had, and so are the Studio's own Settings and Connections pages (**Overlays**,
  **Connections**). The menu marks Library or Settings on all of them. Most sections are for
  admins; someone who is not an admin has the overlays' two and their own account. With the Studio
  off there is no Library and Assets is an item of its own.
- **One profile on screen.** The profile switcher is for the whole product: Live, Shows and Overlays
  show what the profile in the header feeds, say which one it is, and have what other profiles feed
  one click away. A show or an overlay that no profile is known to feed is never hidden. The
  Dashboard lists the profile's shows.
- **The header is two rows.** Twelve items (thirteen in Relay Max) take over 1000 px (measured in Chrome with Relay's
  fonts), which does not fit beside the brand, the profile switcher, the live indicators and the
  user menu in a 1280 px window. So the top bar holds those, and the menu has its own full-width
  row under it, identically in both halves. Below 1100 px (the breakpoint Relay already had) the
  menu is a drop-down behind the menu button. (Relay Max has five items since December 2026, and one
  row: `docs/relay-pro/STUDIO.md` → One interface.)
- **One source of truth.** The menu is defined once, in `relay/shared/shell.ts` (items, order,
  addresses, which are for admins, which are Studio pages). Relay's web UI renders it from there;
  Relay's server serves it to signed-in sessions:

  `GET /api/pro/shell` (session cookie; `401 { "code": "unauthenticated" }` when not signed in;
  `cache-control: no-store`; read-only; nothing secret in it)

  ```json
  {
    "brand": "Relay Pro",
    "user": { "username": "alex", "role": "admin" },
    "nav": [
      { "id": "dashboard", "label": "Dashboard", "href": "/" },
      { "id": "live", "label": "Live", "href": "/studio/#/live" },
      { "id": "chat", "label": "Chat", "href": "/chat" },
      { "id": "shows", "label": "Shows", "href": "/studio/#/shows" },
      { "id": "library", "label": "Library", "href": "/library", "covers": ["/studio/#/overlays", "/studio/#/templates", "/studio/#/media", "/assets"] },
      { "id": "reports", "label": "Reports", "href": "/reports" },
      { "id": "settings", "label": "Settings", "href": "/settings", "covers": ["/studio/#/settings", "/studio/#/connections", "/destinations", "/accounts", "/profiles", "/profile"] }
    ],
    "logout": {
      "method": "POST",
      "path": "/api/auth/logout",
      "csrf": { "header": "x-csrf-token", "from": "/api/auth/me", "field": "csrfToken" },
      "next": "/login"
    },
    "studio": { "enabled": true },
    "account": [{ "id": "profile", "label": "Account & security", "href": "/profile" }],
    "settings": [
      { "id": "destinations", "label": "Destinations", "href": "/destinations", "group": "Streaming" },
      { "id": "studio-settings", "label": "Overlays", "href": "/studio/#/settings", "group": "Overlays" },
      { "id": "studio-connections", "label": "Connections", "href": "/studio/#/connections", "group": "Overlays" },
      { "id": "general", "label": "General", "href": "/settings?tab=general", "group": "Server" },
      { "id": "profile", "label": "My account", "href": "/profile", "group": "You" }
    ],
    "files": [
      { "id": "overlays", "label": "Overlays", "href": "/studio/#/overlays" },
      { "id": "templates", "label": "Templates", "href": "/studio/#/templates" },
      { "id": "media", "label": "Media", "href": "/studio/#/media" },
      { "id": "assets", "label": "Assets", "href": "/assets" }
    ],
    "live": {
      "path": "/api/pro/status", "everyMs": 5000, "profileKey": "ctd.profile",
      "home": "/", "profiles": "/profiles", "pairings": "/settings?tab=api"
    },
    "version": { "version": "0.2.120", "commit": "d6b0c9e", "buildDate": "2026-12-10T21:00:00.000Z", "apiRevision": "1.22" }
  }
  ```

  `account`, `live` and `version` were added after the review (2026-12-16), so the whole page
  frame is the same in both halves, not only the brand and the menu. `account`: more links of the
  account menu (for someone who is not an admin, while the Studio is on: Settings).
  `settings` and `files` (2026-12-22; `settings` is shortened above): the tabs of the one Settings
  page and of the one Media page, for this person; each half draws its own pages under the same
  row. `version`: the build, for the footer. `live`: where the live side of the header
  comes from, for a page that has no live socket of Relay's:

  `GET /api/pro/status` (the same session; `401` signed out; `no-store`; read-only) →
  `{ "profiles": [{ "id", "name", "color", "status", "startedAt", "testMode" }], "pairings":
  [{ "id", "appName", "code", "expiresAt" }] }`: every profile with its live situation, the
  default one first; pairing requests still waiting, for admins only. For others `live.profiles`
  and `live.pairings` are null and `pairings` is empty.

  `nav` is already filtered for this person's role and the Studio's state (`STUDIO=off`, or
  Overlay not found: no Studio items, `studio.enabled` false). Every `href` is an absolute path on
  the same origin. The ids are stable: the Studio marks the current item by them. `logout` is how
  Relay's own web UI signs out: read the session's CSRF token (`GET <csrf.from>` → `<csrf.field>`),
  send `<method> <path>` with it in the `<csrf.header>` header and the session cookie (no body),
  then go to `next`, Relay's sign-in page.
- **The Studio in managed mode** (its `GET auth/session` says `managed: true`) fetches
  `/api/pro/shell` from the origin's root and draws Relay's header: the same structure and look,
  the brand, the items, their order, the current item, the user menu with a Log out that signs out
  of Relay. Its own brand and menu are not shown then. It treats the answer as untrusted input
  (only paths that start with one `/`, no backslash or control characters; labels set as text).
  When the fetch fails (Overlay opened on its own port, the owner's break-glass sign-in) it keeps
  its own header; outside managed mode nothing changes.
  With the header it draws the rest of Relay's page frame: the profile switcher, the live
  indicators and the pairing banner from `GET /api/pro/status` (asked every 5 s while the tab
  shows; the profile on screen is the one Relay's web UI remembers in the browser), and Relay's
  footer from the shell's `version`. The tab's icon is Relay's, the pages' own words say Relay
  Pro, and a theme or an accent chosen in the Studio is not applied under this header.
- **The frame from the first paint.** Going between the two halves stays a full page load, and the
  frame is there through it: each half draws it before anything is asked, from what this browser
  remembers (Relay: who it was last drawn for and the build; the Studio: Relay's last shell answer,
  checked again as untrusted input), and the live answers take their place. A remembered menu is
  on screen for someone else no longer than the session's answer takes; a sign-out forgets it. The
  page that is loading shows the same spinner in the same place in both halves. Details:
  `docs/relay-pro/STUDIO.md` → The frame from the first paint.
- **One look.** Overlay's admin stylesheet takes Relay's design tokens from
  `relay/web/src/styles.css` (colours, fonts, radii, spacing, buttons, inputs, cards, tables, focus
  rings; Night by default, Paper with `prefers-color-scheme: light`). Relay's fonts are at
  `/fonts/*.woff2` on the same origin when the Studio is opened through Relay. Overlay pages shown
  in OBS (`/o/`, `/sdk/`, templates) are not touched.
- **Security is as it was.** The identity header and Overlay's sign-in are unchanged, and so are
  overlay URLs. `/api/pro/shell` and `/api/pro/status` are two more read-only session routes. One
  change to the Studio proxy (`studio/proxy.ts`, needed for it: the answer is made there): when
  Overlay can't be reached or the Studio is off, a browser loading a page under `/studio/` gets
  the same 502 or 503 as a small static page in Relay Pro's name with a link back, instead of
  JSON with no way back. What is forwarded, to whom, and every other answer are as they were.
- **Status: done, merged (pull request #13).**
  - Relay: `relay/shared/shell.ts` (the menu, the name, the sign-out description),
    `relay/server/src/http/routes/shell.ts` (`GET /api/pro/shell`), the header in
    `relay/web/src/components/AppShell.tsx` with its rules in `relay/web/src/styles.css` (the
    block "The header, the same in both halves"), `relay/web/src/state/shell.ts` (whether the
    Studio is on, remembered per browser so the menu doesn't change shape while a page loads; on
    a first visit the menu waits for the answer and is drawn once),
    the tabs of Settings (`relay/web/src/pages/SettingsPage.tsx`) and of Media
    (`relay/web/src/components/FileTabs.tsx`),
    `relay/server/src/studio/unavailable-page.ts`.
  - Overlay: `overlay/src/ui/pro-shell.js`, `overlay/src/ui/names.js` and the admin stylesheet.
  - Tests: Relay `server/src/http/routes/shell.test.ts` (401 signed out, an admin's and an
    operator's menu, the Studio off, no-store, the sign-out done as described),
    `web/src/components/app-shell.test.tsx`, `web/src/state/shell.test.ts`, `web/src/router.test.ts`.
  - How the header is built, for whoever changes one half: [relay-pro/STUDIO.md](relay-pro/STUDIO.md)
    → One interface.

## Pull requests

#37–#50 are ItsLimitlezz/ctd-overlay pull requests (into its `relay-pro` branch), from before
Relay Pro had this repository; their history came along.

| PR | What |
| --- | --- |
| #37 | Section 7: design for CTD's own platform keys |
| #38 | Section 4: shows that find their stream |
| #39 | Section 3: one connection for CTD OBS and the phone (API 1.20: OBS webhook, internal link) |
| #40 | Section 5: remote access (the optional Cloudflare tunnel) |
| #41 | Section 1: one server, the Studio |
| #42 | Sections 1, 3 and 5 wired together |
| #43 | Section 2: one sign-in |
| #44 | Section 6: `relay-pro import` |
| #45 | OBS uplink, Relay side (API 1.21) |
| #46 | SRT encryption (API 1.22) |
| #48 | Audit fixes: operations |
| #49 | Audit fixes: Studio proxy, tunnel clients, OBS uplink, Overlay headers |
| #50 | Docs pass after the audit |

## How the work runs
- One branch per change off `main`, one pull request each, into `main`. (Until 2026-12-11 the work
  lived on ctd-overlay's `relay-pro` branch, with `rp/s<n>-<what>` branches.)
- Micro-review on each pull request (the diff and its tests); the section's tests and a short
  check when its module is done; the full audit (section 8) at the end.
- Relay Pro has its own repository, ItsLimitlezz/Relay-Pro, since 2026-12-11.
