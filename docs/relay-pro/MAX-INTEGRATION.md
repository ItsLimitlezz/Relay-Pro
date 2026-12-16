# Relay Pro Max: the seams every lane shares

For everyone sending pull requests into `max` (and into ctd-live-server-pro). The build contract is
in the hub, `team/plans/RELAY-PRO-MAX.md`. This page fixes the names and rules where two lanes
meet, so the pieces fit when they merge. Lester integrates and keeps this page current. If your
lane already chose differently, say so in your pull request and we settle it there.

## Names

| Thing | Value |
| --- | --- |
| Relay's code for the OBS child | `relay/server/src/obs-server/` |
| URL prefix | `/obs` |
| The stand-in CTD OBS | `relay/tools/ctd-obs-stub/` |
| On switch | `RELAY_PRO_OBS=1` (also `on`, `true`, `yes`), or the setting `relayPro.obs` → `{ "enabled": true }` (settled with R1's merged code) |
| The child's command | `CTD_OBS_BIN`; in the image `/opt/ctd-obs/ctd-obs-supervised.sh` |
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

## Running the child

- Reuse `studio/supervisor.ts` by importing it. Do not copy it.
- Ready: `GET /healthz` on the web port answers 200.
- Stop: SIGTERM, then SIGKILL after **30 s** (CTD OBS needs up to 30 s to quit cleanly).
- Exit code 78 is a configuration error: no restart.
- Off means inert: no process, no listener, no file written, no changed API answer. `/obs/`
  answers 503 `{ "code": "obs_disabled" }`. Every test that exists today passes untouched.
- A crash, a hang or a flood of log lines from the child never stops or slows Relay, MediaMTX,
  the pushes or the Studio.

## Endpoints

- `GET /api/system/obs` (any signed-in user): the supervisor's state, as `/api/system/studio`
  gives it, plus the child's last `/healthz` report.
- `POST /api/system/obs/start`, `/stop`, `/restart` and `PUT /api/system/obs { enabled }`: admin.
- `GET /healthz` gains `"obs": "<state>"` and never fails because of it.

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

## The stand-in CTD OBS, as merged (R5)

`relay/tools/ctd-obs-stub/` is the child to test against until the CTD OBS stage is in the image.
Its README has the detail; its tests are `cd relay/tools/ctd-obs-stub && npm test` (CI job
"CTD OBS stub"). It holds the other lanes to this page:

- **Run it** as `CTD_OBS_BIN`: `relay/tools/ctd-obs-stub/ctd-obs-stub.mjs` (executable, needs `node`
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
  `/opt/ctd-obs/bin/ctd-obs-server`. Either may be `CTD_OBS_BIN`.
- The stage is named `ctd-obs`; its licence files are in `/usr/share/doc/ctd-obs/`. There is one
  Linux build of CTD OBS, from ctd-obs's own builder.
- arm64 only if the embedded browser exists for it; nobody waits for that.
