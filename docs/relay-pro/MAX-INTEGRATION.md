# Relay Pro Max: the seams every lane shares

For everyone sending pull requests into `max` (and into ctd-live-server-pro). The build contract is
in the hub, `team/plans/RELAY-PRO-MAX.md`. This page fixes the names and rules where two lanes
meet, so the pieces fit when they merge. Lester integrates and keeps this page current. If your
lane already chose differently, say so in your pull request and we settle it there.

## As built on max

- **Merged:** R5, the stand-in CTD OBS (`relay/tools/ctd-obs-stub`), and R1, the supervisor of the
  OBS child (`relay/server/src/studio/obs.ts`), with its post-merge integration review. What they
  provide is written down below as built: "The OBS child's supervisor, as built (R1)" and "The
  stand-in CTD OBS, as merged (R5)". Where R1 chose another name than this page first had, the
  page now has R1's.
- **To come:** R2 (the `/obs/` proxy), R3 (the Live apps' socket to the local OBS), R4 (loopback
  media), R6 (the web UI). Their sections below are still the plan.

## Names

| Thing | Value |
| --- | --- |
| Relay's code for the OBS child | The supervisor (R1), as built: `relay/server/src/studio/obs.ts`, `obs-config.ts`, `obs-health.ts`, beside the `supervisor.ts` it reuses. The parts to come: `relay/server/src/obs-server/` |
| URL prefix | `/obs` (`OBS_PREFIX`) |
| The stand-in CTD OBS | `relay/tools/ctd-obs-stub/` |
| On switch | `RELAY_PRO_OBS=1` (also `on`, `true`, `yes`) forces it on; else the setting. As built the settings key is **`relayPro.obs`** with the value `{ "enabled": true \| false }` (`OBS_SETTINGS_KEY`; this page first said `obsServer.enabled`). Written only by `PUT /api/system/obs` |
| The child's command | As built: **`RELAY_PRO_OBS_CMD`**, by default `/opt/ctd-obs/bin/ctd-obs-server`; run with no arguments and no shell. (This page first said `CTD_OBS_BIN`: Relay does not read that name.) In the image `/opt/ctd-obs/ctd-obs-supervised.sh` is the same entry point |
| The child's ports | 4860 (web, API, `/healthz`) and 4455 (obs-websocket), loopback only. `RELAY_PRO_OBS_WEB_PORT` and `RELAY_PRO_OBS_WS_PORT` move them on a development machine |
| CTD OBS's own data | `$DATA_DIR/obs` (0700) |
| Relay's files for the child | `$DATA_DIR/obs-config/` (0700) |
| obs-websocket password | `$DATA_DIR/obs-config/ws-password` (0600) |
| Identity key | `$DATA_DIR/obs-config/relay-identity.key` (0600). Its own key, never Overlay's |
| Built-in token | `$DATA_DIR/obs-config/relay-internal.token` (0600) |
| Built-in app id | `ctd-obs-server` |
| Built-in token's name | "Relay Pro Max OBS (built in)" |

## Environment Relay gives the child

The contract's variables, plus three agreed with Lucia on 2026-12-16:

- `CTD_OBS_RELAY_URL`: Relay's API on the loopback internal link, `http://127.0.0.1:<port>/api/v1`.
- `CTD_OBS_RELAY_TOKEN_FILE`: the built-in token's file.
- `CTD_OBS_RELAY_PROFILE` (optional): the profile this server's OBS runs.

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
- **Relay's shutdown:** the lives end, the pushes stop, then CTD OBS is told to stop, while the
  rest of Relay closes (`stopServices` in `main.ts`). The Studio is told at the start, as before.
  Relay's forced exit comes after 28 s as ever while CTD OBS is off, and after **58 s** while it is
  switched on. **Every deploy file for an image that runs CTD OBS needs `stop_grace_period: 60s`**
  (the files in this repository still say 30 s; with 30 s Docker ends CTD OBS before it has quit).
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
- `GET /healthz` gains `"obs": "<state>"` and never fails because of it.

As built (`http/routes/system.ts`, `http/routes/health.ts`, `api/v1.ts`; types in `studio/obs.ts`):

- **`GET /api/system/obs`** → `ObsStatus`:
  `{ enabled, forced, setting, state, pid, webPort, wsPort, restarts, lastExit, problem, since, health }`.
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
- A Relay with no OBS service bound (tests, tools) answers 404 on `/api/system/obs*`.

## The `/obs/` proxy

- The prefix is **stripped**, as for `/studio/`: `/obs/x` reaches CTD OBS Web as `/x`, with
  `X-Forwarded-Prefix: /obs`. The page's WebSocket is `/obs/ws`, which the child sees as `/ws`.
- The identity header is `x-relaypro-identity`, the same `v1` format as the Studio's, signed with
  the OBS child's own key. Method and path are bound **as the child receives them** (after the
  prefix is stripped). WebSocket upgrade requests are signed too.
- Every incoming `x-relaypro-*` header and Relay's session cookie are removed first.
- Signed out: a page load goes to `/login?next=/obs/…`; an API call or a WebSocket gets 401.
- Child down: 502 `{ "code": "obs_unavailable" }`.

## OBS control

Order when more than one OBS can be reached: the local one first, when server mode is on and the
child is running; then the uplink; then dial-in. A desktop CTD OBS keeps its uplink (hybrid).
The local dial connects to loopback only, with the password read from the file for each
connection. The password is never logged and never leaves the server.

## Media

- For the built-in token only, every media address Relay hands out is on `127.0.0.1`.
- A feed object may carry an optional `srtReadUrl`: a loopback SRT read address with that feed's
  read credentials. The plugin plays it when present.
- Send stream uses each feed's `srtUrl` on loopback, into the profile's own landscape and vertical
  inputs. Never RTMP. H.264 and AAC, 2 s keyframes.
- The OBS child is never offered its own outputs (the profile's landscape and vertical feeds) as
  inputs.
- Loopback grants nothing by itself: the existing keys and the SRT passphrase still apply.

## The OBS child's supervisor, as built (R1)

`relay/server/src/studio/obs.ts` is the owner of the OBS child's configuration and state. Detail:
[OBS.md](OBS.md). Another part gets the service with `obsOf(services)` (`null` when none is bound)
and uses:

| For | Use |
| --- | --- |
| The `/obs/` proxy (R2) | `obs.config.webPort` (the child on `127.0.0.1`); `obs.identity.headersFor(req, pathAsTheChildReceivesIt)` for `x-relaypro-identity`, signed with the OBS child's own key; `obs.status().enabled` and `.state` for 503 `obs_disabled` and 502 `obs_unavailable`; `OBS_PREFIX` |
| The local OBS link (R3) | `obs.config.wsPort` on `127.0.0.1`; `obs.wsPassword()`, read from the file at each call (`null` before the child first started); `obs.status().state === 'running'` for "the local one first" |
| The built-in token and media (R3, R4) | `obs.addChildEnv((): ObsRelayLinkEnv => …)` for `CTD_OBS_RELAY_URL`, `CTD_OBS_RELAY_TOKEN_FILE`, `CTD_OBS_RELAY_PROFILE`; the same call with an `ObsChildEnv` for any other `CTD_OBS_*`. They reach the child at its next start: call `obs.restart()` after a change that must take effect now. The token's file goes in `obs.config.configDir` |
| The web UI (R6) | `GET /api/system/obs`, `PUT /api/system/obs`, `POST /api/system/obs/start` \| `stop` \| `restart` (above). The setting is `relayPro.obs`, and only Relay writes it: the page calls the `PUT`, it stores nothing of its own |

Files, made before the child's every start and kept across restarts (a file whose content is not
what Relay wrote, an empty one too, is replaced; a mode that was opened up is closed again):

| Path | Mode | What |
| --- | --- | --- |
| `$DATA_DIR/obs/` | 0700 | CTD OBS's own (`CTD_OBS_DATA_DIR`); Relay writes nothing in it |
| `$DATA_DIR/obs-config/` | 0700 | Relay's files for the child (`obs.config.configDir`) |
| `$DATA_DIR/obs-config/ws-password` | 0600 | 32 random bytes as base64url (43 characters) and a newline |
| `$DATA_DIR/obs-config/relay-identity.key` | 0600 | 32 random bytes as 64 hex characters and a newline. Its own key, never the one in `overlay-config/` |

Tests: `relay/server/src/studio/obs*.test.ts`, `supervisor-output.test.ts`,
`relay/server/src/http/routes/system-obs*.test.ts`, `relay/server/src/main-shutdown.test.ts`.
`obs.e2e.test.ts` runs the stand-in below as the real child.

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
  (`X-Forwarded-For`), and `p` is the path with its query after the prefix is stripped.
- **`/healthz`** needs no identity. It answers 200 only when `ok` is true and 503 otherwise, which
  includes an output in `error` and a low frame rate, not only OBS starting or crashed. The values
  in `outputs` are `off`, `starting`, `live` or `error`.
- **The password file** is read for each new obs-websocket connection, one trailing newline
  ignored. Empty or unreadable: the connection is dropped, never let in without a password.
- **`CTD_OBS_RELAY_URL`, `CTD_OBS_RELAY_TOKEN_FILE` and `CTD_OBS_RELAY_PROFILE` are recorded, not
  used.** The stub never calls Relay. Its two outputs (an FFmpeg test pattern) go where
  `CTD_OBS_OUTPUT_LANDSCAPE` and `CTD_OBS_OUTPUT_VERTICAL` say, which a test sets (on the container
  they reach the child with every other `CTD_OBS_*`).
- **For tests:** `GET /__stub/state` on the web port, straight to it (a request through Relay's
  proxy gets 404), shows what the child was given (`contract`, `relay`, `envNames`: names and
  paths, never a secret) and lets a test crash it or change its health.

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
  `:max-sha-*` builds. It uses its own data folder and ports, test mode only, and no production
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
