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
| Identity page | `GET /` (the browser's `/obs/`) | HTML showing the `x-relaypro-identity` it got and whether it verifies (`#identity-status[data-verified]`, `#identity-name`, `#identity-json`); its links carry the base path (`#link-whoami`, `body[data-base-path]`) |
| | `GET /whoami` | the same as JSON: `{ method, path, basePath, forwardedPrefix, identity: { present, verified, reason, claims } }` |
| | `ANY /echo` | `{ method, path, basePath, forwardedPrefix, headers, body, identity }`: what the proxy forwarded |
| obs-websocket 5 | `ws://127.0.0.1:<CTD_OBS_WS_PORT>` | Hello/Identify with real auth (password from the file), requests, batches, events |
| Outputs (optional) | FFmpeg | a test pattern with a tone: landscape 1280×720, vertical 720×1280, 30 fps, H.264/AAC |
| Control | `/__stub/…` on the web port | push it into states from a test (below) |

**The prefix is stripped.** Relay's proxy forwards `/obs/x` as `/x` with `X-Forwarded-Prefix: /obs`
(`docs/relay-pro/MAX-INTEGRATION.md`), so the stub serves `/`, `/whoami` and `/echo`, and the
identity header's `p` is the path the stub receives (`/whoami?x=1`, not `/obs/whoami?x=1`).
`CTD_OBS_WEB_BASE_PATH` is only what the page puts in front of its own links. A request whose path
still starts with the base path gets `404 { "code": "prefix_not_stripped" }`: the proxy forwarded
it the wrong way.

The identity is checked like Overlay does (HMAC with the secret in `CTD_OBS_IDENTITY_FILE`, in time,
method and path match the request as received, `jti` once only), but the stub **never refuses** a
request for it: it reports `reason` (`bad mac`, `expired`, `names another request`, `replayed`, …).

Output states in `/healthz`: `off` (no URL), `starting`, `live` (FFmpeg is sending), `error` (FFmpeg
exited; it restarts with backoff). `ok` is false when OBS isn't `running`, an output is in `error`,
fps < 20 or cpu ≥ 95.

## Environment (the build contract)

| Variable | Default | |
| --- | --- | --- |
| `CTD_OBS_SUPERVISED` | | `1` under Relay Pro. Without it the stub warns (or exits 2 with `--require-supervised`) |
| `CTD_OBS_DATA_DIR` | none | made if missing; the stub keeps its scenes and program scene here (`ctd-obs-stub-state.json`) |
| `CTD_OBS_WEB_PORT` | `4860` | loopback |
| `CTD_OBS_WEB_BASE_PATH` | `/obs` | the prefix Relay serves the page under and strips; used for the page's links only |
| `CTD_OBS_WS_PORT` | `4455` | loopback |
| `CTD_OBS_WS_PASSWORD_FILE` | none | the obs-websocket password (one trailing newline ignored), read again for each new session. Not set: auth off (a warning). Set but unreadable: exit 2 |
| `CTD_OBS_IDENTITY_FILE` | none | the 64-hex identity secret Relay writes |

Stub-only: `CTD_OBS_OUTPUT_LANDSCAPE`, `CTD_OBS_OUTPUT_VERTICAL` (output URLs: `srt://…` and
`udp://…` as MPEG-TS, `rtmp://…` as FLV), `FFMPEG_PATH`, `CTD_OBS_BIND` (default `127.0.0.1`),
`CTD_OBS_STUB_SCENES`, and the `CTD_OBS_STUB_*` forms of the fault flags (`_START_DELAY_MS`,
`_LISTEN_DELAY_MS`, `_CRASH_AFTER_MS`, `_CRASH_CODE`, `_UNHEALTHY`, `_IGNORE_SIGTERM=1`,
`_PUBLISH_ON_STREAM=1`, `_CONTROL=0`).

Output URLs are never logged (they can carry a passphrase or a stream id).

## Flags

| Flag | |
| --- | --- |
| `--web-port N`, `--ws-port N` | `0` picks free ports; read them from the ready line |
| `--base-path P`, `--data-dir D`, `--password-file F`, `--identity-file F` | override the variables |
| `--landscape-url URL`, `--vertical-url URL`, `--ffmpeg PATH` | outputs |
| `--publish-on-stream` | outputs run only while streaming (`StartStream`/`StopStream`); by default they start when OBS is ready |
| `--scenes A,B,C` | scene names (default `Main,BRB,Ending`) |
| `--start-delay MS` | **slow start**: the web side answers `obs: "starting"` (503) and the WebSocket port is closed for MS |
| `--listen-delay MS` | nothing listens at all for MS |
| `--crash-after MS` | **crash**: exit with `--crash-code` (default 1) MS after ready; sessions drop without a close frame |
| `--unhealthy MODES` | comma list: `crashed` (503, sessions dropped, new ones refused), `no-outputs` (both outputs `error`), `low-fps` (fps 9, skipped frames rising), `high-cpu` (98.5), `hang` (`/healthz` never answers), `starting` (stays starting) |
| `--ignore-sigterm` | a stuck child: ignores SIGTERM (SIGKILL still works) |
| `--require-supervised` | exit 2 unless `CTD_OBS_SUPERVISED=1` |
| `--no-control` | no `/__stub/` API (404) |
| `--quiet` | no log lines |

On SIGTERM/SIGINT it sends `ExitStarted`, closes sessions with 1001, stops FFmpeg and exits 0.
Exit 2: bad configuration (unknown flag, bad mode, unreadable password file, port in use).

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

| Call | |
| --- | --- |
| `GET /__stub/state` | health, program, scenes, stream/record, identified sessions, unhealthy modes |
| `POST /__stub/health` | `{ unhealthy?: [modes], fps?, cpu?, skippedFrames?, outputs?: { landscape?, vertical? } }` (`null` resets a value) |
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
  env: { ...process.env, CTD_OBS_SUPERVISED: '1', CTD_OBS_WS_PASSWORD_FILE: pwFile, CTD_OBS_IDENTITY_FILE: idFile },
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

`lib/identity.mjs` also exports `signIdentity(secret, claims)` to make headers by hand.

## Limits

It fakes OBS's control surface, not OBS: no sources, filters, transitions, audio, profiles or real
recording files. Stats are made up. Run it on loopback only: it has no rate limits and its control
API has no auth.
