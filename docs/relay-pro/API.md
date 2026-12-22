# Relay Pro's API: a practical guide

For a Stream Deck button, a chat bot or a script. One address and one token reach the whole of
Relay Pro: the stream (is it live, viewers, chat) and the Studio (overlays, shows, state).

This page is the short way in. Every route and field is in the two references:
[`relay/docs/API.md`](../../relay/docs/API.md) (the stream; §22 is the Studio's part) and
[`overlay/docs/standard/03-api.md`](../../overlay/docs/standard/03-api.md) (the Studio's routes).

Every example here was run against a test server, and the answers are what it sent, shortened
(`…`). That server sent its stream to a custom RTMP server, so the platform reads `custom`; on
yours it reads `twitch`, `youtube` and so on.

## 1. The address

| From | Address |
| --- | --- |
| The same network | `http://192.0.2.10:30080/api/v1` (plain HTTP; only answers on the local network) |
| Anywhere | `https://relay.example.com/api/v1` |

**Settings → API** in Relay shows both for your server. Details, and what to do with a
self-signed certificate: [`relay/docs/API.md` §1](../../relay/docs/API.md#1-where-to-connect).

Everything about the Studio is under `/api/v1/studio/`.

## 2. The token

In Relay: **Settings → API → New token**. Give it a name, leave **Profile** on *Every profile*,
tick what it may do, and copy the token. It is shown once and looks like `ctd_pat_3fK9wQ1v…`.

| You want to | Tick |
| --- | --- |
| See if the stream is live, and the viewers | Read status (`status:read`) |
| Read chat and alerts | Read chat (`chat:read`) |
| Read overlays, shows and the Studio's events | Read overlays and shows (`studio:read`) |
| Start a show, change a scene, a setting or a state value | Run shows and overlays (`studio:write`) |
| Install templates, upload media, change connections | Set up the Studio (`studio:admin`) |

- Each Studio permission includes the ones above it in the table.
- The three Studio permissions need a token for *Every profile*. An app that connects by pairing
  never gets them.
- Make one token per app, with only what it needs. Revoke it in the same place; it stops working
  at once.
- No token can start or stop the stream, or change its title.

Send the token with every request:

```http
Authorization: Bearer ctd_pat_3fK9wQ1v…
```

## 3. Before the examples

For curl:

```bash
export RELAY=https://relay.example.com/api/v1
export CTD_TOKEN=ctd_pat_3fK9wQ1v…
```

For Node (22 or newer, no packages), save this as `relay.mjs`. The Node examples import it.

```js
// relay.mjs: one helper for every call
const RELAY = process.env.RELAY;       // https://relay.example.com/api/v1
const TOKEN = process.env.CTD_TOKEN;   // ctd_pat_…

export async function api(method, path, body) {
  const res = await fetch(RELAY + path, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const answer = res.status === 204 ? null : await res.json();
  if (!res.ok) throw Object.assign(new Error(`${res.status} ${answer.detail}`), { status: res.status, problem: answer });
  return answer;
}

// An event stream: calls onEvent(type, data, envelope) for each event, and reconnects by itself.
export async function listen(path, onEvent) {
  let last = null;
  for (;;) {
    try {
      const res = await fetch(RELAY + path, {
        headers: { authorization: `Bearer ${TOKEN}`, ...(last ? { 'last-event-id': last } : {}) },
      });
      if (!res.ok) throw new Error(`${res.status} ${(await res.json()).detail}`);
      let buf = '';
      for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
        buf += chunk;
        let end;
        while ((end = buf.indexOf('\n\n')) >= 0) {
          const frame = buf.slice(0, end);
          buf = buf.slice(end + 2);
          const data = frame.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n');
          if (!data) continue; // a heartbeat
          const env = JSON.parse(data);
          last = env.id;
          onEvent(env.type, env.data, env);
        }
      }
    } catch (err) {
      console.error(err.message);
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
}
```

## 4. Examples

### Is the stream live, and how many viewers?

Needs `status:read`.

```bash
curl -H "Authorization: Bearer $CTD_TOKEN" $RELAY/status
```

```json
{
  "session": { "status": "live", "startedAt": "2026-12-22T19:47:50.514Z", "title": "Friday Night Live",
               "testMode": false, "autoGoLive": true, "viewers": 189 },
  "feeds": [ { "feed": "landscape", "online": true, "bitrateKbps": 3105, … }, … ],
  "destinations": [
    { "id": "f890193b-…", "name": "Main channel", "platform": "custom", "feed": "landscape",
      "phase": "live", "live": true, "down": false, "viewers": 128, … },
    { "id": "1bd0ffe1-…", "name": "Vertical channel", "platform": "custom", "feed": "vertical",
      "phase": "live", "live": true, "down": false, "viewers": 61, … }
  ],
  "platforms": [ { "platform": "custom", "live": true, "title": "Friday Night Live", "viewers": 189, … } ],
  "issues": []
}
```

- `session.status` is `live` or `offline`. `session.viewers` is the total over every platform.
- A count is `null` when it isn't known (not live, or the platform doesn't say). It is never `0`
  for "unknown".
- `destinations[].down: true` is the one to show in red.

```js
import { api } from './relay.mjs';

const { session, platforms } = await api('GET', '/status');
console.log(session.status === 'live' ? `Live: "${session.title}", ${session.viewers ?? '?'} watching` : 'Offline');
for (const p of platforms) console.log(` ${p.platform}: ${p.live ? 'live' : 'off'}, ${p.viewers ?? '?'} viewers`);
```

```
Live: "Friday Night Live", 189 watching
 custom: live, 189 viewers
```

Polling every 2 seconds is fine. Or listen to `stream.status` on the event stream below.

### Read chat live

Needs `chat:read`. `GET /events` is an event stream (Server-Sent Events): it stays open and sends
each message as it arrives.

```bash
curl -N -H "Authorization: Bearer $CTD_TOKEN" "$RELAY/events?types=chat.*"
```

```
retry: 3000

id: 01MAFMQWS21D4SVBQB36PD1DMX
event: chat.message
data: {"id":"01MAFMQWS21D4SVBQB36PD1DMX","type":"chat.message","ts":1797968884514,"src":{"connector":"ctd-multi-stream","connection":"f890193b-…","platform":"custom","profile":"default"},"data":{"id":"custom:PZpVo8NW…","platform":"custom","channel":"Main channel","user":{"id":"custom:nightowl_dj","name":"nightowl_dj","color":null,"badges":[],"roles":[]},"text":"evening everyone","kind":"message",…}}

id: 01MAFMQXS27GQXX2JDMDZGNKZD
event: chat.message
data: {"id":"01MAFMQXS27GQXX2JDMDZGNKZD","type":"chat.message",…,"data":{…,"user":{…,"name":"velvet_static",…},"text":"what track is this?",…}}
```

```js
import { listen } from './relay.mjs';

listen('/events?types=chat.message', (type, msg) => {
  console.log(`[${msg.platform}] ${msg.user.name}: ${msg.text}`);
});
```

```
[custom] nightowl_dj: the new camera looks great
[custom] moonbase_mia: here comes the drop
```

- `types` picks what you get: `chat.*`, `alert.*` (subs, gifts, raids), `stream.status`,
  `destination.down`… Leave it out for everything the token may read.
- After a disconnect, send the last `id` you saw as `Last-Event-ID` (the helper does) and you get
  what you missed.
- The stream does not replay old chat when you connect. For the last messages:
  `GET /chat?limit=50`.
- Can't hold a stream open? `GET /events/poll?after=<id>` gives the same events.

### List the shows

Needs `studio:read`.

```bash
curl -H "Authorization: Bearer $CTD_TOKEN" $RELAY/studio/shows
```

```json
{ "items": [ {
  "id": "show_01MAFMRY7MJ5MZN8CNEHSXNAR2", "rev": 1, "stateRev": 1, "name": "Friday Night Live",
  "overlays": ["ovl_01MAFMRXZCS714QM53P81R93GQ", "ovl_01MAFMRY665JANVEN80S3MWQ4A"],
  "members": ["friday-chat", "friday-takeover"],
  "date": "2026-12-22", "timezone": "America/Toronto", "goLive": "21:00",
  "lineup": [ { "time": "21:00", "name": "Night Owl", "startAt": "2026-12-23T02:00:00.000Z" },
              { "time": "22:00", "name": "Maple Beats", … }, { "time": "23:00", "name": "Luna Frames", "headliner": true, … } ],
  "live": false,
  "stream": { "onAir": true, "viewers": 189, "platforms": [ { "platform": "custom", "live": true, … } ], … },
  …
} ] }
```

- `live` means the show's own clock (REC) is running. Whether the stream is on air is
  `stream.onAir`.
- Lists are `{ items, next? }`. With `next`, ask again with `?cursor=<next>` for the rest.
- A show is named by its `id` or its name (`/studio/shows/Friday%20Night%20Live`); an overlay by
  its `id` or its slug (`/studio/overlays/friday-chat`).

```js
import { api } from './relay.mjs';

const { items } = await api('GET', '/studio/shows');
for (const s of items) {
  console.log(`${s.name} (${s.id}): ${s.live ? 'running' : 'not started'}, scene ${s.scene ?? 'none'}, on air: ${s.stream.onAir ?? 'unknown'}`);
}
```

### Start a show and move it on

Needs `studio:write`. Three calls do most of a night: start the clock, take a scene, say who is
on. Each answers the whole show.

```bash
SHOW="$RELAY/studio/shows/Friday%20Night%20Live"
J="Content-Type: application/json"

# Start the show's clock (REC). "reset" puts it back.
curl -X POST -H "Authorization: Bearer $CTD_TOKEN" -H "$J" -d '{"action":"start"}' $SHOW/rec
# → { …, "recStartedAt": "2026-12-22T19:48:48.731Z", "live": true, "stateRev": 2, … }

# Take a scene on every overlay of the show.
curl -X PUT -H "Authorization: Bearer $CTD_TOKEN" -H "$J" -d '{"scene":"brb"}' $SHOW/scene
# → { …, "scene": "brb", "sceneTakenAt": "2026-12-22T19:48:48.768Z", "stateRev": 3, … }

# Who is on: a place in the lineup (0 is the first) or the act's name. null: nobody.
curl -X PUT -H "Authorization: Bearer $CTD_TOKEN" -H "$J" -d '{"slot":1}' $SHOW/slot
# → { …, "currentSlot": 1, "stateRev": 4, …, "cuesSkipped": { "count": 8, "acts": ["Night Owl"] } }

# Fire one of the template's actions on every overlay that has it.
curl -X POST -H "Authorization: Bearer $CTD_TOKEN" -H "$J" -H "Idempotency-Key: deck-card-0001" \
  -d '{"args":{"name":"Luna Frames"}}' $SHOW/triggers/titleCard
# → { "action": "titleCard", "startAt": "2026-12-22T19:49:47.503Z", "overlays": ["friday-takeover"] }
```

```js
import { api } from './relay.mjs';

const show = '/studio/shows/' + encodeURIComponent('Friday Night Live');

await api('POST', show + '/rec', { action: 'start' });           // start the show's clock
let s = await api('PUT', show + '/scene', { scene: 'starting' }); // every overlay of the show
console.log('scene:', s.scene);

s = await api('PUT', show + '/slot', { slot: 'Maple Beats' });    // who is on now
console.log('on now:', s.lineup[s.currentSlot].name);

s = await api('PUT', show + '/scene', { scene: 'program' });
console.log('scene:', s.scene);
```

```
scene: starting
on now: Maple Beats
scene: program
```

- The scenes and actions a show has come from its overlays' templates:
  `GET /studio/templates/<template id>` lists them under `manifest.scenes` and `manifest.actions`.
- **A button that may fire twice:** send an `Idempotency-Key` with a `POST`. The same key again
  within 24 hours does nothing new and answers the first result, with `Idempotent-Replayed: true`.
- An overlay that is in a show takes its scene from the show (`409` if you set it on the overlay).
  For an overlay outside a show: `PUT /studio/overlays/<slug>/scene`, and
  `POST /studio/overlays/<slug>/actions/<name>` for one overlay's action.
- A show can also start by itself when Relay goes live near its time (`findsStream`, on by default).

### Change an overlay's setting

Needs `studio:write`. `settings` is replaced whole: what you leave out goes back to the template's
default. So read the overlay, change what you want, and send all of it back.

```bash
curl -i -H "Authorization: Bearer $CTD_TOKEN" $RELAY/studio/overlays/friday-chat
```

```
etag: "ovl_01MAFMRXZCS714QM53P81R93GQ-r7"

{"id":"ovl_01MAFMRXZCS714QM53P81R93GQ","rev":7,"slug":"friday-chat","template":{"id":"com.dprtmnt.chat","version":"1.0.0"},"status":"ok","settings":{"fontSize":28,"lines":10},"resolvedSettings":{"accent":"#16E0FF","fontSize":28,"lines":10,…},…}
```

```bash
curl -i -X PATCH -H "Authorization: Bearer $CTD_TOKEN" -H "Content-Type: application/json" \
  -H 'If-Match: "ovl_01MAFMRXZCS714QM53P81R93GQ-r7"' \
  -d '{"settings":{"fontSize":32,"lines":10}}' $RELAY/studio/overlays/friday-chat
```

```
HTTP/1.1 200 OK
etag: "ovl_01MAFMRXZCS714QM53P81R93GQ-r8"

{"id":"ovl_01MAFMRXZCS714QM53P81R93GQ","rev":8,"slug":"friday-chat",…,"settings":{"fontSize":32,"lines":10},…}
```

- `settings` is what you set; `resolvedSettings` is that with the template's defaults filled in.
- `If-Match` is optional with a token. With it, a change someone else made in between is not
  overwritten: you get `412` and read again.
- Which settings there are, and their limits: `manifest.settings` of the template.
- The overlay's address in OBS does not change.

```js
import { api } from './relay.mjs';

const path = '/studio/overlays/friday-chat';
const now = await api('GET', path);
const o = await api('PATCH', path, { settings: { ...now.settings, fontSize: 28 } });
console.log(o.settings, 'rev', o.rev);
```

```
{ fontSize: 28, lines: 10 } rev 7
```

### Set a state value

Needs `studio:write`. State is a set of named values that overlays can show: a score, a
question, a counter. Your own keys start with `custom.` (or `x-<your name>.`).

```bash
curl -X PUT -H "Authorization: Bearer $CTD_TOKEN" -H "Content-Type: application/json" \
  -d '{"value":3}' $RELAY/studio/state/custom.score
```

```json
{"key":"custom.score","value":3}
```

- Any JSON value works, up to 64 KB. `{"value":null}` removes the key.
- `GET /studio/state/custom.score` reads one; `GET /studio/state` reads them all, with the
  stream's own values (`viewers.total`, `stream.<platform>.live`…).
- A value you set is not kept when the Studio restarts. Set it again when your script starts.

```js
import { api } from './relay.mjs';

console.log(await api('PUT', '/studio/state/custom.score', { value: { home: 2, away: 1 } }));
console.log(await api('GET', '/studio/state/custom.score'));
```

```
{ key: 'custom.score', value: { home: 2, away: 1 } }
{ key: 'custom.score', value: { home: 2, away: 1 } }
```

### Listen to the Studio's events

Needs `studio:read`. A second event stream, the Studio's: what its overlays are fed.

```bash
curl -N -H "Authorization: Bearer $CTD_TOKEN" $RELAY/studio/events
```

```
: connected

id: 01MAFMS85M65YAP9682G9NFX7H
event: state.changed
data: {"id":"01MAFMS85M65YAP9682G9NFX7H","type":"state.changed","ts":1797968928948,"src":{"connector":"api","app":"Relay token Stream Deck"},"data":{"key":"custom.score","value":3}}

id: 01MAFMS877RYH4FMHTXD6X3A6S
event: custom.goal
data: {"id":"01MAFMS877RYH4FMHTXD6X3A6S","type":"custom.goal","ts":1797968928999,"src":{"connector":"api","app":"Relay token Stream Deck"},"data":{"team":"home"}}

id: 01MAFMS94GZGASSH3JH3BFF71N
event: system.connection
data: {"id":"01MAFMS94GZGASSH3JH3BFF71N","type":"system.connection",…,"data":{"connector":"ctd-multistream","name":"Relay Pro (built in)","status":"connected",…}}
```

```js
import { listen } from './relay.mjs';

listen('/studio/events?types=custom.*,state.changed', (type, data) => {
  console.log(type, JSON.stringify(data));
});
```

```
state.changed {"key":"custom.score","value":{"home":2,"away":1}}
custom.goal {"team":"home"}
```

- It carries chat and alerts (as the overlays get them), state changes, your own events and
  connection status. `?types=` filters it, as on Relay's stream.
- Send your own event to every overlay (needs `studio:write`):
  `POST /studio/events` with `{"type":"custom.goal","data":{"team":"home"}}` answers `202`.
- It does **not** say when a scene is taken, a show starts or a setting changes. To follow a
  show, read `GET /studio/shows/<name>` now and then: `stateRev` goes up with every change.
- It does not replay what you missed: `Last-Event-ID` is ignored here. After a reconnect, read
  the state again.
- For chat, prefer Relay's stream (`/events`): it resumes, and it has more about each message.

## 5. Errors

Every error is JSON (`application/problem+json`) with `status`, `title` and `detail`. `detail`
says what to do, in words you can show.

Errors from Relay have a `code`:

```json
{"type":"https://github.com/ItsLimitlezz/ctd-multi-stream/blob/main/docs/API.md#errors","title":"Missing scope","status":403,"detail":"This token needs the studio:write scope. Create a token with it in Settings → API.","code":"missing_scope"}
```

Errors from the Studio (anything under `/studio/` that got past the token check) have a `type`
instead:

```json
{"type":"https://skp.dev/errors/unknown-scene","title":"Not possible","status":422,"detail":"No member's template has a scene \"nope\".","instance":"/api/v1/shows/Friday%20Night%20Live/scene"}
```

| Status | Tell it by | What happened |
| --- | --- | --- |
| 401 | `code: unauthenticated` | No token, a wrong one, or a revoked one |
| 403 | `code: missing_scope` | The token lacks a permission; `detail` names it |
| 403 | `type: …/forbidden` | A `studio:write` token on a set-up route. It needs `studio:admin` |
| 404 | `code: not_found` | No such route (the Studio's accounts and tokens are not here) |
| 404 | a `type`, no `code` | No show, overlay or state key with that name, or no such route in the Studio |
| 409 | `type: …/in-show` and others | It conflicts with what is there; `detail` says how |
| 412 | `type: …/stale` | Your `If-Match` is old: read again, then retry |
| 415 | | A body without `Content-Type: application/json` |
| 422 | `type: …/unknown-scene`, `…/unknown-field`, `…/bad-settings`, `…/invalid` | The request doesn't fit. Bad settings also carry `problems: [{ path, message }]` |
| 429 | `code: rate_limited` | Too many requests. Wait `Retry-After` seconds |
| 503 | `code: unavailable` | The Studio is restarting (it does so by itself; `Retry-After: 5`) or is turned off. The stream is not affected, and `/status`, `/chat` and `/events` keep working |

The paths the Studio's errors name (`instance`, and some `detail`s) are its own, without `/studio`:
`/api/v1/shows/…` there is your `/api/v1/studio/shows/…`.

## 6. Limits

- **600 requests a minute** per token, over the whole API. Past it: `429` with `Retry-After`.
- **5 event streams** open at once per token, `/events` and `/studio/events` together.
- `POST /studio/events`: 60 a second per token.
- A body: JSON, with `Content-Type: application/json`. State values and event data: 64 KB.
- Lists give 50 items at a time (`?limit=` up to 200), then `next`.
- An open stream ends within 30 seconds of its token being revoked.

## 7. What stays separate, on purpose

- **Starting and stopping the stream, and its title.** No token does that; it is done in Relay's
  web page (or by OBS starting to send, with auto go-live).
- **People, sign-in and tokens.** They are made in Relay only. The Studio's own accounts, set-up
  and tokens are not in this API (`404`).
- **Overlay pages in OBS.** They open with their own key in the address (`/o/<slug>?key=…`), never
  with a token. `GET /studio/overlays/<slug>/url` gives that address; it never changes.
- **Two event streams.** `/events` is the stream (status, chat, alerts; it resumes).
  `/studio/events` is what the overlays are fed. The same chat message has a different `id` and
  fewer fields there.
- **Profiles.** Relay's side is per profile (`?profile=<id>`; without it, the default profile).
  The Studio is one for the whole server, which is why its permissions need an *Every profile*
  token.
- **"Show" means two things.** `show:read` and `/profiles/<id>/show` are OBS show profiles (scene
  collections saved from CTD OBS). The Studio's shows, the ones on this page, are under
  `/studio/shows` and need `studio:read`.
- **Controlling OBS** has its own way in (`obs:control`,
  [`relay/docs/API.md` §12](../../relay/docs/API.md#12-control-obs-from-anywhere-the-obs-socket-relay-v16)).

## 8. Older `skp_pat_` tokens

Tokens made in CTD Overlay before Relay Pro (`skp_pat_…`) keep working, as they were:

- at the Studio's own address, `/studio/api/v1/…` on Relay's port (from the local network), or
  straight on Overlay's port;
- with the Studio's own permissions (`overlays:read`, `timeline:write`…), and its own paths
  (`/studio/api/v1/shows`, not `/api/v1/studio/shows`).

They do not work on `/api/v1/…`: a `skp_pat_` token there gets `401`, and a `ctd_pat_` token on
`/studio/api/v1/…` gets `401` too. Nothing you already run has to change.

For anything new, make a Relay token (`ctd_pat_…`) with a Studio permission. To move a script
over: change the address from `/studio/api/v1/` to `/api/v1/studio/`, and swap the token. The
routes and the answers are the same.
