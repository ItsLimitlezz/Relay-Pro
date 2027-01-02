# ctd-obs-stub

A stand-in for **CTD OBS in supervised mode** (headless, run by Relay Pro as a child). Relay Pro's
tests use it until the real CTD OBS stage lands: the supervisor (R1), the `/obs/` proxy (R2), the
local OBS link (R3), the media loopback (R4), and ctd-live-server-pro's CI e2e (L2).

It needs only Node ≥ 22 (no npm packages). The test-pattern outputs also need FFmpeg (built with SRT for `srt://`).

```sh
node relay/tools/ctd-obs-stub/ctd-obs-stub.mjs --help
cd relay/tools/ctd-obs-stub && npm test
```

## What it does

| Part | Where | What |
| --- | --- | --- |
| Health | `GET /healthz` | `{ ok, obs: "running"\|"starting"\|"crashed", outputs: { landscape, vertical }, fps, cpu, skippedFrames }`, **200** when `ok`, else **503** |
| CTD OBS Web | `GET /` (the browser's `/obs/`) | the page: who Relay signed in (`#identity-status[data-verified]`, `#identity-name`, `#identity-role`, `#identity-json`), links under the base path (`#link-whoami`, `body[data-base-path]`), and its script `/app.js`, which opens the page WebSocket and shows the result in `#ws-status[data-state]` (`open` when it works) |
| | `GET /whoami` | the same as JSON: `{ method, path, basePath, forwardedPrefix, identity: { present, verified, reason, claims } }` |
| | `GET /ws` (WebSocket; the browser's `/obs/ws`) | the page's socket: sends `{ type: "hello", path, user, obs, program }`, answers a text message with `{ type: "echo", data }`, and sends `{ type: "scene", sceneName }` when the program scene changes |
| | `ANY /echo` | `{ method, path, basePath, forwardedPrefix, headers, body, identity }`: what the proxy forwarded. Never refused |
| obs-websocket 5 | `ws://127.0.0.1:<CTD_OBS_WS_PORT>` | Hello/Identify with real auth (password from the file), requests, batches, events |
| Outputs (optional) | FFmpeg | a test pattern with a tone: landscape 1280×720, vertical 720×1280, 30 fps, H.264/AAC, a keyframe every 2 s, MPEG-TS over SRT to loopback |
| Control | `/__stub/…` on the web port | push it into states from a test (below) |

**The prefix is stripped.** Relay's proxy forwards `/obs/x` as `/x` with `X-Forwarded-Prefix: /obs`
(`docs/relay-pro/MAX-INTEGRATION.md`), so the stub serves `/`, `/whoami` and `/echo`, and the
identity header's `p` is the path the stub receives (`/whoami?x=1`, not `/obs/whoami?x=1`).
`CTD_OBS_WEB_BASE_PATH` is only what the page puts in front of its own links. A request whose path
still starts with the base path gets `404 { "code": "prefix_not_stripped" }`: the proxy forwarded
it the wrong way.

**The identity is required**, as in CTD OBS's supervised mode (its own login is off; it trusts only
Relay's signed header). Everything but `/healthz`, `/echo` and the control API answers
`401 { "error": "unauthorized", "code": "identity_required" | "identity_invalid", "reason" }`
without a valid `x-relaypro-identity`, the WebSocket upgrade at `/ws` included (the 401 is the
answer to the upgrade request). The header is checked exactly as Overlay checks its own
(`overlay/src/auth/relay-identity.js`, `docs/relay-pro/SIGN-IN.md`), with the secret in
`CTD_OBS_IDENTITY_FILE`, and `reason` uses Overlay's names:

| `reason` | |
| --- | --- |
| `malformed` | not `v1.<payload>.<mac>`, longer than 4096, or claims that are not well formed (`uid`, `name`, `role` `admin`\|`operator`, `owner` only with `admin`, `sid`, `iat`, `exp`, `jti`, `m`, `p`) |
| `not-from-relay` | the peer is not loopback, or the request carries no forwarding header (`X-Forwarded-For` …): not from a proxy |
| `signature` | the MAC is wrong. The secret is read again at most every 5 s when a MAC doesn't match |
| `no-secret` | `CTD_OBS_IDENTITY_FILE` is not set, unreadable or not 64 hex characters |
| `bad-time` | issued in the future (5 s of skew allowed), `exp` not after `iat`, or valid for more than 60 s |
| `expired` | |
| `another-request` | `m` and `p` are not this request's method and path with its query, **as the stub received them** |
| `replayed` | its `jti` was seen before |

`/echo` reports the same (`identity: { present, verified, reason, claims }`, `claims` decoded even
when they did not verify) and answers 200 either way, so a proxy test can see what was forwarded.
A header `/echo` has seen is spent like any other.

Output states in `/healthz`: `off` (no URL), `starting`, `live` (FFmpeg is sending), `error` (FFmpeg
exited; it restarts with backoff). `ok` is false when OBS isn't `running`, an output is in `error`,
fps < 20 or cpu ≥ 95.

## Environment (the build contract)

| Variable | Default | |
| --- | --- | --- |
| `CTD_OBS_SUPERVISED` | | `1` under Relay Pro: then `CTD_OBS_DATA_DIR`, `CTD_OBS_WS_PASSWORD_FILE` and `CTD_OBS_IDENTITY_FILE` must be set and usable, else exit 78. Without it the stub warns and runs with what it has (or exits 78 with `--require-supervised`) |
| `CTD_OBS_DATA_DIR` | none | made if missing (0700); the stub keeps its scenes and program scene here (`ctd-obs-stub-state.json`) |
| `CTD_OBS_WEB_PORT` | `4860` | loopback |
| `CTD_OBS_WEB_BASE_PATH` | `/obs` | the prefix Relay serves the page under and strips; used for the page's links only |
| `CTD_OBS_WS_PORT` | `4455` | loopback |
| `CTD_OBS_WS_PASSWORD_FILE` | none | the obs-websocket password (one trailing newline ignored), read again for each new connection: a session is held to what the file said when it connected. Unreadable or empty at start: exit 78; later: new connections are dropped, never let in without a password. Not set, by hand only: auth off (a warning) |
| `CTD_OBS_IDENTITY_FILE` | none | the 64-hex identity secret Relay writes. Supervised: missing, unreadable or malformed is exit 78 |

**The built-in connection** (`CTD_OBS_RELAY_URL`, `CTD_OBS_RELAY_TOKEN_FILE`,
`CTD_OBS_RELAY_PROFILE`; `docs/relay-pro/MAX-INTEGRATION.md` → "For Lucia: the built-in connection
as built"). `/__stub/state` always shows what was given under `relay` (`token` is `readable`,
`unreadable` or `unset`). With **both** the address and the token file, the stub acts as the CTD
OBS plugin does (`lib/relay-link.mjs`); with either missing it never calls Relay:

- `CTD_OBS_RELAY_URL` must be plain `http://` to a loopback host. Anything else is exit 78: the
  token would be sent wherever it points.
- It reads the token from the file, registers as `ctd-obs-server` (`PUT /apps/ctd-obs-server`) and
  keeps that alive. When Relay answers 401 it reads the file again, after 1, 2, 4, 8 and 16 s and
  then every 30 s; a new token in the file is used at once. The token is never printed and is in
  no state the stub reports.
- Its two outputs come from `GET /profiles/{id}/ingest`: `feeds[].srtUrl`, which must be `srt://`
  to loopback. A null `srtUrl` leaves that output `off`, with Relay's `srtUrlReason` in `/healthz`
  under `relay.outputs.<name>.reason`. An address set by hand (`CTD_OBS_OUTPUT_*`) still wins.
- With `--input-feed <name | slot | first>` (`CTD_OBS_STUB_INPUT_FEED`) it reads that feed's
  `rtspReadUrl` from `GET /profiles/{id}/guest-feeds` (must be `rtsp://` from loopback, the feed
  online) and composites it into both outputs: scaled into the canvas, with a solid magenta block
  in the top left corner (an eighth of the canvas each way) so a test can see the picture went
  through it. Without an input it sends the test pattern.
- It asks Relay again every 5 s (`--relay-poll`, `CTD_OBS_STUB_RELAY_POLL_MS`) and follows what
  changed: an output marked or unmarked, a new address, the feed online or gone.
- `/healthz` gains `relay` (`connected`, `registered`, `profile`, `problem`, `outputs`, `input`)
  and `/__stub/state` the same under `link`, only while the connection is configured. Neither
  holds an address, a key or the token.

Both listeners are on `127.0.0.1` and nowhere else. `CTD_OBS_BIND` may name another loopback
address (`::1`); anything else is exit 78, so a variable set on the container can never put CTD
OBS's ports on the network.

Stub-only: `CTD_OBS_OUTPUT_LANDSCAPE`, `CTD_OBS_OUTPUT_VERTICAL` (where the two outputs go, when
not asked of Relay), `FFMPEG_PATH`, `CTD_OBS_STUB_SCENES`, `CTD_OBS_STUB_INPUT_FEED`,
`CTD_OBS_STUB_RELAY_POLL_MS`, and the `CTD_OBS_STUB_*` forms of the fault flags
(`_START_DELAY_MS`, `_LISTEN_DELAY_MS`, `_CRASH_AFTER_MS`, `_CRASH_CODE`, `_UNHEALTHY`,
`_IGNORE_SIGTERM=1`, `_PUBLISH_ON_STREAM=1`, `_CONTROL=0`). Relay passes every `CTD_OBS_*` set on
the container on to the child, so these can be set there for an end-to-end test.

**Outputs** follow the rules for CTD OBS's own (`docs/relay-pro/MAX-INTEGRATION.md`, Media): an
output address is `srt://` to a loopback host (the feed's `srtUrl`, with its stream id and
passphrase), or `udp://` to loopback for a plain test receiver. `rtmp://`, `rtsp://` and any host
that is not this machine are a configuration error (exit 78). The address is never logged, and no
error message repeats it. Set it in the variable, not with the `--landscape-url` flag, when it
carries a key: a flag is in the process list. FFmpeg itself gets the address as an argument, as
Relay's own pushes do. When the stub stops (SIGTERM) it waits for FFmpeg to exit first; when it
crashes it kills FFmpeg at once: a stopped or dead OBS sends nothing more.

## Flags

| Flag | |
| --- | --- |
| `--web-port N`, `--ws-port N` | `0` picks free ports; read them from the ready line |
| `--base-path P`, `--data-dir D`, `--password-file F`, `--identity-file F` | override the variables |
| `--landscape-url URL`, `--vertical-url URL`, `--ffmpeg PATH` | outputs (prefer the variables for an address with a key in it) |
| `--publish-on-stream` | outputs run only while streaming (`StartStream`/`StopStream`); by default they start when OBS is ready |
| `--input-feed NAME` | with the built-in connection: composite this feed of Relay's (its name, its slot, or `first`) into both outputs, with the magenta marker |
| `--relay-poll MS` | how often Relay is asked again for outputs and feeds (default 5000) |
| `--no-gpu` (`CTD_OBS_STUB_NO_GPU=1`) | a server without a graphics card, as a fresh CTD OBS is there: `/healthz` says `renderer: "software"`, `rendererName` and `verticalCanvas: false`, `outputs.vertical` stays `off`, and nothing is ever sent to the vertical input (Relay makes it from landscape) |
| `--scenes A,B,C` | scene names (default `Main,BRB,Ending`) |
| `--start-delay MS` | **slow start**: the web side answers `obs: "starting"` (503) and the WebSocket port is closed for MS |
| `--listen-delay MS` | nothing listens at all for MS |
| `--crash-after MS` | **crash**: exit with `--crash-code` (default 1) MS after ready; sessions drop without a close frame |
| `--unhealthy MODES` | comma list: `crashed` (503, sessions dropped, new ones refused), `no-outputs` (both outputs `error`), `low-fps` (fps 9, skipped frames rising), `high-cpu` (98.5), `hang` (`/healthz` never answers), `starting` (stays starting) |
| `--ignore-sigterm` | a stuck child: ignores SIGTERM (SIGKILL still works) |
| `--require-supervised` | exit 78 unless `CTD_OBS_SUPERVISED=1` |
| `--no-control` | no `/__stub/` API (404) |
| `--quiet` | no log lines |

On SIGTERM/SIGINT it sends `ExitStarted`, closes sessions with 1001, waits for FFmpeg to exit
(SIGKILL after 2 s) and exits 0: well inside the 30 s Relay gives CTD OBS to stop.

| Exit code | |
| --- | --- |
| `0` | stopped by SIGTERM or SIGINT |
| `78` | a configuration error (the contract's `EX_CONFIG`; Relay's supervisor does not restart on it): an unknown flag or mode, a bad port, a variable the supervised mode needs that is missing, an unreadable password file or identity secret, a data directory that can't be made, a non-loopback `CTD_OBS_BIND` |
| `1` | a port could not be listened on (still taken, say): a restart may fix it |
| `--crash-code` | a simulated crash (default 1) |

Once it is ready it prints one JSON line on stdout (other lines start with `[ctd-obs-stub]`):

```json
{"ctdObsStub":"ready","webPort":4860,"wsPort":4455,"pid":1234}
```

## obs-websocket

rpcVersion 1, subprotocol `obswebsocket.json` (msgpack is refused), `obsWebSocketVersion` 5.5.4.
Close codes as obs-websocket: 4002 bad JSON, 4003 missing field, 4007 not identified, 4008 already
identified, 4009 authentication failed, 4010 unsupported rpcVersion, 4006 unknown op. `Reidentify`
and `eventSubscriptions` work (default All).

Requests: `GetVersion`, `GetStats`, `GetSceneList`, `GetCurrentProgramScene`,
`SetCurrentProgramScene` (by name or uuid), `GetCurrentPreviewScene` (506, no studio mode),
`GetStudioModeEnabled`, `CreateScene`, `RemoveScene`, `GetSceneItemList` (empty), `GetInputList`
(empty), `GetSourceScreenshot` (a 1×1 PNG), `GetOutputList` (landscape, vertical), `GetStreamStatus`,
`StartStream`, `StopStream`, `ToggleStream`, `GetRecordStatus`, `StartRecord`, `StopRecord`,
`ToggleRecord`, `BroadcastCustomEvent`, `CallVendorRequest`, `Sleep`. Anything else: 204. While OBS
isn't running (`starting`, `crashed`): 207 NotReady.

Events: `CurrentProgramSceneChanged`, `SceneCreated`, `SceneRemoved`, `SceneListChanged`,
`StreamStateChanged` (STARTING then STARTED, STOPPING then STOPPED), `RecordStateChanged`,
`CustomEvent`, `VendorEvent`, `ExitStarted`.

**Vendor requests.** No CTD vendor contract is written down in Relay Pro yet, so:
- vendor `ctd-obs`: `GetHealth` (the `/healthz` body), `Ping`;
- any other vendor/request: an echo, `responseData: { echo: true, vendorName, requestType, requestData }`,
  and it is logged for `GET /__stub/vendor-log`. Swap in the real ones when CTD OBS publishes them.

## Control API (tests only, loopback)

Straight to the web port only. A request that came through a proxy (it carries a forwarding header,
`X-Forwarded-Prefix` or an identity header) gets 404, so `/obs/__stub/…` through Relay does nothing.

| Call | |
| --- | --- |
| `GET /__stub/state` | health, program, scenes, stream/record, identified obs-websocket sessions, open page sockets, unhealthy modes, `publishers: [{ name, state, pid, restarts }]`, `listening: { host, webPort, wsPort }`, and what Relay gave the child: `contract: { supervised, dataDir, basePath, passwordFile, identityFile }`, `relay: { url, tokenFile, token, profile }`, `envNames` (the names of its whole environment, for the supervisor's allow-list test; never a value) |
| `POST /__stub/health` | `{ unhealthy?: [modes], fps?, cpu?, skippedFrames?, outputs?: { landscape?, vertical? }, renderer?, verticalCanvas?, fpsTarget?, renderTimeMs?, renderLagged?, encodeLagged?, memoryMb?, record? }` (`null` resets a value). From `renderer` on, the fields change what `/healthz` reports only: no output is started or stopped, nothing is recorded |
| `POST /__stub/log` | `{ lines: [text] }`: what `GET /api/logs?tail=N` answers from now on (text/plain, one line each; needs Relay's signed identity like the page; `503` while OBS isn't running). The real CTD OBS masks its log; the stand-in sends the lines as they are |
| `POST /__stub/video` | `{ encoderMode?: "simple" \| "advanced", recordingSettings?: boolean, failReads?: number }`: how the encoder is set up in what `GET /api/video` answers; `recordingSettings: false` is an engine from before it had a `recording` group; `failReads: N` answers the next N `GET /api/video` with `500`. The `recording` group (`format`, `quality`, with labelled choices) needs only no recording running (`409`, "Stop the recording to change its format or quality."), and a change to the picture or the encoder is refused while one runs. `GET`/`PUT /api/video` (Settings › Video; needs Relay's signed identity) follow the real server's rules: values checked first (`400`), a change that needs the show stopped is refused (`409 {error, group, groups}`, words to show as they are), `PUT` is for an admin (`403`), the vertical switch needs no stop and changes what `/healthz` reports. Held in memory |
| (not a control call) `POST /api/record` | `{ action: "start" \| "stop" \| "pause" \| "resume" }` (Record on Relay Max's dashboard; needs Relay's signed identity): `200 {ok, record}`, `409 {error}` when OBS says no (already recording, not recording, nothing to pause), `503` while OBS isn't running. `/healthz` reports `record: {active, paused, timecode, lastFile?}` from it; `lastFile` is a name, never a folder |
| (not a control call) `GET`/`PUT /api/ndi` | the engine's NDI (Relay Max, Settings › Video › NDI; needs Relay's signed identity): `GET` answers `{available: true, status, filters}` from an in-memory state (mode `off` to start, up to 8 senders). `PUT` takes any of `{mode: "off" \| "send", program, vertical, paused, setup}` (at least one key, `400 {error}` otherwise; an admin only, `403` otherwise), applies it and answers the new state, with a `message` after `setup`. `503` while OBS isn't running. Held in memory |
| `POST /__stub/recording` | `{ name, size?, duration?, ageMs?, pattern? }` makes a file in `<data dir>/recordings` (sparse, so a size of gigabytes costs no disk; `pattern: true` writes bytes that say their own offset; `ageMs` old, 60 s unless given, so it does not count as still being written). `{ freeBytes: n \| null }` sets what the list says is free. `GET /api/recordings`, `GET` and `DELETE /api/recordings/<name>` (the Recordings page; need Relay's signed identity) follow the real server's: by name only, single byte ranges (`206`/`416`), `409` for a file still being written (the newest while recording, or written in the last 5 s), `DELETE` for an admin. Stopping a recording writes its file there |
| `POST /__stub/record` | `{ noWrite?: boolean, noStop?: boolean, bytes?: boolean }`: the recording's faults, as the real engine showed them once (why is not known). `noWrite`: a recording started from now on says it records, makes a 0-byte file and never writes to it, and its running time (and `bytes`) stand still; set back to `false`, a frozen one runs on. `noStop`: a stop is taken (`200`) and the recording goes on. `bytes: true` adds `record.bytes` (what it has written so far) to `/healthz` and `/api/record`, as an engine that reports it does; without it the report is `{active, paused, timecode, lastFile?}` |
| `POST /__stub/crash` | `{ code? }`: exit now (202 first) |
| `POST /__stub/scene` | `{ sceneName }`: change scene as if from OBS's UI (emits the event) |
| `POST /__stub/event` | `{ eventType, eventIntent?, eventData? }`: send any event |
| `POST /__stub/vendor-event` | `{ vendorName, eventType, eventData? }`: send a `VendorEvent` |
| `GET /__stub/vendor-log` | the last 100 `CallVendorRequest`s |

## From tests

```js
import { spawn } from 'node:child_process';
// As the supervisor runs it: spawn, wait for the ready line.
const child = spawn(process.execPath, ['relay/tools/ctd-obs-stub/ctd-obs-stub.mjs', '--web-port', '0', '--ws-port', '0'], {
  // Supervised, so all three are required (exit 78 without them); test/helpers.mjs supervisedEnv() makes a set.
  env: { PATH: process.env.PATH, CTD_OBS_SUPERVISED: '1', CTD_OBS_DATA_DIR: dataDir, CTD_OBS_WS_PASSWORD_FILE: pwFile, CTD_OBS_IDENTITY_FILE: idFile },
});

// Or in-process:
import { startStub, parseConfig } from './relay/tools/ctd-obs-stub/lib/stub.mjs';
const stub = await startStub(parseConfig(env, ['--web-port', '0', '--ws-port', '0', '--quiet']));
await stub.ready; // stub.webPort, stub.wsPort, stub.health(), stub.obs, await stub.stop()

// A small obs-websocket client (global WebSocket):
import { connectObs } from './relay/tools/ctd-obs-stub/client.mjs';
const obs = await connectObs(`ws://127.0.0.1:${stub.wsPort}`, { password });
await obs.request('SetCurrentProgramScene', { sceneName: 'BRB' });
await obs.nextEvent('CurrentProgramSceneChanged');
```

`lib/identity.mjs` exports `signIdentity(secret, claims)` to make headers by hand (send
`X-Forwarded-For` with them, as Relay's proxy does) and `createIdentityVerifier({ file })`.

## Limits

If the stub itself is killed with SIGKILL (a supervisor's last resort, `--ignore-sigterm`), its
FFmpeg processes are left running until their output fails: the real CTD OBS encodes in its own
process and has no such leftovers. A test that kills a publishing stub should check for them.

It fakes OBS's control surface, not OBS: no sources, filters, transitions, audio, profiles or real
recording files. Stats are made up. Run it on loopback only: it has no rate limits and its control
API has no auth.
