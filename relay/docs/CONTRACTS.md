# Module contracts and build conventions

This is the implementation guide for contributors. The design lives in [ARCHITECTURE.md](ARCHITECTURE.md).

## Stack and layout

- Node **24.7+** (uses built-in `node:sqlite` and `crypto.argon2`), TypeScript **7** (`tsc`), ESM (`"type": "module"`).
- Server imports use **`.js` extensions** (NodeNext resolution), e.g. `import { x } from './foo.js'`.
- `shared/` — types + API contract used by both server and web (no runtime deps).
- `server/src/` — Fastify backend. Entry: `index.ts` → `main.ts` (composition root).
- `web/` — React 19 + Vite 8 SPA. Imports shared code as `@shared/types`, `@shared/api`.
- Tests: Vitest, colocated as `*.test.ts` next to the code (`server/src/**`).

```
shared/types.ts            domain types (Feed, PlatformId, Destination, SessionState, ...)
shared/api.ts              REST + WebSocket contract (request/response types, routes in comments)
shared/shell.ts            Relay Pro's product name and the one menu of both halves (GET /api/pro/shell)
server/src/config.ts       env config (AppConfig)
server/src/events.ts       EventBus (typed events: feed, push, session, destination, chat, account, ...)
server/src/services.ts     service interfaces + AppServices
server/src/platforms/types.ts  PlatformDriver, DriverContext, PushPlan, PreparedLive, DriverError
server/src/http/guards.ts  RouteOptions, requireUser/requireAdmin, sendError, audit()
server/src/http/app.ts     Fastify app: plugins + route registration + static web
server/src/main.ts         builds AppServices, starts everything
```

**Contract files** (above list + `web/src/api.ts`) are owned by the maintainer. Do not edit them in a feature change; propose changes instead.

## Module ownership and exports

| Module | Files | Must export |
|---|---|---|
| DB + security | `server/src/db/database.ts`, `server/src/db/repos.ts` (+ `db/*`), `server/src/security/*`, `server/src/http/auth-plugin.ts`, routes `setup.ts`, `auth.ts`, `users.ts`, `audit.ts` | `openDatabase(file): Db`; `createRepos(db, box): Repos`; `loadMasterKey(config): Buffer`; `createSecretBox(key): SecretBox`; `announceSetupCodeIfNeeded(repos, log)`; auth plugin = default export `FastifyPluginAsync<RouteOptions>` wrapped with `fastify-plugin` |
| TLS | `server/src/tls/*` | `createTlsManager({ config, log, settings }): TlsManager` |
| Media | `server/src/media/*`, routes `ingest.ts`, `scripts/setup-tools.mjs`, `scripts/smoke-test.ts` | `createMediaServer({ config, bus, log, secrets }): MediaServer`; `createPushSupervisor({ config, bus, log, media }): PushSupervisor` |
| Orchestrator | `server/src/orchestrator/*`, routes `session.ts`, `ws.ts` | `createOrchestrator(services: AppServices): Orchestrator` |
| Config API | routes `platforms.ts` (platforms + platform-apps), `accounts.ts`, `destinations.ts`, `settings.ts` | default-export route plugins |
| Browser | `server/src/browser/*`, route `browser.ts` | `createBrowserManager({ config, log, secrets }): BrowserManager`; helpers for drivers in `browser/helpers.ts` |
| Chat | `server/src/chat/*`, route `chat.ts` (also serves `/overlay/*`) | `createChatHub({ bus, log, secrets }): ChatHub` |
| Platform drivers | `server/src/platforms/<id>/*` | `export const <id>Driver: PlatformDriver` from `<id>/index.ts` (`twitchDriver`, `youtubeDriver`, `kickDriver`, `facebookDriver`, `xDriver`, `instagramDriver`, `tiktokDriver`, `customDriver`) |
| Web UI | `web/**` except `web/src/api.ts` | — |
| Packaging | `Dockerfile`, `.dockerignore`, `docker-compose.yml`, `deploy/**`, `.github/**`, docs | — |

Every route file default-exports `FastifyPluginAsync<RouteOptions>` and receives `{ services }`.

## Alert contract (`issue.*`, v1.16)

One event pair carries every alert in the CTD suite: **`issue.raised`** / **`issue.cleared`** on
`/api/v1/events` (`status:read`). The wire format, kinds, hold times and client rules are in
[API.md §17](API.md#17-issues-alerts-when-a-feed-a-stream-or-a-scene-has-a-problem-v116); this is
who does what.

| Link | Role | Does |
|---|---|---|
| **Relay F2** (`server/src/api/issues.ts`, fed by `event-hub.ts`) | Detector + router | Raises `feed.offline`, `destination.down`, `stream.down`, `obs.output.down` from its own state, and `studio.down` (server-wide, open in every profile) from the Studio's health (`server/src/studio/health.ts`), and in Relay Max `record.stuck` (server-wide too) from the recording watch (`server/src/studio/obs-record-watch.ts`); turns the plugin's `obs.issue.*` into `obs.issue` issues; applies hold times; keeps the open set (`GET /status` → `issues`); clears with a `resolution`; forgets what an OBS app reported when it goes offline or unregisters (its next report starts fresh) |
| **CTD OBS F2** (`ctd-obs-plugin`) | Producer | Sends `obs.issue.raised` / `obs.issue.cleared` with `onProgram` / `scene`; makes failovers locally (never waits on Relay) and reports them as `obs.failover` |
| **Live F2** (`CTDRemoteLive`: `CTDLiveCore`, Live Mobile, Live Studio) | Consumer | Reads `/status` → `issues` on connect, follows `issue.*`, keys by `id`, notifies on `update: false` (and a severity raise), at most once a minute per `id` |

Rules that keep the three in step:

- **Identity:** an issue's `id` is `<kind>|<subject key>` and is the only key for raise, update,
  clear and dedupe. Clients never parse it. The plugin's own issue id (`<rule>|<subject>`) appears
  inside Relay's as `obs.issue|<appId>|<plugin id>`.
- **Severity** is `info` / `warning` / `critical` everywhere (the plugin's `ISSUE_INFO/WARNING/CRITICAL`).
- **New detectors add a `kind`** (and, for the plugin, a `rule`); they don't add event types. Clients
  treat unknown kinds by `severity` and `title`.
- **Relay doesn't switch scenes** and the plugin doesn't wait for Relay: failover is local to OBS,
  alerts are for people.
- Additive only within `apiVersion` 1: new fields and kinds are fine, renaming or removing one is a
  v2 change.

## OBS uplink contract (v1.21, Relay Pro)

The CTD OBS plugin connects out to Relay and Relay reaches OBS through that connection, so OBS never
has a port opened. Wire format, auth, reconnect rules and tests: [API.md §12.3](API.md). Who does what:

| Link | Role | Does |
|---|---|---|
| **Relay** (`server/src/api/obs-uplink.ts`, route in `v1-obs-socket.ts`, used by `obs-relay.ts`) | Server | Accepts `GET /api/v1/apps/{appId}/obs/uplink` (`obs:write`, the app's own token, subprotocol `ctd-obs-uplink.1`); one uplink per app id and one per token (a new one replaces the old: 4300), at most `UPLINK_MAX_UPLINKS` (4) in all (`429` before the upgrade, 4304 after); frames from the plugin up to 64 MB only while a session is open on it (and 5 s after), else 1 MB; a frame for a channel never opened or a control message over 64 KB closes it (4302); opens a channel per obs-websocket session (`open`/`close` on channel 0); prefers a connected uplink over dialling OBS for phones and Test connection (a profile's phone: that profile's plugin or an every-profile one; an every-profile phone and Test connection: an every-profile or the default profile's plugin only); strips `authentication` from OBS's Hello; pings every 10 s, drops after 30 s silent; never stores anything for it (in memory only) |
| **CTD OBS plugin** (CTD OBS repo, its owner) | Client | Dials out and keeps the uplink open with backoff; per channel connects to OBS on 127.0.0.1, answers OBS's challenge with the password from OBS's own config, passes every other message unchanged; stops sending its password in `PUT …/obs-websocket` |
| **CTD Live mobile** | Unchanged | `/api/v1/obs/socket` as before; can't tell uplink from dial-in |

## Local CTD OBS contract (v1.23, RELAY MAX server mode)

In server mode CTD OBS runs headless inside the Relay Pro image and phones control it through the
OBS socket relay as if it were any other OBS. Wire format and rules: [API.md §12.4](API.md). Who does
what:

| Link | Role | Does |
|---|---|---|
| **Relay Pro supervisor** (`server/src/studio/obs.ts`, R1) | Starts CTD OBS, and is the only source of what Relay knows of it | Runs CTD OBS as a child when `RELAY_PRO_OBS=1` or the Settings toggle is on; writes its obs-websocket password to `CTD_OBS_WS_PASSWORD_FILE` (`$DATA_DIR/obs-config/ws-password`, 0600); gives the child `CTD_OBS_WS_PORT` (default 4455). Relay's router reads it through `obsOf(services)` and keeps no copy: `status().enabled` (server mode), `status().state === 'running'` (the only time the child is connected to), `config.wsPort`, `wsPassword()` (read from the file at each call) |
| **CTD OBS** (Lucia's team) | obs-websocket 5 server | Listens on **127.0.0.1 only**, `CTD_OBS_WS_PORT`, with authentication on and the password from the file; never published from the container |
| **Relay** (`server/src/api/obs-local.ts`, used by `obs-relay.ts`, routes in `v1-obs-socket.ts`) | Router | Treats it as the built-in target `ctd-obs-server` (reserved: `PUT /apps/ctd-obs-server` and an uplink under that id are `409 app_owned`; `mayRegisterLocalObs` lets in the built-in token `studio/obs-link.ts` issues for the child, by its id, and nobody else; an uplink under the id is refused for that token too). Connects to it **only while its state is `running`**, **only on loopback** (`assertLoopback`, checked where the socket is made) and **only with a password** from `wsPassword()`, read for each connection (none usable: 4102, nothing connected); answers CTD OBS's challenge; strips `authentication` from the Hello as for every OBS. **Which OBS** is decided by one function, `chooseObs`: a phone's pick (`GET /apps/{appId}/obs/socket`) and only that one (4100 when a desktop's isn't connected, 4101 when the server's isn't running, never a stand-in); else, with server mode on and CTD OBS running, the server's CTD OBS; else the uplink; else dialling, but never dialling the child's own port on loopback; with server mode on and nothing to reach, 4101 (v1.21 rules otherwise; docs/relay-pro/MAX-INTEGRATION.md → OBS control). Sessions through the child end with 4103 when it restarts. Desktop OBSes keep the OBS uplink contract's profile rules (#49) for picks too (`uplinkServes` in `obs-uplink.ts`); the server's CTD OBS serves every profile. `GET /obs/targets` lists what a phone may pick and the default |
| **Desktop CTD OBS plugin** (hybrid) | Unchanged | Keeps its uplink (§12.3); phones reach it by picking its app id |
| **CTD Live apps** | Unchanged, optionally pick | `/api/v1/obs/socket` as before (now the server's CTD OBS in server mode); a picker may read `GET /obs/targets` and open `GET /apps/{appId}/obs/socket` |


Rules: obs-websocket messages are never rewritten inside a channel except the plugin's
`authentication` on the first Identify and the removal of the Hello's challenge; new control `op`s
are additive (unknown ones are ignored on both sides); a new framing gets a new subprotocol name.
`ObsRelayStatus.via` / `.uplinks` and `ObsRelayTestResult.via` / `.uplink` in `shared/api.ts` are
the admin UI's view of it (additive). Since v1.23 `via` may be `'local'`, and `ObsRelayStatus.local`
(optional `ObsLocalInfo`) is there only while server mode is on.

## Shell contract (Relay Pro §9, one interface)

Both halves of Relay Pro show one header and one menu. Design and the full answer: the repository's
`docs/PLAN.md` section 9; the header's structure: `docs/relay-pro/STUDIO.md` → One interface.

| Link | Role | Does |
|---|---|---|
| **`shared/shell.ts`** | The definition | `PRODUCT_NAME`, `REPO_URL`, `SHELL_NAV` (items, order, addresses, admin-only, Studio pages), `shellNav(role, studioEnabled)`, `shellAccountLinks(role, studioEnabled)`, `SETTINGS_TABS`, `STUDIO_SETTINGS_LINKS`, `shellSettings(role, studioEnabled, edition)` (the tabs of the one Settings page), `shellFiles(studioEnabled, edition)` (the tabs of the one Media page), `SHELL_LOGOUT`, `PROFILE_STORAGE_KEY`, `shellResponse()`, `shellStatus()` |
| **Relay web** (`web/src/components/AppShell.tsx`, `web/src/state/shell.ts`) | Renders it | The header and menu from `shellNav`; Studio items are full page loads; whether the Studio is on comes from the route below |
| **Relay server** (`server/src/http/routes/shell.ts`) | Serves it | `GET /api/pro/shell` (`requireUser`, `no-store`, read-only): `{ brand, user, nav, account, settings, files, logout, studio, live, version }` for the session's user; Studio items only while `studioOf(services).config.enabled`. `GET /api/pro/status` (the same): `{ profiles, pairings, video? }`, the live side of the header (pairing requests for admins only; `video`: Relay Max's Video chip while video is on, `{ label, tone, pulse, quiet, href? }`, `href` for admins only) |
| **Overlay's admin UI** (`overlay/src/ui`, managed mode) | Consumer | Fetches both routes, draws the same header, banner and footer, treats the answers as untrusted input |

Rules: a change of the menu, or of the tabs of Settings and Media, is made in `shared/shell.ts` only. Item ids are stable (the Studio marks the
current item by them; `settings` also stands for its own Settings and Connections pages, `media` for Relay's Assets page, `profile`
is the user menu's "Account & security"). New fields in the answer are additive; nothing secret goes
in it (the CSRF token stays on `/api/auth/me`). Relay Max has its own menu (`SHELL_NAV_MAX`, five
items) in the same file; there `shellFiles` gives the tabs of its Library and `shellSettings` the
sections of its Settings, each with a `group`. Its answer adds `video` and an item's `covers`
(STUDIO.md → Relay Max: five items). Its Studio item keeps the id `obs`: the Switcher's own page,
built in another repository, marks that item. The page frame's elements and rules in
`AppShell.tsx` / `styles.css` (the header, the pairing banner, the footer) are mirrored by Overlay:
the same structure, each class with `pro-` before it and each token with `--pro-` before it, in the
block "RELAY PRO HEADER" of `overlay/src/ui/styles.css`, drawn by `overlay/src/ui/pro-shell.js`.
Change both halves together; `overlay/test/ui-pro-shell.test.js` compares them part by part.

## Storage conventions

- **Settings** (`repos.settings`, JSON): `'app'` → `Partial<AppSettings>`; `'session.title'` → string; `'session.autoGoLive'` → boolean (default `true`); `'session.autoGoLiveObs'` → `true` or no row (Relay Max: auto go-live turned on, with its confirmation, for the profile that CTD OBS on this server feeds; it counts instead of `'session.autoGoLive'` while CTD OBS feeds that profile and is deleted when it no longer does; written only by `orchestrator.ts`, docs/relay-pro/OBS.md → Auto go-live in Relay Pro); `'session.testMode'` → boolean (default `false`, changeable only while offline); `'tls.acme'` → `{ identifier, failures, nextAttemptAt, lastError }` (Let's Encrypt backoff, survives restarts); `'assets.limits'` → `Partial<BlobLimits>` (v1.9: overrides the blob size limits, quota and revision count; read on every upload; defaults < `ASSETS_QUOTA_BYTES` < this setting); `'instagram.chatPack'` → `{ override, updatedAt, updatedBy }` (the operator's override of the Instagram chat reader's selector pack, `platforms/instagram/chat-pack.ts`; loaded at start-up and validated again, an invalid one is ignored); `'reports'` → `ReportSettings` (`shared/reports.ts`: `{ recording, audience, retentionDays }`, defaults on / on / 365 days, `retentionDays: 0` = keep all; docs/REPORTS.md). `'transcode'` → `{ enabled: boolean, maxWorkers: number }` (default `{ enabled: false, maxWorkers: 2 }`): the server-wide transcoding switch, read every time a push starts (docs/TRANSCODING.md §0). `'relayPro.obs'` → `{ enabled: boolean }` (Relay Max: the Settings toggle that runs CTD OBS as a child, default off, written only by `PUT /api/system/obs`; `RELAY_PRO_OBS=1` forces it on whatever is saved; `server/src/studio/obs.ts`, docs/relay-pro/OBS.md in Relay Pro). `'studio.internalToken'` → `{ tokenId }` (Relay Pro §3: which API token is the built-in "Relay Pro Studio (built in)" one; written by `server/src/studio/internal-link.ts`, its secret only in `DATA_DIR/overlay-config/relay-internal.token`). `'srt.encryption'` → `{ enabled, upgradeNotice, changedAt }` (API 1.22, docs/SRT.md → Encryption: SRT encryption on/off, default on; `upgradeNotice` is set when it was first turned on for an install that already handed out SRT addresses, until an admin dismisses it; the passphrase itself is in the secrets, scope `srt`). `'obsLocal.inputs'` → `{ [profileId]: Feed[] }` (API 1.23, docs/SRT.md → CTD OBS on the server: the inputs marked as fed by CTD OBS (server); only those take its publish key, and only while CTD OBS is switched on). `'obsLocal.markedFor'` → `{ profileId }` (the profile whose two inputs Relay marked when CTD OBS was switched on; deleted when it is switched off, so the next switch-on marks them again; `server/src/studio/obs-link.ts`). `'obs.internalToken'` → `{ tokenId }` (Relay Max: which API token is the built-in "Relay Max OBS (built in)" one, only while CTD OBS is switched on; written by `server/src/studio/obs-link.ts`, its secret only in `DATA_DIR/obs-config/relay-internal.token`). `'relayPro.obs.profile'` → `{ profileId }` (the profile the CTD OBS on this server runs, set by `PUT /api/system/obs/profile`; no row: `CTD_OBS_RELAY_PROFILE` on the container, else the default profile). `'transcode.profile.<destinationId>'` → `TranscodeProfile` (one row per destination with a transcoding profile, written only by `destinations-repo.ts`; a settings row rather than a column so the schema stays v4 and 0.2.70 still opens the database).
- **Guest feed slots** (`guest_feeds` in app.db, v1.17) have their own migration track in `server/src/db/guest-feeds-repo.ts`, versioned in `guest_feeds_meta`, like the report tables: the main schema stays v4 and 0.2.80 still opens the database. `profile_id` cascades on profile delete.
- **Issue history** (`issue_history` in app.db, v1.18) has its own migration track in `server/src/db/issue-history-repo.ts`, versioned in `issue_history_meta` (h1), like the guest feed and report tables: the main schema stays v4, and 0.2.80 / 0.2.90 still open the database. Rows: one per issue from `issue.raised` to `issue.cleared` (`api/issue-history.ts` records them from the API event hub); kept 7 days after clearing, 5,000 rows at most (pruned at start-up and hourly); open rows left by a restart close as `restarted`. `profile_id` cascades on profile delete.
- **Report tables** (`report_*`, `audience_*` in app.db) have their own migration track in `server/src/reports/schema.ts`, versioned in `reports_meta`, not in `PRAGMA user_version`, so older versions can still open the database. Append-only like the main migrations.
- **Secrets** (`repos.secrets.scoped(scope)`, AES-256-GCM encrypted):

| Scope | Key | Value |
|---|---|---|
| `app:<platform>` | `values` | JSON `Record<string,string>` of developer-app fields (e.g. `{ clientId, clientSecret }`) |
| `account:<id>` | `oauth` | JSON `{ accessToken, refreshToken?, expiresAt?, scope? , ... }` (driver-defined) |
| `account:<id>` | `device` | JSON pending device-code state (driver-defined) |
| `account:<id>` | `pkce` | JSON pending PKCE state (driver-defined) |
| `browser:<accountId>` | `storageState` | Playwright storage state JSON (cookies, localStorage, IndexedDB) |
| `destination:<id>` | `streamKey` | manual stream key |
| `ingest` | `landscape`, `vertical`, `internalReader` | OBS stream keys, internal read password |
| `chat` | `overlayToken` | overlay token |
| `show:<showProfileId>` | `rev:<n>` | JSON `[{source,key,value}]`: the third-party secrets of revision `n` of a show profile (v1.9) |
| `guest:<profileId>` | `<slot id>` | A guest feed slot's ingest key (v1.17, docs/GUEST-FEEDS.md); absent while the key is revoked |
| `guest-route:<routeId>` | `streamKey` | A guest feed route's custom server stream key (v1.17, docs/GUEST-FEEDS.md → Routing); write-only |
| `obs-webhook:<profileId>` | `webhook` | JSON `{ secret, createdAt, createdBy }`: the profile's OBS webhook secret (Relay Pro §3, docs/API.md §20.1); deleted with the profile |
| `tunnel` | `token` | The Cloudflare tunnel token set in Settings → Remote access (Relay Pro §5, `server/src/tunnel/`); write-only. `TUNNEL_TOKEN` wins over it |
| `obs-local` | `secret` | CTD OBS on the server (API 1.23, docs/SRT.md → CTD OBS on the server, `server/src/media/obs-local.ts`): 32 random bytes, base64url. Made the first time CTD OBS is switched on, never while it is off. Its loopback RTSP read password per path and its SRT publish key per input are HMACs of it; never logged, handed out only on loopback: by `GET /api/v1/obs/local/media`, and to the built-in token on Relay's internal link (docs/API.md §21.4) |
| `srt` | `passphrase` | The server's SRT passphrase (API 1.22, docs/SRT.md → Encryption, `server/src/media/srt-encryption.ts`): 32 base64url characters, generated on first use; never logged. Not admin-only: it is in every SRT/SRTLA address Relay hands out (one per install, for sending and reading), so admins, `ingest:read` and `system:admin` tokens, guests given a guest feed's address and SRT pull-link holders all have it (docs/SECURITY.md → SRT) |

Deleting an account must delete scopes `account:<id>` and `browser:<id>`; deleting a destination deletes `destination:<id>`.

## Security rules (all modules)

- Never log secrets: stream keys, full ingest URLs (they embed keys), tokens, cookies, passwords. Log `redactUrl(url)` style (scheme + host only).
- Validate every request body with zod. Return errors via `sendError(reply, status, message, code)`.
- Admin-only routes: `preHandler: requireAdmin`. Other routes: `preHandler: requireUser`.
- State-changing requests are CSRF-checked by the auth plugin (`x-csrf-token` header must equal the session's `csrfToken`). WebSocket upgrades are checked by session cookie + `Origin` must match `Host`.
- Write audit entries (`audit(services, req, action, detail)`) for: login/logout/failed login, user changes, account connect/delete, destination create/update/delete, go-live start/stop, title change, ingest key rotation, settings change.

### OAuth redirect landing

`GET /oauth/callback/:platform` completes `oauth-paste` connects when the user's browser can reach the app at the
registered redirect URI. The session cookie is `SameSite=Strict`, so it isn't sent on the cross-site redirect back
from Kick/Facebook; the route answers such requests with a tiny same-origin meta-refresh page that re-requests the
URL with the cookie. Because of that bounce, **drivers must verify the full `state` (`<accountId>.<random>`) against
the value they stored** — it's the CSRF defense for this endpoint.

### Ordering

- Deleting a destination: the route calls `orchestrator.destinationRemoved(id)` before deleting the row.
- Deleting an account: detach destinations, `await orchestrator.destinationChanged` for each (ends their lives),
  then `browser.close` + `browser.clear(id)` (not just deleting the secret scope, or an open context's auto-save
  recreates it), delete scopes `account:<id>` / `browser:<id>`, then delete the account.
- WebSockets (`/api/ws`, browser viewer) re-check the session every 30 s and close with code **4401** when it was
  logged out, expired, the user deleted or (viewer) demoted. Clients treat 4401 as "signed out".

## Media flow

- OBS publishes to `rtmp://<host>:1935/live/landscape?key=<k>` and `.../live/vertical?key=<k>` (server `rtmp://<host>:1935/live`, stream key `landscape?key=<k>`).
- MediaMTX (`authMethod: http`) calls a loopback-only HTTP endpoint run by the media module itself. It allows `publish` only with the right key and `read` only from loopback with the internal reader password.
- FFmpeg reads `media.readUrl(feed)` and pushes `-c copy` to the platform.
- **Guest feeds** (docs/GUEST-FEEDS.md): guests publish to `rtmp://<host>:1935/guest/<slot>?key=<k>` on the same MediaMTX (path regex `~^guest/[a-z0-9]{10}$`). The auth hook (`authorize.ts`) allows `publish` only with that slot's key and `read` only by Relay itself (loopback, internal reader). A guest path is never a feed path (`parseFeedPath` → null), so no push plan, destination or `feed` event can name one: guest feeds are **never restreamed**. Relay reads them back for LL-HLS (`media.guestHlsSource`), thumbnails (`media.guestReadUrl`), and for **guest feed routes** an admin sets up (`media/guest-routes.ts`): passthrough to a custom RTMP(S) server, or a republish into a profile's feed path with a one-time key the auth hook (`routeKey`) accepts over RTMP from loopback only. Routes run on their own push supervisor and bus, so no destination or orchestrator sees their push events. Rows in `guest_routes` (g2 on the guest feeds' track), cascading with their slot and their target profile.
- **SRT encryption** (docs/SRT.md → Encryption, API 1.22): `media/srt-encryption.ts` (`SrtEncryption`, bound to the services like remote access: `srtEncryptionOf(services)`, `srtPassphraseOf(services)`) keeps one passphrase per install. `createMediaServer({ …, srtEncryption })` loads it before writing `mediamtx.yml` (pathDefaults `srtPublishPassphrase` / `srtReadPassphrase`), and applies changes at runtime with `PATCH /v3/config/pathdefaults/patch` (MediaMTX recreates every path, so changes are refused with `SrtFeedsLiveError` / `409 feeds_live` while a feed is in, unless forced; a failed patch restarts MediaMTX). Every builder of an SRT address (`srtUrl`, `srtPublishUrlFromStreamKey`, `srtlaEndpoint*`, `guestIngestInfo`, `PullLinks.info`) takes the passphrase and appends `&passphrase=` URL-encoded; `MediaServer.srtStatus()` reports `encrypted`. Relay's own readers never use SRT, so they need nothing.
- **CTD OBS on the server** (docs/SRT.md → CTD OBS on the server, API 1.23): `media/obs-local.ts` (`ObsLocal`, bound like the others: `obsLocalOf(services)`, `inputSourceOf(services, profileId, feed)` for reports and the dashboard). Whether CTD OBS is on, and which profile it runs, it asks R1's service at every call (`server()`, in `main.ts` `obsOf(services).status()`): with it off there is no secret, no credential and no listener. `createMediaServer({ …, obsLocal })` writes an RTSP listener on 127.0.0.1 (`OBS_LOCAL_RTSP_PORT`, TCP only) into `mediamtx.yml` with `rtsp: true` only while CTD OBS is on, and follows the switch at runtime with `PATCH /v3/config/global/patch { rtsp }` alone (the RTSP server starts or closes, nothing else is touched; MediaMTX is never restarted for it; a taken port leaves RTSP off, never RTMP). The auth hook lets in user `ctdobs` with the path's password (`read`, RTSP only, loopback, never an input it feeds or of the profile it runs) and CTD OBS's own key on a marked input (`publish`, SRT, loopback, no SRTLA group). `api/obs-local-media.ts` builds the addresses (`obsLocalReadUrl`, `obsLocalOutput`; `GET /api/v1/obs/local/media`, loopback peers only) and the marks (`GET|PUT /api/v1/profiles/{id}/obs/local`, `GET|PUT /api/obs-local/:profileId`); `ObsLocal.setMarked` refuses to mark while the profile is live. `api/obs-builtin.ts` gives the same addresses to the built-in token on the endpoints a paired CTD OBS uses (docs/API.md §21.4). `media.publisherAddress` leaves out an input the local OBS publishes into.
- **The built-in connection of the CTD OBS child** (Relay Max, docs/relay-pro/OBS.md → CTD OBS's connection to Relay): `studio/obs-link.ts` (`ObsLink`, bound: `obsLinkOf(services)`). `childEnv` is given to R1 with `obs.addChildEnv` and runs at every start of the child: it issues or reuses the built-in token (`ensureObsToken`), marks the inputs of the profile once, and returns `CTD_OBS_RELAY_URL` (the Studio's internal link, loopback or refused: `obsRelayUrl`), `CTD_OBS_RELAY_TOKEN_FILE` and `CTD_OBS_RELAY_PROFILE`. `sync()` is called after every switch (`http/routes/system.ts`) and once at start (`main.ts`): off removes the token, its file and its hub entry. `studio/internal-link.ts` marks the requests of its listener (`isInternalLinkRequest`); `api/v1.ts` refuses the built-in token anywhere else (403 `internal_only`); `api/hub.ts` lets it register `ctd-obs-server` and nothing else.
- **SRTLA** (docs/SRTLA.md, 0.2.110): `media/srtla.ts` supervises `srtla_rec` (`SRTLA_PORT`, `SRTLA_BIN`, `SRTLA_MAX_GROUPS`), started by `createMediaServer` after MediaMTX and exposed as `MediaServer.srtlaStatus()` (`shared/srtla.ts`). It forwards bonded senders to the SRT listener from 127.0.0.1, so the auth hook never treats loopback as proof over SRT (internal reader: RTMP/HLS only; route keys: RTMP only) and caps loopback SRT publishes with `IngestAuthState.srtlaAdmit`.

## Driver rules

- Drivers are stateless singletons. Per-account state goes in `ctx.accountSecrets`; per-destination state in `ctx.destinationSecrets`.
- Use `ctx.app` for developer-app credentials and throw `DriverError('...', 'misconfigured')` when missing.
- Throw `DriverError` for user-fixable problems; messages are shown in the UI verbatim.
- Browser drivers: get pages via `ctx.browser.page(accountId)`, prefer role/text locators (`getByRole`, `getByText`) over CSS classes, keep selectors in one `selectors.ts` per platform, save the session after successful flows (`ctx.browser.save(accountId)`), and throw `DriverError(..., 'needs-login')` when the session is gone.
- Instagram's chat reader keeps its selectors in a **selector pack** (`platforms/instagram/chat-pack.ts`: built-in pack, schema, the active-pack store) instead of constants in `selectors.ts`, so they can be replaced on a running server. Page scripts (`chat-scan.ts`) are fixed strings that take the pack as JSON: never build script source from pack content. A new selector or pattern for the comments reader goes into the pack and its schema, with a fixture under `platforms/instagram/fixtures/` (synthetic markup only).
- Never change a platform's category/game. Only the title.

## Commands

```bash
npm run setup-tools      # download MediaMTX + FFmpeg into ./tools
npm run dev              # server (TLS_MODE=off recommended locally: http://localhost:8443)
npm run dev:web          # Vite dev server with /api proxy (set CTD_DEV_API)
npm test                 # vitest
npm run typecheck
npm run build
npm run smoke            # local end-to-end media relay test
```
