# CTD OBS inside Relay Pro (Relay Pro Max)

In Relay Pro Max, **CTD OBS** runs headless inside the one image, as a child process of CTD Relay,
the way Relay already runs CTD Overlay (the Studio: [STUDIO.md](STUDIO.md)). Code:
`relay/server/src/studio/obs.ts` (the service), `obs-config.ts` (settings, environment, files),
`obs-health.ts` (its `/healthz`), on the same supervisor as Overlay (`supervisor.ts`).

This page covers the supervisor (R1). The `/obs/` proxy, the local OBS link, the media loopback and
the dashboard are their own parts and link here.

## On and off

- **Off by default.** It runs when `RELAY_PRO_OBS=1` is set or the Settings toggle is on.
- The toggle is saved in Relay's settings (`relayPro.obs` → `{ "enabled": true }`), so it stays
  set across restarts. Switching it takes effect at once: on starts CTD OBS, off stops it (SIGTERM,
  then SIGKILL after 10 s). Relay does not restart.
- `RELAY_PRO_OBS=1` (or `on`, `true`, `yes`) **forces it on**. The toggle is still saved but
  can't turn it off, and the status shows `forced: true`. Empty, `0`, `off`, `false` or `no` leave it
  to the toggle. Any other value counts as a problem (see below).

## How it runs

- Once Relay is listening, if CTD OBS is on, Relay runs `RELAY_PRO_OBS_CMD`, which defaults to
  `/opt/ctd-obs/bin/ctd-obs-server`, the path the combined image uses. There is no shell and no
  arguments. If the path doesn't exist, CTD OBS stays **stopped** and `problem` says why. Nothing is
  spawned and Relay carries on.
- Before every start, Relay:
  - makes `$DATA_DIR/obs` and `$DATA_DIR/obs-config` (0700);
  - writes the obs-websocket password (32 random bytes, base64url) to
    `$DATA_DIR/obs-config/ws-password` (0600) if it isn't there, and keeps it;
  - writes the identity secret (32 random bytes, hex) to `$DATA_DIR/obs-config/relay-identity.key`
    (0600) if it isn't there, and keeps it. This is the same scheme as the Studio's signed identity
    header (`studio/identity.ts`, [SIGN-IN.md](SIGN-IN.md)).
  - To rotate either one, delete the file and switch CTD OBS off and on.
- CTD OBS is **starting** until `GET http://127.0.0.1:<web port>/healthz` answers 200, then
  **running**. If it exits, Relay starts it again after 1 s, then 2, 4, 8 and 16 s, and 30 s at most
  (**restarting**). A run that lasted a minute resets the count. Exit code 78 (a configuration
  error) **stops** it; switching CTD OBS off and on tries again.
- Its log lines go into Relay's log under `mod: "obs"`. JSON lines (`{ level, msg, component,
  context }`) keep their level; other lines are logged as text, with stderr as a warning.
- When Relay shuts down it sends SIGTERM, then SIGKILL after 10 s, beside the Studio. It never holds
  up the end of a stream.
- **CTD OBS never affects restreams.** Nothing on the go-live path waits on it. Its crash, a missing
  program or a bad setting is only a state on the status. Relay's `/healthz` stays `ok`, so the
  container is never restarted for it.

## The environment CTD OBS gets

| Variable | Value |
| --- | --- |
| `CTD_OBS_SUPERVISED` | `1` |
| `CTD_OBS_DATA_DIR` | `$DATA_DIR/obs` (0700) |
| `CTD_OBS_WEB_PORT` | `4860`: web UI, API and `/healthz`; loopback only |
| `CTD_OBS_WEB_BASE_PATH` | `/obs` (Relay serves the UI there) |
| `CTD_OBS_WS_PORT` | `4455`: obs-websocket; loopback only |
| `CTD_OBS_WS_PASSWORD_FILE` | `$DATA_DIR/obs-config/ws-password` (0600) |
| `CTD_OBS_IDENTITY_FILE` | `$DATA_DIR/obs-config/relay-identity.key` (0600) |
| `CTD_OBS_LOG_LEVEL` | from Relay's `LOG_LEVEL`, unless set |
| other `CTD_OBS_*` | passed on from Relay's environment as they are |

Relay always sets the first seven itself; an operator's value never replaces them. Apart from
these, CTD OBS gets only what the OS needs (`PATH`, `HOME`, `TZ`, locale and the like). Relay's
own secrets stay with Relay. Other parts add variables, read at every start, with
`obs.addChildEnv()`: for example, the media loopback's feed and return addresses.

CTD OBS must listen on loopback (`127.0.0.1`) only when `CTD_OBS_SUPERVISED=1`. Neither port is
published by the image or the compose files, and no new port is forwarded.

## Settings (Relay's environment)

| Variable | Default | What |
| --- | --- | --- |
| `RELAY_PRO_OBS` | (empty: the toggle decides) | `1` forces CTD OBS on |
| `RELAY_PRO_OBS_CMD` | `/opt/ctd-obs/bin/ctd-obs-server` | The program Relay runs (a bare name is looked up on `PATH`) |
| `RELAY_PRO_OBS_WEB_PORT` | `4860` | Only for development machines where 4860 is taken |
| `RELAY_PRO_OBS_WS_PORT` | `4455` | Only for development machines where 4455 is taken (e.g. a desktop OBS) |

If one of these values is bad, CTD OBS stays off (**stopped** while it should be on) and `problem`
says what to fix. Relay itself always starts.

## Status

`GET /api/system/obs` (any signed-in user):

```json
{
  "enabled": true, "forced": false, "setting": true,
  "state": "running", "pid": 4242, "webPort": 4860, "wsPort": 4455,
  "restarts": 0, "lastExit": null, "problem": null, "since": "2026-12-16T12:00:00.000Z",
  "health": {
    "ok": true, "obs": "running",
    "outputs": { "landscape": "active", "vertical": "active" },
    "fps": 60, "cpu": 12.5, "skippedFrames": 0,
    "at": "2026-12-16T12:00:05.000Z"
  }
}
```

- `state` is one of `starting`, `running`, `restarting`, `stopped` (on, but it can't run: see
  `problem`) or `disabled` (off).
- `health` comes from CTD OBS's `/healthz`, read every 5 s while it runs. It is `null` while it
  isn't running or didn't answer. Only the contract's fields are kept, and each one is type-checked:
  - `obs` is `running`, `starting` or `crashed`; OBS itself can crash while CTD OBS's web server
    still answers;
  - each output is a state word or `true`/`false`, as CTD OBS reports it.

`PUT /api/system/obs` `{ "enabled": true | false }` (admins, with CSRF) is the Settings toggle. It
saves the setting, applies it, and answers with the status above. A change is audited
(`obs.settings`).

`POST /api/system/obs/restart` (admins, with CSRF) stops CTD OBS and starts it again. It answers
`409 obs_disabled` while CTD OBS is off, counts as one restart, and is audited (`obs.restart`).

`profileId` in the status is the profile whose landscape and vertical inputs CTD OBS sends to:
`CTD_OBS_RELAY_PROFILE`, else the default profile.

**Auto go-live is off by default once CTD OBS feeds a profile.** CTD OBS sends all the time, so
auto go-live would go live the moment it starts. Switching CTD OBS on in Settings (`PUT` from off to
on) turns auto go-live off for that profile, audited as `session.auto`. The operator presses Go live,
and may turn auto go-live back on deliberately on the dashboard: saving the switch again doesn't
undo that. The dashboard card and Settings show the profile's auto go-live with this explanation,
and warn while it is on. With `RELAY_PRO_OBS=1` and no switch change, nothing is turned off; the
warning shows instead.

## In the web UI (R6)

- Settings → OBS → **CTD OBS on this server**: the switch (disabled with a note under
  `RELAY_PRO_OBS=1`), the state, Restart, Open CTD OBS. Turning it off while an output is sending
  asks first, naming what stops. Hidden when this server has no CTD OBS (`404`).
- Dashboard: a card while CTD OBS is on: state, fps, CPU, skipped frames, restarts, each output
  and the profile input it feeds, auto go-live, Open CTD OBS (`/obs/`), Restart for admins.
- Navigation: a **CTD OBS** item (a full page load to `/obs/`) while CTD OBS is on.

`GET /api/v1/status` (`status:read`) gains `obs` (additive, the same for every profile):
`{ enabled, state, since, restarts, problem, health }`. That is the status without the pid or
ports. Relay's `/healthz` adds `"obs": "<state>"`.

## For the other parts

The service is `obsOf(services)` (`studio/obs.ts`):

- `identity.headersFor(req, path)`: the signed identity header for the `/obs/` proxy, with
  `config.webPort` as its target.
- `wsPassword()` and `config.wsPort`: for the local OBS link to obs-websocket. `wsPassword()` is
  `null` until CTD OBS first started.
- `addChildEnv(fn)`: more environment for CTD OBS (the media loopback's addresses).
- `status()` / `apiStatus()`: for the dashboard.

## Tests

- `relay/server/src/studio/obs.test.ts`:
  - with a fake child process: on/off, the environment, file modes, the toggle, restarts, exit 78,
    a missing program, shutdown, health;
  - with a real stand-in child (`fixtures/fake-ctd-obs.mjs`) and its real `/healthz`.
- `relay/server/src/http/routes/system-obs.test.ts`: `GET`/`PUT /api/system/obs`, `/healthz`, and
  `GET /api/v1/status` → `obs`.
