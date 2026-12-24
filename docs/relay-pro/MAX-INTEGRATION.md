# Relay Max: the seams every lane shares

For everyone sending pull requests into `max` (and into ctd-live-server-pro). The build contract is
in the hub: `team/plans/RELAY-MAX.md` (phase 2) and `team/plans/RELAY-PRO-MAX.md` (phase 1, under
the old name). This page fixes the names and rules where two lanes
meet, so the pieces fit when they merge. Lester integrates and keeps this page current. If your
lane already chose differently, say so in your pull request and we settle it there.

**The name.** The product is **Relay Max**: Relay, Overlay and OBS as one app on the server. It
was called Relay Pro Max until 2026-12-17; old reports, the phase 1 plan and the changelog keep
that name. **Relay Pro** (Relay and Overlay, with OBS on the customer's own computer) ships next
to it. The Relay Max image is `ghcr.io/itslimitlezz/relay-max` (`:<version>` and `:sha-<short>`),
built in ctd-live-server-pro. Names in code and configuration that say `relay-pro` or
`RELAY_PRO_…` (the `max` branch, `RELAY_PRO_OBS`, the `relay-pro` command, this folder) are not
product names and stay as they are.

## As built on max

- **Merged:** R5, the stand-in CTD OBS (`relay/tools/ctd-obs-stub`); R1, the supervisor of the
  OBS child (`relay/server/src/studio/obs.ts`); R2, the `/obs/` proxy
  (`relay/server/src/studio/obs-routes.ts`, `obs-proxy.ts`); R3, the Live apps' socket to the
  local OBS (`relay/server/src/api/obs-local.ts`, `obs-relay.ts`, `v1-obs-socket.ts`); R6, the
  web UI (`relay/web/src/state/server-obs.ts`, `components/ServerObsCard.tsx`,
  `pages/settings/ServerObsSettingsCard.tsx`, the menu item in `relay/shared/shell.ts`); and R4,
  the loopback media (`relay/server/src/media/obs-local.ts`, `api/obs-local-media.ts`), each with
  its post-merge review (R2's was a security review; R3 and R4 were integrated onto what had
  merged before them). With R4 came the part no lane had built: the built-in connection between
  the child and Relay (`relay/server/src/studio/obs-link.ts`, `api/obs-builtin.ts`). What they
  provide is written down below as built: "The OBS child's supervisor, as built (R1)", "The
  `/obs/` proxy, as built (R2)", "The local OBS link, as built (R3)", "The loopback media, as
  built (R4)", "For Lucia: the built-in connection as built", "The web UI, as built (R6)", "Auto
  go-live and the profile CTD OBS feeds, as built" and "The stand-in CTD OBS, as merged (R5)".
  Where a lane chose another name than this page first had, the page now has the lane's.
- **One codebase, two products (phase 2, item C).** All of the above exists only in Relay Max:
  a server is Relay Max when its environment says `RELAY_EDITION=max`, which **the image that
  carries the engine must set** (`ENV RELAY_EDITION=max` beside `/opt/ctd-obs`); without it the
  same code is Relay Pro, with no supervisor, no `/obs/`, no built-in connection and nothing of
  them on any page, whatever `RELAY_PRO_OBS` says. [OBS.md](OBS.md) → Relay Pro or Relay Max.
- **Nothing is to come.** Every lane of the build contract is merged. What is open is listed under
  "Open after R4".

## Names

| Thing | Value |
| --- | --- |
| Relay's code for the OBS child | The supervisor (R1): `relay/server/src/studio/obs.ts`, `obs-config.ts`, `obs-health.ts`, beside the `supervisor.ts` it reuses. The proxy (R2): `relay/server/src/studio/obs-routes.ts`, `obs-proxy.ts`, beside the Studio's `routes.ts` and `proxy.ts`. The built-in connection: `relay/server/src/studio/obs-link.ts`, `relay/server/src/api/obs-builtin.ts`. The loopback media (R4): `relay/server/src/media/obs-local.ts`, `relay/server/src/api/obs-local-media.ts`. (This page first planned a folder `relay/server/src/obs-server/`: there is none) |
| URL prefix | `/obs` (`OBS_PREFIX`) |
| The stand-in CTD OBS | `relay/tools/ctd-obs-stub/` |
| On switch | `RELAY_PRO_OBS=1` (also `on`, `true`, `yes`) forces it on; else the setting. As built the settings key is **`relayPro.obs`** with the value `{ "enabled": true \| false }` (`OBS_SETTINGS_KEY`; this page first said `obsServer.enabled`). Written only by `PUT /api/system/obs`. **Since one-app step 5, Relay Max runs it always:** an environment that does not say counts as `RELAY_PRO_OBS=1`, and only `RELAY_PRO_OBS=0` leaves it to the setting ([OBS.md](OBS.md) → On and off) |
| The child's command | As built: **`RELAY_PRO_OBS_CMD`**, by default `/opt/ctd-obs/bin/ctd-obs-server`; run with no arguments and no shell. (This page first said `CTD_OBS_BIN`: Relay does not read that name.) In the image `/opt/ctd-obs/ctd-obs-supervised.sh` is the same entry point |
| The child's ports | 4860 (web, API, `/healthz`) and 4455 (obs-websocket), loopback only. `RELAY_PRO_OBS_WEB_PORT` and `RELAY_PRO_OBS_WS_PORT` move them on a development machine |
| CTD OBS's own data | `$DATA_DIR/obs` (0700) |
| Relay's files for the child | `$DATA_DIR/obs-config/` (0700) |
| obs-websocket password | `$DATA_DIR/obs-config/ws-password` (0600) |
| Identity key | `$DATA_DIR/obs-config/relay-identity.key` (0600). Its own key, never Overlay's |
| Built-in token | `$DATA_DIR/obs-config/relay-internal.token` (0600), only while CTD OBS is on |
| Built-in app id | `ctd-obs-server` (`LOCAL_OBS_APP_ID`). Reserved: only the built-in token registers it, and no token opens an OBS uplink under it |
| Built-in token's name | "Relay Max video (built in)" (`LOCAL_OBS_TOKEN_NAME`); its id in the setting `obs.internalToken` |
| RTSP listener for the child | `127.0.0.1:8554` (`OBS_LOCAL_RTSP_PORT`; 0 turns it off), TCP only, only while CTD OBS is on. Never a published port |
| The profile CTD OBS runs | The setting `relayPro.obs.profile` (`PUT /api/system/obs/profile`), else `CTD_OBS_RELAY_PROFILE` on the container, else the default profile |
| The inputs CTD OBS feeds | The setting `obsLocal.inputs` (`{ [profileId]: Feed[] }`), "marked as fed by CTD OBS (server)" |

## Environment Relay gives the child

The contract's variables, plus three agreed with Lucia on 2026-12-16. As built
(`relay/server/src/studio/obs-link.ts`, given through `obs.addChildEnv` at every start of the
child):

- `CTD_OBS_RELAY_URL`: Relay's API on the loopback internal link, `http://127.0.0.1:<port>/api/v1`.
  It is the Studio's internal listener (`studio/internal-link.ts`, `RELAY_INTERNAL_PORT`, a free
  port by default): no second one is opened. Anything that is not plain `http` to a loopback host
  is refused in code (`obsRelayUrl`), and then the child is started with an empty value.
- `CTD_OBS_RELAY_TOKEN_FILE`: the built-in token's file, an absolute path.
- `CTD_OBS_RELAY_PROFILE`: the profile this server's OBS runs. Always given. Relay goes by the same
  value: it is `profileId` in the status, and that profile's auto go-live is off unless turned on
  for it ("Auto go-live and the profile CTD OBS feeds, as built", below).

A value set on the container for the first two is never used: Relay's own wins, and when Relay has
none to give (its internal link did not start, the token could not be written) both are empty,
never the container's. Detail: "For Lucia: the built-in connection as built".

The environment is an allow-list, as `studioChildEnv` is. Relay's own secrets never reach the
child. A `CTD_OBS_*` set on the container is passed on; Relay's own values win.

As built (`obsChildEnv` in `studio/obs-config.ts`):

- Always set by Relay, last, so nothing replaces them (`OBS_FIXED_ENV`): `CTD_OBS_SUPERVISED=1`,
  `CTD_OBS_DATA_DIR`, `CTD_OBS_WEB_PORT`, `CTD_OBS_WEB_BASE_PATH=/obs`, `CTD_OBS_WS_PORT`,
  `CTD_OBS_WS_PASSWORD_FILE`, `CTD_OBS_IDENTITY_FILE`. Also `CTD_OBS_LOG_LEVEL`, from Relay's
  `LOG_LEVEL` unless set on the container.
- From Relay's own environment only what the OS needs (`PATH`, `HOME`, `USER`, `LANG`, `LC_ALL`,
  `TZ`, `TMPDIR`, `NODE_ENV`, `NODE_EXTRA_CA_CERTS` and Windows' few). No `RELAY_*`, no `SKP_*`,
  no `DATA_DIR`. A launcher that needs more (a display, a library path) sets it itself.
- **The way in for another part** is `obs.addChildEnv(fn)`, with `fn` an `ObsChildEnv`
  (`() => ObsChildEnvVars`), read at every start of the child. It takes `CTD_OBS_*` names only
  and never one of the seven; its value wins over the same name set on the container. The type
  for the three above is **`ObsRelayLinkEnv`**:
  `obsOf(services)?.addChildEnv((): ObsRelayLinkEnv => ({ CTD_OBS_RELAY_URL, CTD_OBS_RELAY_TOKEN_FILE, CTD_OBS_RELAY_PROFILE }))`.
  All of these are exported from `studio/obs.ts`.
- The child runs with no arguments: nothing is on its command line.

## Running the child

- Reuse `studio/supervisor.ts` by importing it. Do not copy it.
- Ready: `GET /healthz` on the web port answers 200.
- Stop: SIGTERM, then SIGKILL after **30 s** (CTD OBS needs up to 30 s to quit cleanly).
- Exit code 78 is a configuration error: no restart.
- Off means inert: no process, no listener, no file written, no changed API answer. `/obs/`
  answers 503 `{ "code": "obs_disabled" }`. Every test that exists today passes untouched.
- A crash, a hang or a flood of log lines from the child never stops or slows Relay, MediaMTX,
  the pushes or the Studio.

As built:

- The 30 s is `OBS_STOP_TIMEOUT_MS`; the Studio keeps the supervisor's 10 s.
- **Priority:** the child and everything it starts run 5 below Relay's own (`nice`,
  `OBS_NICENESS`), so Relay's encodes and pushes go first on a full processor. The Studio runs at
  Relay's own. Measured: [OBS.md](OBS.md), "On a busy server".
- **Relay's shutdown:** the lives end, the pushes stop, then CTD OBS is told to stop, while the
  rest of Relay closes (`stopServices` in `main.ts`). The Studio is told at the start, as before.
  Relay's forced exit comes after 28 s as ever while CTD OBS is off, and after **58 s** while it is
  switched on. **Every deploy file for an image that runs CTD OBS needs `stop_grace_period: 60s`**
  (with 30 s Docker ends CTD OBS before it has quit). This repository has no deploy file for a
  Relay Max install: `docker-compose.yml` and `deploy/truenas/relay-pro.yaml` are the normal
  Relay Pro install and keep 30 s, with a comment that says 60 s is needed once `RELAY_PRO_OBS`
  is on. The file for the `max-*` image must say 60 s.
- **Exit code 78:** `state: "stopped"`, `problem` says it was a configuration error and is not
  restarted. An admin's Restart or Start tries again; so does switching it off and on.
- **Off means inert,** also for the answers that existed before: with CTD OBS off, `/healthz` and
  `GET /api/v1/status` have no `obs` at all. `GET /api/system/obs` is new, and says
  `"state": "disabled"`.
- **Output:** Relay takes at most 8 KiB of a line and 500 lines a second from the child's stdout
  and stderr (`OBS_OUTPUT_LIMITS`); the rest is counted, not logged, and never buffered.
- **A hang** is a state, not a restart: the process still counts as `running` and `health` is
  `null`. Relay does not kill a CTD OBS that stopped answering (it may be on air).

## Endpoints

- `GET /api/system/obs` (any signed-in user): the supervisor's state, as `/api/system/studio`
  gives it, plus the child's last `/healthz` report.
- `POST /api/system/obs/start`, `/stop`, `/restart` and `PUT /api/system/obs { enabled }`: admin.
- `PUT /api/system/obs/profile { profileId }`: admin; the profile CTD OBS runs (as built, below).
- `GET /healthz` gains `"obs": "<state>"` and never fails because of it.

As built (`http/routes/system.ts`, `http/routes/health.ts`, `api/v1.ts`; types in `studio/obs.ts`):

- **`GET /api/system/obs`** → `ObsStatus`:
  `{ enabled, forced, setting, state, pid, webPort, wsPort, restarts, lastExit, problem, since, health, profileId }`.
  - `profileId` (added with R6, additive): the profile CTD OBS runs, or would run while it is off
    (below). It is in this answer only: not in `/healthz`, not in `GET /api/v1/status`, whose `obs`
    block is unchanged and absent while CTD OBS is off.
  - `enabled`: it should run (`forced || setting`). `forced`: `RELAY_PRO_OBS=1`. `setting`: the
    saved toggle.
  - `state`: `starting` \| `running` \| `restarting` \| `stopped` (on, but not running: see
    `problem`) \| `disabled` (off).
  - `lastExit`: `{ code, signal, at, uptimeMs }` or `null`. `problem`: text or `null`.
  - `health`: `{ ok, obs, outputs: { landscape, vertical }, fps, cpu, skippedFrames, at }` or
    `null` (not running, or no answer). `obs` is `running` \| `starting` \| `crashed` \|
    `unknown`. The child's 503 answer (`ok: false`) is shown as a report, not dropped. A malformed
    answer is `ok: false`, `obs: "unknown"`, the rest `null`.
  - It never holds the password, the identity key or a file path.
- **`PUT /api/system/obs`** body `{ "enabled": true | false }` (nothing else) → `ObsStatus`. Admin,
  CSRF, audited `obs.settings`. Switching off answers once the child has stopped (up to 30 s).
- **`POST /api/system/obs/start`, `/stop`, `/restart`**, no body → `ObsStatus`. Admin, CSRF,
  audited `obs.start`, `obs.stop`, `obs.restart`. While CTD OBS is switched off: **409**
  `{ "code": "obs_disabled" }` (they never switch it on). A stop holds (`state: "stopped"`) until a
  start, a restart, the toggle switched on, or Relay's next start; it is not saved.
- **`GET /healthz`**: `"obs": "<state>"` only while CTD OBS is switched on. Always 200 and
  `ok: true`, whatever the child does.
- **`GET /api/v1/status`** (`status:read`): an additive `obs` block, `ApiObsStatus`
  `{ enabled, state, since, restarts, problem, health }`, only while CTD OBS is switched on.
- **`PUT /api/system/obs/profile`** body `{ "profileId": "<id>" }` (nothing else) → `ObsStatus`.
  Admin, CSRF, audited `obs.profile` (`from=<id> to=<id>`). 404 `unknown_profile`; **409
  `session_live`** unless both the profile it runs and the new one are offline. Saved as
  `relayPro.obs.profile`; the old profile's inputs are unmarked, the new one's marked; a child
  that runs is started anew so that `profileId` in the answer is the new one (one an admin stopped
  is told at its next start); the go-live engines are told (`serverObsFeedChanged`). There is no
  control for it in the web UI yet: the route is the setting.
- `PUT /api/system/obs` and the three `POST`s also tell the built-in connection
  (`obsLinkOf(services).sync()`): switched off, the built-in token, its file and its hub entry are
  removed and the RTSP listener goes.
- A Relay with no OBS service bound (tests, tools) answers 404 on `/api/system/obs*`.
- **`GET /api/system/video/overlays`** and **`POST /api/system/video/overlays/:id/add`** (admins
  and operators; the POST with CSRF, audited `obs.overlay`): the Studio's overlays, and one of
  them put into a scene of the engine as a browser source by Relay itself. The Studio's "Add to
  OBS" and OBS's own page use them; `GET /api/pro/shell` says where they are
  (`videoOverlays.path`). The browser names an overlay by its id; Relay reads its address from
  the Studio and gives the engine `http://127.0.0.1:<OVERLAY_PORT>/o/…` over the engine's
  loopback obs-websocket. Each source Relay makes has the overlay's id in its settings
  (`relay_overlay_id`), and Relay keeps those sources at their overlays' addresses.
  [OBS.md](OBS.md) → Overlays in OBS.

## The `/obs/` proxy

- The prefix is **stripped**, as for `/studio/`: `/obs/x` reaches CTD OBS Web as `/x`, with
  `X-Forwarded-Prefix: /obs`. The page's WebSocket is `/obs/ws`, which the child sees as `/ws`.
- The identity header is `x-relaypro-identity`, the same `v1` format as the Studio's, signed with
  the OBS child's own key. Method and path are bound **as the child receives them** (after the
  prefix is stripped). WebSocket upgrade requests are signed too.
- Every incoming `x-relaypro-*` header and Relay's session cookie are removed first.
- Signed out: a page load goes to `/login?next=/obs/…`; an API call or a WebSocket gets 401.
- Child down: 502 `{ "code": "obs_unavailable" }`.

As built: [The `/obs/` proxy, as built (R2)](#the-obs-proxy-as-built-r2), below.

## OBS control

Order when more than one OBS can be reached: the local one first, when server mode is on and the
child is running; then the uplink; then dial-in. A desktop CTD OBS keeps its uplink (hybrid).
The local dial connects to loopback only, with the password read from the file for each
connection. The password is never logged and never leaves the server.

As built: [The local OBS link, as built (R3)](#the-local-obs-link-as-built-r3), below.

## Media

As built: [The loopback media, as built (R4)](#the-loopback-media-as-built-r4), below. In short:

- For the built-in token only, every media address Relay hands out is on `127.0.0.1`.
- A feed object carries an optional **`rtspReadUrl`**: a loopback RTSP read address with that
  feed's own read credentials. The plugin plays it when present. (This page first planned
  `srtReadUrl`, a read over loopback SRT. There is none: over SRT a loopback address proves
  nothing, because `srtla_rec` forwards bonded senders from 127.0.0.1, and the SRT port is the one
  that may be forwarded. Nothing forwards into the RTSP listener.)
- Send stream uses each feed's `srtUrl` on loopback, into the profile's own landscape and vertical
  inputs. Never RTMP. H.264 and AAC, 2 s keyframes.
- The OBS child is never offered its own outputs (the landscape and vertical inputs of the profile
  it runs) as inputs, and Relay refuses to let it read them.
- Loopback grants nothing by itself: the existing keys and the SRT passphrase still apply.

## The OBS child's supervisor, as built (R1)

`relay/server/src/studio/obs.ts` is the owner of the OBS child's configuration and state. Detail:
[OBS.md](OBS.md). Another part gets the service with `obsOf(services)` (`null` when none is bound)
and uses:

| For | Use |
| --- | --- |
| The `/obs/` proxy (R2) | `obs.config.webPort` (the child on `127.0.0.1`); `obs.identity.headersFor(req, pathAsTheChildReceivesIt)` for `x-relaypro-identity`, signed with the OBS child's own key; `obs.status().enabled` and `.state` for 503 `obs_disabled` and 502 `obs_unavailable`; `OBS_PREFIX` |
| The local OBS link (R3) | `obs.config.wsPort` on `127.0.0.1`; `obs.wsPassword()`, read from the file at each call (`null` before the child first started); `obs.status().state === 'running'` for "the local one first" |
| The built-in connection and the loopback media (`studio/obs-link.ts`, `media/obs-local.ts`) | `obs.addChildEnv(obsLink.childEnv)` for `CTD_OBS_RELAY_URL`, `CTD_OBS_RELAY_TOKEN_FILE`, `CTD_OBS_RELAY_PROFILE` (type `ObsRelayLinkEnv`); `obs.status().enabled` for "off means inert"; `obs.status().profileId` for the profile it runs; `obs.config.configDir` for the token's file; `obs.restart()` after the profile was changed |
| The web UI (R6) | `GET /api/system/obs`, `PUT /api/system/obs`, `POST /api/system/obs/start` \| `stop` \| `restart` (above). The setting is `relayPro.obs`, and only Relay writes it: the page calls the `PUT`, it stores nothing of its own |
| Auto go-live, and whatever else depends on which profile CTD OBS feeds | `obs.feedsProfile(profileId)`, or `serverObsFeeds(services, profileId)` (`null` when no CTD OBS is bound); after a change of the answer, `serverObsFeedChanged(services)` |

Files, made before the child's every start and kept across restarts (a file whose content is not
what Relay wrote, an empty one too, is replaced; a mode that was opened up is closed again):

| Path | Mode | What |
| --- | --- | --- |
| `$DATA_DIR/obs/` | 0700 | CTD OBS's own (`CTD_OBS_DATA_DIR`); Relay writes nothing in it |
| `$DATA_DIR/obs-config/` | 0700 | Relay's files for the child (`obs.config.configDir`) |
| `$DATA_DIR/obs-config/ws-password` | 0600 | 32 random bytes as base64url (43 characters) and a newline |
| `$DATA_DIR/obs-config/relay-identity.key` | 0600 | 32 random bytes as 64 hex characters and a newline. Its own key, never the one in `overlay-config/` |
| `$DATA_DIR/obs-config/relay-internal.token` | 0600 | The built-in token's secret (`ctd_pat_…`) and a newline, written by `studio/obs-link.ts` at the child's start with a temp file in the same directory and a rename. Removed when CTD OBS is switched off |

Tests: `relay/server/src/studio/obs*.test.ts`, `supervisor-output.test.ts`,
`relay/server/src/http/routes/system-obs*.test.ts`, `relay/server/src/main-shutdown.test.ts`.
`obs.e2e.test.ts` runs the stand-in below as the real child.

## The `/obs/` proxy, as built (R2)

`relay/server/src/studio/obs-routes.ts` (who may ask, and for what) and `obs-proxy.ts` (what is
forwarded, and how). Detail for people: [STUDIO.md](STUDIO.md) → CTD OBS Web; the header:
[SIGN-IN.md](SIGN-IN.md) → CTD OBS. Everything it knows of the child is R1's (`obsOf(services)`):
`obs.config.webPort`, `obs.status()` and `obs.identity`. It keeps no copy of any of it, and its
tests run R1's `createObs` too (`startTestObs` in `obs-test-helpers.ts`).

**Where it is served.** On the Fastify app, so wherever `/studio/` is and nowhere else:

| Listener | `/obs/…` |
| --- | --- |
| Relay's own port (8443, HTTPS) | Served |
| The Cloudflare tunnel's listener | Served. The scheme is `https`, the client is Cloudflare's visitor, as for the Studio |
| The LAN plain-HTTP port | Not handed over (`isLanPath`, `isLanUpgradePath`): 301 to HTTPS, upgrades too, with or without a session cookie |
| The loopback internal link | 404, and every upgrade refused (it serves `/api/v1` only) |

`TRUST_PROXY` applies as for every route of Relay's: the client's address, host and scheme the
child is told are Fastify's `req.ip`, `req.host` and `req.protocol`, the same values the Studio's
proxy passes on.

**Paths.** `/obs` → 308 to `/obs/` (the query kept). `/obs/x?q` → the child's `/x?q`, with dot
segments resolved first. Refused before anything is sent:

| The request target | Answer |
| --- | --- |
| Leaves `/obs/` once `..` is resolved (`%2e%2e` too) | 404 `not_found` |
| Holds `%2f`, `%5c`, `%00`, a `\`, or an empty segment (`//`) in its path | 400 `bad_path` |
| Over 2048 bytes (`OBS_MAX_URL_BYTES`) | 414 `uri_too_long` |

**Who.** Decided in `obs-routes.ts`, in this order, before the child is asked anything:

| Request | Answer |
| --- | --- |
| Signed out, a page load (`Sec-Fetch-Dest: document`, else `Accept: text/html`; GET or HEAD) | 302 to `/login?next=<the /obs/… path asked for>` (the web UI takes a `next` under `/obs` or `/studio` only, on its own origin) |
| Signed out, anything else, a WebSocket and any `Authorization` included | 401 `unauthenticated`. There is no token way in: not Relay's tokens, not Overlay's `skp_pat_` |
| Signed in, a role that is neither admin nor operator | 403 `forbidden` (Relay has no such role today) |
| A change (not GET, HEAD, OPTIONS) or a WebSocket from a foreign `Origin` or `Sec-Fetch-Site: cross-site`; a WebSocket with no `Origin` | 403 `origin` |
| CTD OBS off, or no service bound | **503** `obs_disabled` |
| CTD OBS on, its child not there (R1's state is not `starting` or `running`), not reachable, or silent for 30 s | **502** `obs_unavailable`, `Retry-After: 5`, `{ obs: { state, restarts } }`. While the state says the child is not there, no connection is made |

Admin and operator both get in, with their own role in the header; the earliest admin is `owner`.
The role is read from Relay's user at every request. A signed-out request never learns whether
CTD OBS is on (the sign-in rule comes first), as for `/studio/`.

**What the child gets.** The request as sent, from `127.0.0.1`, with:

- removed: hop-by-hop headers and those the client's `Connection` names (never an end-to-end one:
  the Studio's `connectionMayDrop`); `X-Forwarded-*`, `Forwarded`, `X-Real-IP`, `Via`,
  `CF-Connecting-IP`, `CF-Connecting-IPv6`, `CF-Pseudo-IPv4`, `True-Client-IP`; every
  `x-relaypro-*` and `x-ctd-*`; `Authorization`; Relay's session cookie (`ctd_session`) out of
  `Cookie` (other cookies pass);
- set: `Host: 127.0.0.1:<web port>`; `Origin: http://127.0.0.1:<web port>` when it was Relay's own
  (else left, for the child to refuse); `X-Forwarded-For`, `X-Forwarded-Proto`, `X-Forwarded-Host`;
  `X-Forwarded-Prefix: /obs`; and `x-relaypro-identity`.

So CTD OBS Web's own client headers must not begin `x-ctd-` or `x-relaypro-`, and it reads the
client's address from `X-Forwarded-For` only.

**The identity header.** `v1.<payload>.<mac>` as the Studio's, HMAC-SHA256 with the key in
`$DATA_DIR/obs-config/relay-identity.key` (`obs.identity`, `createObsIdentity`). The payload is the
Studio's plus **`aud: "ctd-obs"`**, which this page's plan did not have: CTD OBS must require it,
and Overlay refuses any header that has an `aud` (`overlay/src/auth/relay-identity.js`, reason
`audience`), so a header for one is refused by the other even if both keys held the same secret.
`sid` is a hash of the session under CTD OBS's own label, so it is not Overlay's `sid`. `m` and `p`
are the method and target as the child gets them (`GET` and `/ws` for the page's WebSocket). 30 s
to live, a new `jti` each time; the child keeps each `jti` until it expires. Nothing is forwarded
without a header (500 `obs_proxy` if none could be signed).

**What the client gets.** The child's answer and its own headers; Relay's Content-Security-Policy
is not put on its pages. One thing is taken out: a `Set-Cookie` that names Relay's session cookie
(`isRelaySetCookie`). Everything else the child sets is a cookie on Relay's origin, and its pages
run on Relay's origin: CTD OBS Web is trusted as the Studio is. Relay's own refusals are JSON
`{ error, code }`, or a short page for a browser loading one.

**WebSockets.** Routed through Fastify like any request, so Relay's session, role and Origin checks
come first. A GET with no body only (else 405 `method_not_allowed`, 400 `bad_request`). The
upgrade goes upstream on a connection of its own with its own identity header; the child has
`OBS_WS_HANDSHAKE_TIMEOUT_MS` (10 s) to answer, else 502. Its refusal is passed back (64 KiB of it
at most). At most `OBS_MAX_TUNNELS` (256) are open at once; one more gets 503 `obs_busy`. A tunnel
ends when either side closes, within 30 s of its sender's session ending or role changing
(`SESSION_RECHECK_MS`), and when Relay closes. Relay's other WebSocket routes (`/api/ws`,
`/overlay/ws`, `/api/v1/obs/socket`, the uplink) are untouched.

**Limits, the proxy's own** (the Studio's has none of them): a body of 8 MiB
(`OBS_MAX_BODY_BYTES`, streamed, never held in memory; 413 `too_large`); 30 s without progress
before the answer begins (`OBS_RESPONSE_TIMEOUT_MS`: 502 if the child had the whole request, 408
`request_timeout` if the client had not sent it all); 256 upstream connections for plain requests,
as the Studio. An answer that has begun (an event stream, a download) is not timed. If CTD OBS Web
needs larger uploads or an answer that takes longer than 30 s to begin, these two constants are
where to say so.

**Exports** for other parts: from `obs-routes.ts` the plugin (default), `obsTarget`,
`smugglesPath`, `fromRelayPage`, `upgradeOf`; from `obs-proxy.ts` `createObsProxy`,
`obsUpstreamHeaders`, `obsStripped`, `obsReachable`, `isRelaySetCookie`, `declaresBody`,
`unavailableAnswer` and the `OBS_*` limits; from `identity.ts` `createObsIdentity`, `obsRoleOf`,
`OBS_AUDIENCE`, `verifyIdentity` (the receiving side's check, the reference for CTD OBS).

Tests: `relay/server/src/studio/obs-routes.test.ts` (a stand-in CTD OBS Web that checks the header
as CTD OBS must), `obs-app.test.ts` (Relay's real app), `obs-proxy.e2e.test.ts` (the real stand-in
under R1's supervisor, on all four listeners), `relay/web/src/router.test.ts` (back to `/obs/…`
after sign-in), `overlay/test/relay-identity.test.js` (Overlay refuses CTD OBS's audience).

## The local OBS link, as built (R3)

`relay/server/src/api/obs-local.ts` (what the local OBS is, and which OBS a session reaches),
`obs-relay.ts` (the OBS socket relay that acts on it) and `v1-obs-socket.ts` (the routes). Detail
for apps: `relay/docs/API.md` §12.4; who does what: `relay/docs/CONTRACTS.md` → Local CTD OBS
contract. Everything it knows of the child is R1's, read through `obsOf(services)` at every call:
`obs.status().enabled` (server mode), `obs.status().state`, `obs.config.wsPort` and
`obs.wsPassword()`. It keeps no copy of any of it, reads no file itself, and has no switch of its
own. No service bound (tests, tools) is server mode off.

**Which OBS.** One function decides, `chooseObs(reach)` in `obs-local.ts`: pure, with a test for
every combination of what can be reached. `ObsRelay.decide()` gathers the input, `route()` acts on
the answer.

| Order | Reached when | How |
| --- | --- | --- |
| 0. The phone's pick | `GET /api/v1/apps/{appId}/obs/socket` | That OBS or nothing: `ctd-obs-server` is the local one, any other id a desktop plugin's uplink the token may use (the profile rules, `uplinkServes`). Never another OBS in its place |
| 1. Local | Server mode on **and** the child's state is `running` | `ws://127.0.0.1:<obs.config.wsPort>`; Relay answers the child's challenge with `obs.wsPassword()` |
| 2. Uplink | A CTD OBS plugin's uplink the token may use is connected | As before (API 1.21). In server mode a desktop CTD OBS keeps its uplink (hybrid): it is not disconnected, it is just not chosen while the local one runs, and it is chosen while the local one is down |
| 3. Dial-in | An address is known (Settings, the plugin's share, where OBS streams from) | As before, with one exception: while server mode is on, an address that is loopback at the child's own port (`dialIsLocalChild`) is not dialled. That port is reached as 1 or not at all |

When nothing is chosen:

| Case (`ObsChoice.why`) | The phone gets |
| --- | --- |
| `local-down`: server mode on, the child not running, and nothing else to reach; or the local one was picked and is not running | **4101** "CTD OBS on the server isn't answering (starting or restarting): try again in a moment." |
| `local-off`: the local one was picked with server mode off | 404 before the upgrade (4100 if it was switched off in between) |
| `picked-gone`: the picked desktop OBS has no usable uplink | 4100 |
| `none`: server mode off and no OBS set up | 4100, with the text it always had |

**The rules of the local dial**, each enforced where the socket is made (`ObsRelay.open`):

- **Only while `running`.** The state is read when the OBS is chosen and again right before the
  dial. `starting` does not count (the proxy's `obsReachable` takes `starting` too, because the
  child's web port answers before `/healthz` says 200; obs-websocket belongs to the OBS inside, so
  this link waits for `running`, as "The OBS child's supervisor" above says). A hung child still
  counts as `running`, as R1 defines it, until the supervisor restarts it (below).
- **Allow-listed requests only.** After Identified, every frame a phone sends for the local OBS is
  screened (`api/obs-local-requests.ts`, `screenLocalFrame`): request types on the allow-list are
  forwarded, re-serialised from what Relay parsed (never the phone's bytes); anything else is
  answered by Relay with status 703 and never reaches the child; a batch runs whole or not at all;
  a frame Relay cannot read closes the session with 4002. The list is what running a show takes
  (scenes, items, audio, transitions, media, studio mode, status). Nothing that takes settings, a
  file path, a URL, an output's configuration, a hotkey or a vendor name is on it, because the
  child runs on the server as the same user as Relay. A desktop OBS still gets every frame
  unchanged. Adding a request type is a security decision, made in that file.
- **Its own profile's phones only.** `LocalObs.serves(profileId)`: a token limited to another
  profile than `status().profileId` has no local OBS (not listed, not routed to, 403
  `profile_forbidden` when picked, and never by dial-in to the child's port either).
- **Loopback only.** `assertLoopback(target)` refuses any host that is not loopback
  (`LocalObsNotLoopbackError`, no socket is made); the target is `127.0.0.1` from a constant.
- **Never without the password.** `obs.wsPassword()` is read for each connection. Null (the file
  is missing, or is not one Relay wrote): **4102** "CTD OBS on the server has no usable WebSocket
  password file: restart CTD OBS in Settings.", nothing dialled. The child rejecting it (4009):
  **4102** "CTD OBS on the server rejected its WebSocket password: restart CTD OBS in Settings."
- **The password** is held in memory for the one session, never logged, never stored, in no API
  answer and in no frame a phone gets. The phone's Hello has no `authentication`.

**When the child restarts** (a crash, an admin's stop or restart, server mode switched off): its
sessions close with the existing code for "OBS closed", **4103**, because the child's socket
closes. A phone that connects before it is `running` again is **not held waiting**: the order goes
on to the uplink and dial-in, and with neither it gets **4101** at once. Why not wait: phones
already try again with backoff on 4101, the supervisor may be up to 30 s away from the next start,
which is longer than an obs-websocket client waits, and a held socket would count against the four
a token may have.

**Off means inert.** With server mode off: nothing is dialled, `chooseObs` answers what the relay
did before, `GET /api/obs-relay` has no `local`, and the socket's answers are what they were. Two
things hold whether it is on or off, because they are what makes the id safe to switch on: the app
id `ctd-obs-server` is reserved (409 `app_owned`), and API revision 1.23 has two new routes
(`GET /api/v1/obs/targets`, `GET /api/v1/apps/{appId}/obs/socket`), which with it off list and
reach desktop OBSes by uplink only.

**Endpoints and shapes** (all additive; types in `relay/shared/api.ts`, `ObsTargetInfo` in
`obs-relay.ts`):

| Endpoint | Change |
| --- | --- |
| `GET /api/v1/obs/socket` (`obs:control`) | Reaches the local OBS by the order above. Auth, the four sockets per token and close codes are unchanged; frames to the local OBS are screened (above) |
| `GET /api/v1/apps/{appId}/obs/socket` (`obs:control`, WebSocket) | New: the picked OBS. Refused before the upgrade with 400, 401, 403 `missing_scope`, 403 `profile_forbidden`, 404, 429. Also handed over on the LAN plain-HTTP port (`isLanUpgradePath`) |
| `GET /api/v1/obs/targets` (`obs:control`) | New: `{ items: [{ appId, name, kind: 'server' \| 'desktop', profileId, obsVersion, default }] }`. The local one is listed while server mode is on, `default` only while it runs |
| `GET /api/obs-relay` (admin) → `ObsRelayStatus` | `via` may be `'local'`; optional `local: ObsLocalInfo` `{ appId, name, enabled, running, port, sessions }`, present only while server mode is on |
| `POST /api/obs-relay/test` (admin) → `ObsRelayTestResult` | `via` may be `'local'`, with `host: "127.0.0.1"` and the port; also on a failure because the local one is down |
| `PUT /api/v1/apps/ctd-obs-server`, `GET /api/v1/apps/ctd-obs-server/obs/uplink` | 409 `app_owned`: the id is reserved. The built-in token alone registers it (the `PUT`); nobody opens an uplink under it |

**API revision.** `API_REVISION` is **1.23**: the one revision for the Max work so far, documented
once (`relay/docs/API.md` → Changelog → v1.23), which also covers R1's `obs` in
`GET /api/v1/status`, R4's routes (§21) and the built-in token's answers (§21.4).

**The built-in token, as built.** In `obs-local.ts`: `LOCAL_OBS_APP_ID`, `LOCAL_OBS_TOKEN_NAME`
("Relay Max video (built in)"), `LOCAL_OBS_TOKEN_SETTING` (`obs.internalToken`),
`localObsTokenId(settings)`, `isLocalObsToken(settings, id)` and
`mayRegisterLocalObs(token, settings)`, which answers true for that token's id and no other and is
the one place `api/hub.ts` asks before it refuses the id. The token itself is issued by
`studio/obs-link.ts` ("For Lucia: the built-in connection as built", below). The local link needs
no token: Relay dials the child, the child never signs in for it. The uplink refusal for the id
(`GET /api/v1/apps/ctd-obs-server/obs/uplink` → 409 `app_owned`) holds for the built-in token too.

**Exports** for other parts, from `obs-local.ts`: `chooseObs`, `dialIsLocalChild`, `ObsReach`,
`ObsChoice`, `LocalObs`, `LocalObsService`, `isLoopbackHost`, `assertLoopback`,
`LocalObsNotLoopbackError`, `LOCAL_OBS_APP_ID`, `LOCAL_OBS_NAME`, `LOCAL_OBS_HOST`,
`LOCAL_OBS_TOKEN_NAME`, `LOCAL_OBS_TOKEN_SETTING`, `localObsTokenId`, `isLocalObsToken`,
`mayRegisterLocalObs`; from `obs-relay.ts`: `obsRelayFor(services).local`,
`.route()`, `.targets()`, and the texts `LOCAL_UNREACHABLE_TEXT`, `LOCAL_AUTH_FAILED_TEXT`,
`LOCAL_NO_PASSWORD_TEXT`.

Tests: `relay/server/src/api/obs-local.test.ts` (R1's own service through `startTestObs`, a fake
obs-websocket on its port and a fake plugin's uplink) and `obs-local.e2e.test.ts` (a phone through
`GET /api/v1/obs/socket` to the real stand-in under R1's supervisor: no challenge in the Hello,
Identify, GetVersion, SetCurrentProgramScene, an event, a wrong password file, the child crashed
and stopped, server mode off; about 8 s, not on Windows).

## The web UI, as built (R6)

Detail for people: [OBS.md](OBS.md) → In the web UI.

- **The setting and the endpoints are R1's and nothing else.** The switch is
  `PUT /api/system/obs { enabled }`, saved as `relayPro.obs`. Restart is
  `POST /api/system/obs/restart`. The status is `GET /api/system/obs`. There is no `serverObs`
  setting (an early R6 had one), no second status endpoint and no copy of the state: the page keeps
  only what it last read. `relay/shared/server-obs.ts` is the web UI's view of `ObsStatus`
  (`ServerObsStatus`: the same fields without `pid`, the ports and `lastExit`); a test holds the
  server's type assignable to it.
- **One menu.** (As it was built then. Since [ONE-SCREEN.md](ONE-SCREEN.md) Relay Max's menu has no
  such item: [STUDIO.md](STUDIO.md) → Relay Max: five items.) The item is in `SHELL_NAV` (`relay/shared/shell.ts`):
  `{ id: "obs", label: "CTD OBS", href: "/obs/" }`, after Media and before Chat, for admins and
  operators (`SHELL_OBS_ROLES`, as `obsRoleOf`), only while CTD OBS is on, a full page load.
  Relay's web UI draws it from that file; the Studio from `GET /api/pro/shell`, whose `nav` has it
  under the same rule. With CTD OBS off the shell's answer is byte for byte what it was. Fourteen
  items fit the menu row at 1280 px and down to 1101 px in both halves; no header rule changed.
- **Off means inert for the web UI.** It knows CTD OBS is on from the shell's answer every page
  already asks for (`shellHasObs`), remembered in the browser (`relaypro.obs`). With CTD OBS off:
  no menu item, no dashboard card, no changed word, no request. Settings → OBS reads the status
  once when it opens (the session lookup every request has, one settings row, about 300 bytes) and
  not again while the answer is off. While on: every 5 s, only by the dashboard card or Settings →
  OBS, not while the tab is hidden, not when signed out.
- **Browser storage it uses:** `relaypro.obs` (`1`/`0`) and `relaypro.obs.profile` (the profile it
  fed at the last read; a hint for the words under the auto go-live switch on first paint).
- Tests: `relay/web/src/components/server-obs.test.tsx`,
  `relay/server/src/http/routes/server-obs.ui.test.ts` (Chromium, Relay's real app with the
  stand-in child), `relay/server/src/http/routes/shell.test.ts`,
  `overlay/test/ui-pro-shell.test.js`.

## Auto go-live and the profile CTD OBS feeds, as built

The rule (CTO, 2026-12-16): **while CTD OBS on the server is on, auto go-live is off for the
profile it feeds, unless someone turned it on for that profile, with a confirmation.** A server
without CTD OBS keeps its default (on) and behaves as before. Detail: [OBS.md](OBS.md) → Auto
go-live.

**"The profile CTD OBS feeds", today.** `obs.feedsProfile(profileId)` in `studio/obs.ts` is the
one place that says it: CTD OBS is switched on (`enabled`: `RELAY_PRO_OBS=1` or the setting;
whether the process runs does not matter, so a stop, a crash or exit 78 changes nothing) and
`profileId` is the profile it runs. That profile is `CTD_OBS_RELAY_PROFILE` as the child was given
it at its last start (the container's value, or one given with `obs.addChildEnv`, which wins);
before the first start, what Relay's own environment says; with none, the default profile. It is
what Relay tells the child, not a measurement: an output address set by hand (`CTD_OBS_OUTPUT_*`)
that points at another profile's input is not seen, and a name that is no profile of this server
protects nothing (the dashboard card says so).

**The rule in the go-live engine** (`orchestrator/orchestrator.ts`):

| Case | What happens |
| --- | --- |
| A new server started with `RELAY_PRO_OBS=1`, nothing ever switched | Off for that profile from the first answer; a feed coming online, or already there at start, starts nothing |
| Switched on in Settings | Off for that profile at once (a `session` event, audited `session.auto`); its own setting is not written |
| Another profile; a profile created while it is on | Its own setting (on by default), unless it is the profile CTD OBS runs |
| CTD OBS is started for another profile | The new one is off; the old one has its own setting again |
| Turned on for that profile | Saved as `session.autoGoLiveObs` (per profile, beside `session.autoGoLive`, which is never written for this). Turning it on never starts a show: if CTD OBS is sending, it counts from the next time CTD OBS starts sending (`autoGoLiveWaits: true` in the session until every input has been offline once) |
| Relay restarts while CTD OBS still feeds the profile | The choice is kept: on stays on, off stays off |
| CTD OBS no longer feeds the profile (switched off, the variable removed, another profile) | The profile's own setting counts again; the choice made for CTD OBS is deleted, so it is asked anew next time. Nothing is started because of a switch |
| The profile is going live, live or ending | Nothing changes. What was switched meanwhile counts once it is offline |

**No client turns it on by accident.** The only route that writes auto go-live is the web UI's
`PUT /api/session/auto` (a session and its CSRF token). For the profile CTD OBS feeds,
`{ "autoGoLive": true }` needs `"confirm": true`; without it: 409
`{ "code": "confirm_required" }` with what it means, and nothing changes. `confirm` is additive and
ignored where it is not needed. No `/api/v1` route changes auto go-live, with any token (a test
holds that, and that `setAutoGoLive` has one caller). `relay/docs/API.md` → `session.autoGoLive`.

**The marks and the profile, as built (R4 and the built-in connection).**

1. Relay gives the child its profile with `obs.addChildEnv(obsLink.childEnv)`. It counts, for the
   child and for Relay alike, from the child's next start; `PUT /api/system/obs/profile` restarts a
   child that runs.
2. "Fed" is still "the profile the child was told": `feedsProfile` was not changed. The marks
   (`obsLocal.inputs`) say which INPUTS take CTD OBS's publish key; they do not decide auto
   go-live. So a profile with an input an admin unmarked keeps the rule, and marking an input of
   another profile by hand does not give that profile the rule.
3. After a change of the profile, `serverObsFeedChanged(services)` is called (`obs-link.ts`
   `setProfile`, and `followObsFeed` in `http/routes/system.ts`).
4. `ObsStatus.profileId` is still a single profile.

Tests: `relay/server/src/orchestrator/server-obs.test.ts`,
`relay/server/src/http/routes/session-obs.test.ts`.

## The loopback media, as built (R4)

`relay/server/src/media/obs-local.ts` (`ObsLocal`: the credentials, the marks, who is publishing),
`media/mediamtx.ts` and `mediamtx-config.ts` (the RTSP listener, the auth hook's rules),
`api/obs-local-media.ts` (R4's routes and the two builders every address comes from) and
`http/routes/obs-local.ts` (the admin's routes). Detail for people: `relay/docs/SRT.md` → CTD OBS
on the server; for apps: `relay/docs/API.md` §21. R4 was built from `main` before R1 was merged;
integrated, everything it knows of the child is R1's, read through `server()` at every call
(`main.ts`: `obsOf(services).status()`): `enabled` (server mode) and `profileId` (the profile it
runs). It has no switch of its own. R4's file `api/obs-local.ts` is `api/obs-local-media.ts` here,
because R3's file of that name is the local OBS link.

**Off means inert.** With CTD OBS off:

| | Off | On |
| --- | --- | --- |
| MediaMTX's RTSP | `rtsp: false`: nothing listens | `rtsp: true` on `127.0.0.1:<OBS_LOCAL_RTSP_PORT>`, `rtspTransports: [tcp]`, `rtspAuthMethods: [basic]` |
| The install secret (secrets scope `obs-local`) | Not made | Made the first time it is on, then kept |
| Read password, publish key | None exists: the auth hook lets nobody in as `ctdobs`, and no input takes a local key, marked or not | An HMAC of the secret per path, and per marked input |
| `GET /api/v1/obs/local/media`, `GET` and `PUT /api/v1/profiles/{id}/obs/local` | 404 `not_found`, as an unknown path | Served |
| `GET` and `PUT /api/obs-local/:profileId` (admin) | 409 `obs_disabled` | Served |
| Every answer that existed before | Unchanged | Unchanged for every client but the built-in token |

The four settings of the RTSP listener are in `mediamtx.yml` either way (only where
`OBS_LOCAL_RTSP_PORT` is not 0), with `rtsp: false` while off. That is what lets Relay switch the
listener on while it runs with `PATCH /v3/config/global/patch { "rtsp": true }` alone: MediaMTX
v1.21.2 then starts its RTSP server and touches nothing else, and a publisher that was connected
stays connected (`media/obs-local.integration.test.ts` shows it with the real binary). Setting the
address at runtime instead makes MediaMTX close RTMP and every publisher with it, so that is never
done, and MediaMTX is never restarted for the switch. If the port is taken, or MediaMTX cannot be
told, RTSP stays off with the reason in `rtsp.reason`.

**The RTSP listener** is bound to `127.0.0.1` only, TCP only (no RTP, RTCP or multicast UDP port),
and is in no `EXPOSE`, `ports:` or deploy file. Nothing forwards into it.

**Reading** (`isObsLocalReader` in `media/authorize.ts`): user `ctdobs`, the password of exactly
that path, `read` only, over RTSP only, from a loopback address. Never over SRT, RTMP or HLS.
Never an input marked as fed by CTD OBS (server), and never either input of the profile it runs,
marked or not (`ownOutput`): the loop guard, in what is offered and in the auth hook.

**Publishing:** SRT to `127.0.0.1` with the local OBS's own key for that input (an HMAC of the
secret, the profile id and the feed; never the profile's OBS key), accepted only on a MARKED
input, only over SRT, only from a loopback address, and only while server mode is on. Over SRT
the loopback address proves nothing, so the key is the lock; the SRT passphrase applies as to
every SRT sender. These publishes take no SRTLA group.

**One publisher per marked input.** While server mode is on, the profile's own OBS key is refused
on an input marked as fed by CTD OBS (server) (`media/authorize.ts`). MediaMTX lets the last
publisher win, so a desktop OBS with the profile's key and the child would otherwise kick each
other off the input for as long as both reconnect (seen in the audit: the platform push retrying
for 8 s mid-show). To publish to an input from a desktop, unmark it. A guest route into a marked
input still takes it over, as before.

**Marks** (`obsLocal.inputs`): both inputs of the profile CTD OBS runs are marked when server mode
is switched on for it, once (`obsLocal.markedFor` remembers for which profile), so both outputs
work out of the box; an admin's later unmark is kept until the next switch-on. An input is never
marked while its profile is live (409 `session_live`; the default marks then wait for the show to
end). Unmarking is always allowed and disconnects the publisher. Switched off, the marks stay and
count for nothing.

**"Where OBS streams from".** `media.publisherAddress` leaves out an input the local OBS is
publishing into, so the child's loopback address is never saved as the OBS host that dial-in uses
(`lastSeenHost` in `api/obs-relay.ts`).

**Logs.** The auth hook logs the action, path, address and protocol of a refusal, never the user,
password or query. MediaMTX runs at `info`, where it logs no URL and no header; its lines go
through Relay's redactor all the same. The integration test looks for the password, the secret
and their Basic form in everything logged.

**R4's own route** `GET /api/v1/obs/local/media?profile=<id>` (`ingest:read`, loopback peers that
did not come through the tunnel) stays, for the stand-in and tests: every readable feed (`url`,
RTSP) and both outputs (`url`, SRT), with a `revision`. The real plugin does not call it.

Tests: `relay/server/src/media/obs-local.test.ts`, `obs-local-server-mode.test.ts` (R1's own
service wired as in `main.ts`), `obs-local.integration.test.ts` (real MediaMTX and FFmpeg),
`relay/server/src/api/v1-obs-local.test.ts`; `npm run e2e:obs-local` (R4's own, with the delay
the hop adds).

## For Lucia: the built-in connection as built

`relay/server/src/studio/obs-link.ts` (the token, its file, the three variables, the profile, the
default marks) and `relay/server/src/api/obs-builtin.ts` (the answers). Everything below exists
only while CTD OBS is switched on.

**Variables Relay gives the child** (always all three; Relay's values win over the container's):

| Variable | Value |
| --- | --- |
| `CTD_OBS_RELAY_URL` | `http://127.0.0.1:<port>/api/v1`. Plain HTTP, loopback, no trailing slash. The port is Relay's internal link's (a free port unless `RELAY_INTERNAL_PORT` is set): read it from the variable at every start, never assume it |
| `CTD_OBS_RELAY_TOKEN_FILE` | `<DATA_DIR>/obs-config/relay-internal.token`, an absolute path |
| `CTD_OBS_RELAY_PROFILE` | The id of the profile this OBS runs, `default` unless chosen |

If Relay cannot give a connection (its internal link did not start, the token file could not be
written), `CTD_OBS_RELAY_URL` and `CTD_OBS_RELAY_TOKEN_FILE` are **empty strings**, and
`CTD_OBS_RELAY_PROFILE` is still set: treat empty as not set.

**The token file.** One line: the token (`ctd_pat_…`) and a newline; mode 0600 in a 0700
directory. Written with a temp file in the same directory and a rename, so a reader sees the old
file or the new one, never half. Relay writes it before the child is started, at every start: it
is reused when it still matches, replaced when it does not (deleted, a restored backup). When
Relay answers 401, read the file again (1, 2, 4, 8, 16 s, then every 30 s, as agreed). To rotate
it by hand: delete the file and restart CTD OBS in Settings.

**The token.** Name "Relay Max video (built in)", every profile, these scopes and no others:

`status:read` `chat:read` `ingest:read` `apps:read` `apps:write` `obs:write` `show:read`
`show:write` `show:secrets` `feeds:watch` `overlays:render`

That is what pairing gives a CTD OBS plugin today, with `feeds:watch` for the dock's live preview and
`overlays:render`, which no other token can have ([OBS.md](OBS.md) → The engine's own Overlay source).
It has no `obs:control`, `reports:read` or `system:admin`. It cannot turn auto go-live on, start
or stop a show, mark inputs or reach `/obs/`: no token can. The list is fixed: `POST
/pairing/upgrade` answers 403 `denied` for it, and at every start of the child its scopes are set
back to exactly this list. The same two rules now hold for the Studio's built-in token, which is
also refused outside the internal link (403 `internal_only`).

| Rule | What the plugin sees |
| --- | --- |
| It works on the internal link only | On `CTD_OBS_RELAY_URL`: as any token. On any other address of Relay: 403 `internal_only` |
| `show:secrets` is for the profile it runs | `GET /profiles/{id}/show/revisions/{rev}/secrets` → 200 for `CTD_OBS_RELAY_PROFILE`, 403 `profile_forbidden` for any other profile |
| It registers `ctd-obs-server` and nothing else | `PUT /apps/ctd-obs-server` → 200. Any other app id → 409 `app_owned`. Every other token → 409 `app_owned` for `ctd-obs-server` |
| No uplink under that id | `GET /apps/ctd-obs-server/obs/uplink` → 409 `app_owned` (and the internal link refuses every WebSocket upgrade with 404). Relay reaches this OBS's obs-websocket itself, on loopback |
| It is removed when CTD OBS is switched off | Its row, its setting, its file and the hub entry `ctd-obs-server`. A new one is issued at the next switch-on |
| It can't be revoked by mistake | Settings → API shows "built in", no Revoke; `DELETE /api/tokens/<id>` → 409 `builtin_token`; a paired CTD OBS never supersedes it |

**No WebSocket on the internal link:** it serves `/api/v1` over plain HTTP and refuses every
upgrade. Events are `GET /events` (SSE) or `GET /events/poll`.

**The endpoints, for this token on this link.** The plugin uses the endpoints a paired CTD OBS
uses. Three answers differ, and only for it:

| Endpoint | What differs |
| --- | --- |
| `GET /profiles/{id}/ingest` | `feeds[]` has `landscape` and `vertical` as ever. **`srtUrl`**: `srt://127.0.0.1:<srt port>?streamid=publish:<path>:key=<this OBS's own key>&latency=20000[&passphrase=<p>]`, with the passphrase while SRT encryption is on (the default). **`srtUrl: null`** when the input is not marked as fed by CTD OBS (server), or SRT is off: leave that output unset and show **`srtUrlReason`** (a sentence; `null` when there is an address; a field only this token gets). `serverUrl`, `streamKey` and `fullUrl` are **empty strings** and `srtla` is `null`: there is no RTMP address and no key of the profile's own for this token. `srt` and `srtlaStatus` are the server's status, as for everyone |
| `GET /profiles/{id}/guest-feeds` | Each item of `guestFeeds[]` has **`rtspReadUrl`**: `rtsp://ctdobs:<password>@127.0.0.1:<rtsp port>/guest/<slot>`. The password is that feed's own and is URL-safe |
| `GET /status` (`?profile=`) | Each item of `feeds[]` that this OBS may read has `rtspReadUrl`: `rtsp://ctdobs:<password>@127.0.0.1:<rtsp port>/live/<feed>` (the default profile) or `…/live/<slug>/<feed>`. **Never the two inputs of the profile it runs** (they are its outputs: they are in the list, to show them online, without `rtspReadUrl`), and never an input marked as fed by it |

- `rtspReadUrl` is **absent**, not `null`, when there is nothing to read from: the RTSP listener
  is off (`OBS_LOCAL_RTSP_PORT=0`, or its port was taken). There is **no `srtReadUrl`**.
- Read over **TCP** (`rtsp_transport=tcp`): the listener has no UDP. Basic auth, from the URL.
- Events (`feed.*`, `guest.*`) carry no address. Ask the two `GET`s again when a feed list
  changes, an output's address stops working, or after `guest.feeds.changed`.
- The addresses change when: an input is marked or unmarked, SRT encryption is switched or its
  passphrase regenerated, the profile is changed (the child is restarted for that).
- A publish with a key that no longer counts (the input was unmarked, CTD OBS switched off) is
  disconnected by Relay and refused when it reconnects.
- Encode as agreed: H.264 and AAC in MPEG-TS, 2 s keyframes.

Every other client (a paired desktop CTD OBS, a phone, the web UI, the Studio's built-in token)
gets byte for byte what it got before, on either listener: `api/obs-builtin.test.ts` compares a
paired-style token's three answers with CTD OBS off and on.

**What the stand-in does with it** (`relay/tools/ctd-obs-stub/lib/relay-link.mjs`) is the
reference for the client side, and `relay/server/src/studio/obs-media.e2e.test.ts` runs it end to
end: register, read the two outputs, read one feed, re-read the token on 401.

Tests: `relay/server/src/studio/obs-link.test.ts`, `relay/server/src/api/obs-builtin.test.ts`,
`relay/tools/ctd-obs-stub/test/relay-link.test.mjs`, `obs-media.e2e.test.ts`.

## Open after R4

- **When CTD OBS stops mid-show** (a live-safety fact, not changed): in server mode CTD OBS is the
  feed. When it stops, Relay waits the disconnect grace (15 s by default) and then ends the stream
  on every platform. The supervisor restarts a crashed CTD OBS after 1 s, doubling to 30 s for
  one that keeps crashing, so from its fifth start in a row the wait alone is longer than the
  grace. And because auto go-live is off for the profile it feeds, the show does not start again
  when CTD OBS is back. Measured on the end-to-end rig: one crash was running again after 1.6 s
  and feeding both inputs after 3.0 s, with no input seen offline (the show went on); stopped for
  good, the inputs were offline 1.1 s later and the show ended 14.9 s after that. A holding
  picture, or a longer grace for this case, is **pending with the owner**; neither is built.
  `relay/server/src/orchestrator/server-obs-stops.test.ts` states today's behaviour.
- **Restarts and crashes.** `restarts` (the supervisor's status, `/api/system/obs`, `/api/v1/status`
  → `obs`) counts every new process that replaced one since Relay started: an admin's Restart, and
  the ones Relay made by itself. `crashes` counts how often CTD OBS ended badly: it exited by
  itself and was restarted, it hung and was killed, or it **crashed while being stopped**, whoever
  asked for the stop (`isCrashExit`: it died of SIGSEGV, SIGABRT, SIGBUS, SIGILL, SIGFPE or SIGTRAP,
  or its launcher passed that on as exit code 128 + signal: 139, 134, 135, 132, 136, 133; and 137
  as an exit code, which is the launcher killing a CTD OBS that hung while stopping. Not 0, not
  SIGTERM or 143, not 78 or 1, not Relay's own SIGKILL, which ends the launcher by the signal). It
  also counts CTD OBS **crashing while it runs** and being started again by its own launcher:
  Relay sees no exit then, so it counts the launcher's stdout line
  `{"event":"obs-exited",…,"signal":"SEGV"}` (`isObsExitedCrashLine`). So there can be a crash
  without a restart. The dashboard card shows "Restarts 3 (1 crash)". A start after a stop, or
  after it was switched on, is neither.
- **Software rendering.** When CTD OBS's `/healthz` says `renderer: "software"` (no GPU: Mesa
  llvmpipe on the CPU), the card shows "Rendering: Software rendering (no GPU)", with
  `rendererName` behind it. `renderer: "gpu"` or no field shows nothing. Both fields are passed on
  in `health` only when CTD OBS reports them.
- **Without a graphics card, Relay makes the vertical input** (the CTO's decision of 2026-12-16;
  [OBS.md → Without a graphics card](OBS.md#without-a-graphics-card)). CTD OBS's `/healthz` says
  `verticalCanvas: true|false` (absent on an older build: on) and `outputs.vertical: "off"` while
  it is off. With `renderer: "software"` and `verticalCanvas: false`, and the vertical input linked
  to CTD OBS, Relay cuts the centre 9:16 column out of the landscape input, scales it to 720x1280
  and publishes it as the profile's vertical input (`media/vertical-crop.ts`; `GET /api/system/obs`
  → `verticalFromLandscape: { state, message }`, absent otherwise). The card says "Vertical made by
  Relay from landscape (no graphics card)". The plugin never publishes to the vertical input while
  its canvas is off. When the canvas is turned on, CTD OBS's publish takes the input and Relay's
  encode stops in the same auth call and stays away. When CTD OBS reports the canvas off again
  (it reports at once, before its vertical output has closed), Relay publishes right away and the
  media server drops the old connection; if CTD OBS publishes there again all the same, it wins
  and Relay waits until it has left. With the canvas on and no graphics card the card shows CTD
  OBS's own warning: "Without a graphics card, a 720p camera is the supported setup. Both formats
  at once also need 24 fps and use most of this server." (the CTO's words of 2026-12-17; the canvas
  dock and CTD OBS Web show the same). With the canvas off the card shows CTD OBS Web's sentence:
  "A 720p camera is the supported setup without a graphics card." The card also says when CTD OBS
  draws fewer frames than it sends: `/healthz` `fps` (obs_get_active_fps, what it really draws)
  against `fpsTarget` (the rate it is set to send, absent on older builds; then the rate Relay
  measures on the landscape input): "26.3 fps drawn, 30 fps sent". Relay had no crop before this: a destination's re-encode fits and pads.
- **Inputs linked to CTD OBS.** The session (`GET /api/session`, the `session` event) lists
  `linkedToServerObs` (the marked inputs of that profile, only while server mode is on; absent
  otherwise). The dashboard's input card says "Linked to OBS. Anything else sending with
  this profile's stream key is refused here; unlink to send from another OBS." An admin gets
  Unlink there (it disconnects CTD OBS from that input at once) and, on an unlinked input of that
  profile, "Link to CTD OBS" (refused while a show runs). Both are `PUT /api/obs-local/<profile>`.
  **CTD OBS is told when a link changes:** Relay publishes `guest.feeds.changed` for that profile
  (what CTD OBS may read changes with the links too: it never reads an input it feeds), and the
  plugin asks `/ingest` again on that event. Without it a relinked input stayed "unset" until the
  next event or restart (found with the real CTD OBS: more than 90 s).
- **A hung CTD OBS** (there, but answering nothing) is restarted by Relay once its `/healthz` has
  been silent for 15 s AND nothing of it arrives in Relay (`OBS_SILENT_RESTART_MS`,
  `obs.setSendingCheck`). It gets 3 s after SIGTERM, then SIGKILL, and it counts in `restarts`. A
  child that is silent but still sending is never restarted under a show. Frozen mid-show, its
  inputs go offline after about 10 s, so the restart comes at about 15 s; whether it feeds again
  before the 15 s grace ends the show is close, and not measured with the real CTD OBS.
- **After a SIGKILL of Relay** outside a container, the children survive it and the next start can
  find the SRT port taken and leave SRT off for that process. In the image this does not arise
  (tini ends the container). Open: children that exit when their parent dies, and a retry of the
  SRT port.
- **One user for everything.** Relay, MediaMTX, the Studio and CTD OBS run as one uid, so the
  child's allow-listed environment is hygiene, not isolation: the child can read `app.db` and the
  master key file. A second uid for the child is a product decision, not taken.
- **The profile choice has no control in the web UI.** `PUT /api/system/obs/profile` is the
  setting. The marks have R4's admin routes (`GET` and `PUT /api/obs-local/:profileId`) and no
  control either.
- **The dashboard's "Sending"** comes from the child's `/healthz` (`outputs`), "fed by CTD OBS
  (server)" from Relay's own ingest (`GET /api/v1/profiles/{id}/obs/local`). They can still
  disagree for a moment; the card shows the first only.
- **A restart of the child** takes a live show's picture away for as long as it takes: changing
  the profile is refused while either profile is live for that reason.
- `stop_grace_period: 60s` for the `max-*` image's deploy file (above).

## The stand-in CTD OBS, as merged (R5)

`relay/tools/ctd-obs-stub/` is the child to test against until the CTD OBS stage is in the image.
Its README has the detail; its tests are `cd relay/tools/ctd-obs-stub && npm test` (CI job
"CTD OBS stub"). It holds the other lanes to this page:

- **Run it** as `RELAY_PRO_OBS_CMD`: `relay/tools/ctd-obs-stub/ctd-obs-stub.mjs` (executable, needs `node`
  on `PATH`; no packages). It prints `{"ctdObsStub":"ready","webPort":…,"wsPort":…,"pid":…}` on
  stdout when both ports listen. It is not in the image (`.dockerignore` keeps `relay/tools` out).
- **Supervised means complete.** With `CTD_OBS_SUPERVISED=1` it exits 78 unless `CTD_OBS_DATA_DIR`,
  `CTD_OBS_WS_PASSWORD_FILE` and `CTD_OBS_IDENTITY_FILE` are set and usable. The ports and the base
  path have the contract's defaults (4860, 4455, `/obs`). A port it can't listen on is exit 1.
- **Loopback only.** Both listeners are on `127.0.0.1`. An output address must be `srt://` to
  loopback (never `rtmp://`), else exit 78.
- **Stripped paths only.** The page is `/`, its script `/app.js`, its WebSocket `/ws`, plus
  `/whoami` and `/echo`. A path that still starts with `/obs` gets 404 `prefix_not_stripped`.
- **The identity is required** on all of those but `/echo` (401 `identity_required` or
  `identity_invalid`, with Overlay's reason names), on the WebSocket upgrade too. It is checked as
  Overlay checks its own, so the request must also come over loopback **with a forwarding header**
  (`X-Forwarded-For`), and `p` is the path with its query after the prefix is stripped. Since R2
  it also requires `aud: "ctd-obs"` (reason `audience`).
- **`/healthz`** needs no identity. It answers 200 only when `ok` is true and 503 otherwise, which
  includes an output in `error` and a low frame rate, not only OBS starting or crashed. The values
  in `outputs` are `off`, `starting`, `live` or `error`.
- **The password file** is read for each new obs-websocket connection, one trailing newline
  ignored. Empty or unreadable: the connection is dropped, never let in without a password.
- **`CTD_OBS_RELAY_URL`, `CTD_OBS_RELAY_TOKEN_FILE` and `CTD_OBS_RELAY_PROFILE`:** with the first
  two the stub acts as the plugin does (since R4; `lib/relay-link.mjs`): it registers as
  `ctd-obs-server`, takes its two outputs from `GET /profiles/{id}/ingest` (a null `srtUrl` leaves
  that output off, with the reason in `/healthz`), composites one feed's `rtspReadUrl` when asked
  (`--input-feed`, a magenta block top left marks the picture), reads the token file again on a
  401 and refuses an address of Relay that is not loopback (exit 78). Without them it never calls
  Relay, and its outputs (an FFmpeg test pattern) go where `CTD_OBS_OUTPUT_LANDSCAPE` and
  `CTD_OBS_OUTPUT_VERTICAL` say, which also win when set.
- **For tests:** `GET /__stub/state` on the web port, straight to it (a request through Relay's
  proxy gets 404), shows what the child was given (`contract`, `relay`, `envNames`, and `link`
  while it uses the built-in connection: names and paths, never a secret) and lets a test crash it or change its health.

## Rules for every pull request

- No real addresses, hostnames, keys, tokens or email addresses. Use `overlay.example.com` and
  RFC 5737 addresses.
- Never publish or forward 1935. obs-websocket and CTD OBS Web are loopback only.
- Do not weaken proxy, identity, auth, CSRF or rate-limit code.
- Never skip or loosen a test to get green.
- Changes to shared API types are additive.
- No version bump and no CHANGELOG entry on `max`; the release does one bump.

## The first test target (CTO, 2026-12-16)

The image and the first test are planned for this machine. No address or name of it goes in any
repository.

| | |
| --- | --- |
| System | Ubuntu 24.04 virtual machine, x86_64, Docker |
| CPU | 8 cores, Xeon E5-2690 class: AVX, **no AVX2** |
| Memory | 15 GiB, no swap |
| GPU | none: software x264 only |

What follows for the lanes:

- **amd64 only** for the `max-*` tag line.
- **Nothing in the image may need AVX2.** No `-march=native`, no `x86-64-v3` base image or
  packages, no AVX2-only build of FFmpeg, x264, CTD OBS, the embedded browser or Mesa. Libraries
  that pick their code path at run time (x264, FFmpeg, llvmpipe) are fine. The image lane (L1)
  proves it by starting each binary on a CPU model without AVX2 in CI, for example under QEMU with
  a Sandy Bridge CPU model; the run on the target is the final check.
- **Defaults sized for 8 cores, to be confirmed by the benchmark lane (L4), not assumed:**
  start from 1280×720 landscape and 720×1280 vertical at 30 fps, x264 `veryfast`, 2 s keyframes.
  1080p30 is an option the benchmark has to earn: on the owner's 32-thread server of the same CPU
  class one 1080p30 `veryfast` encode already measured at about 73 % of what one encoder managed
  (`relay/docs/TRANSCODING.md`), and this machine has a quarter of the threads. The benchmark
  reports CPU, fps and skipped frames for both sizes, with the compositing and one browser source
  running, so the default is a measured one.
- **Memory with no swap:** run the container with a hard limit below the machine's memory and the
  same value for memory plus swap, so a leak ends the container and not the machine. Starting
  point: 10 GiB limit, 2 GiB shared memory. The benchmark records peak memory so the limit can be
  set from a number.
- **The test job** (pull, run with a test data folder, check `/healthz`, run the end-to-end test in
  test mode, report pass or fail) goes from Lester to the CTO for the Mac Runner once
  the Relay Max image (`ghcr.io/itslimitlezz/relay-max:sha-<short>`) builds. It uses its own data folder and ports, test mode only, and no production
  address or key.

## The container, from Lucia (2026-12-16)

- **No capability and no relaxed security option is needed.** CTD OBS's browser source already
  runs without its own sandbox, and the virtual display needs nothing. Keep dropped capabilities
  and no-new-privileges in every deploy file.
- **Shared memory is required:** at least 1 GiB (`shm_size: 1gb`; on TrueNAS "Shared memory size").
  Docker's default of 64 MB is too small for the browser source and OBS.
- **Two launcher paths, one entry point:** `/opt/ctd-obs/ctd-obs-supervised.sh` and
  `/opt/ctd-obs/bin/ctd-obs-server`. Either may be `RELAY_PRO_OBS_CMD` (the name as built; the
  second is its default).
- The stage is named `ctd-obs`; its licence files are in `/usr/share/doc/ctd-obs/`. There is one
  Linux build of CTD OBS, from ctd-obs's own builder.
- arm64 only if the embedded browser exists for it; nobody waits for that.
