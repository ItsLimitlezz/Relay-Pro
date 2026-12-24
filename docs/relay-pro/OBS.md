# CTD OBS inside Relay Pro (Relay Max)

In Relay Max, **CTD OBS** runs headless inside the one image, as a child process of CTD Relay,
the way Relay already runs CTD Overlay (the Studio: [STUDIO.md](STUDIO.md)). Code:
`relay/server/src/studio/obs.ts` (the service), `obs-config.ts` (settings, environment, files),
`obs-health.ts` (its `/healthz`), on the same supervisor as Overlay (`supervisor.ts`). Until the
real CTD OBS is in the image, the stand-in at `relay/tools/ctd-obs-stub` is the child.

This page covers the supervisor (R1), CTD OBS's built-in connection to Relay, what happens when it
stops during a show, the auto go-live rule and the web UI (R6). The `/obs/` proxy
([STUDIO.md](STUDIO.md)), the local OBS link and the loopback media
([relay/docs/SRT.md](../../relay/docs/SRT.md) → CTD OBS on the server) are their own parts and
link here.

## Relay Pro or Relay Max

One codebase makes both products ([ONE-APP.md](ONE-APP.md)). **`RELAY_EDITION`** says which one a
server is, and nothing else does: not set or `pro` is Relay Pro, `max` is Relay Max. Any other
value stops Relay at start with the reason. The Relay Max image sets it (the test image with the
stand-in does too: `Dockerfile`, stage 7); it is not a setting for a person to change, and
setting it on an image without the engine gives a Relay Max whose engine cannot start.

- **Relay Pro has nothing of CTD OBS**, whatever else its environment says (`RELAY_PRO_OBS=1`
  included, which gets one line in the log saying it does nothing): no supervisor and no built-in
  connection are made, `/obs/` is not an address (it answers as any unknown page does),
  `GET`/`PUT /api/system/obs` and the rest answer `404`, the menu answer has no item and no
  field for it, `/healthz` has no `obs`, nothing is written under `DATA_DIR`, and the web UI draws
  no card, no setting and asks nothing for it. The page and the home-screen manifest are the built
  files, byte for byte. Everything below this section is about Relay Max.
- **Relay Max** is named so wherever a person reads the product's name: the page title, the
  sign-in page, the header, the home-screen name, Settings → About, and Overlay's pages (which
  take the name from `GET /api/pro/shell`: `brand`, with `edition: "max"`). The web UI is built
  once; Relay Max serves its page with the name changed and a `<meta name="relay-edition"
  content="max">` tag, which is how the page knows before anyone has signed in
  (`relay/web/src/edition.ts`). Code: `relay/shared/shell.ts` (`Edition`, `productName`),
  `relay/server/src/edition.ts` (`isMax`), `relay/server/src/http/app.ts` (`webPage`,
  `webManifest`).

Proof, both ways: `relay/server/src/http/edition.test.ts` (Relay as `main()` builds it, with every
engine setting left on) and `relay/server/src/http/routes/edition.ui.test.ts` (the same in
Chromium at 1280 px and a phone's width, counting the requests).

## The words a person reads

In Relay Max nobody reads the engine's name, CTD OBS ([ONE-APP.md](ONE-APP.md), rule 2). The page where
the picture is put together and what feeds a profile are **OBS** (until 23 December 2026 they were "the
Switcher"; the owner changed the word, because OBS is what is inside Relay Max); in messages
the engine is **video** ("Video is starting", "Restart video"). "OBS" is a name, so it takes no
article: "Add to OBS", "in OBS", "OBS's own page", never "the OBS". Each word is written once, in
`relay/shared/words.ts` (`SWITCHER`, `VIDEO`), and `GET /api/pro/shell` hands both to the pages
that are not built from Relay's code (`words`, Relay Max only), which is where Overlay's pages
take "OBS" from (the field keeps its name, `words.switcher`). This page, the code, the server log,
the API's field names and its descriptions keep the engine's own name, CTD OBS: they are for the people who build and run it.

What changed with the words: every sentence of the dashboard card, the settings card, the feed
cards' link lines and the auto go-live notes; the server's messages a person is shown (why video
can't run, a refused route, the built-in token that can't be revoked) and its audit entries; the
name the server's engine has in the list of OBS a phone can pick (`"OBS"`, the id stays
`ctd-obs-server`); and the built-in token's name, "Relay Max video (built in)", for a token issued
from now on. A few messages are written in code Relay Pro runs too (a feed that is not H.264, an
extra feed that went away): Relay Pro keeps its words for those, and Relay Max has its own
(`wordsFor`, said once at start).

A program on another computer that sends to Relay Max, or shows one of its overlays, is "a video
program" or "another computer", never "OBS": a person may run any, and in Relay Max "OBS" is always
the one inside. Why a phone's control connection was closed is
said in Relay Max's words as it leaves the server, and so are the log and the audit log in Settings
(`relay/server/src/max-words.ts`); a platform's own description too
(`relay/server/src/platforms/max-words.ts`). What checks all of it: [ONE-APP.md](ONE-APP.md) → Names a
person reads.

## At `/obs/` while OBS can't be shown

OBS is the engine's own page behind Relay's proxy. While video is switched off, starting
or not running, a person who opens `/obs/` (or any page under it) gets **Relay's own web UI page
at that address**, inside Relay's header: "Video is switched off", "Video is starting", "Video is
not answering" or "Video is not running", the reason in words, and what can be done. An admin
gets **Restart video** (asked first, with the same question as everywhere) or, when it is off, a
link to Settings; an operator is told who can. The page reads the engine's status every 5 s and
opens OBS by itself as soon as video runs (a reload of the same address, at most once in
ten seconds so a page that lands here again does not spin). The address is never rewritten.

How: the proxy answers a page load with the web UI's page as the body of the honest status (503
`obs_disabled`, 502 `obs_unavailable` with `Retry-After`), keeping the headers every page of
Relay has (`sendHttp` in `relay/server/src/studio/obs-proxy.ts`; the page comes from
`http/app.ts`). Scripts, API calls and WebSockets get JSON as before. Someone who may not use
OBS (403), and a Relay that serves no web UI, get the proxy's plain page, which says the
same in the same words. In the web UI every address under `/obs` is the route `switcher`
(`relay/web/src/router.tsx`, Relay Max only) and the page is `pages/SwitcherPage.tsx`. Tests:
`studio/obs-routes.test.ts`, `web/src/pages/switcher-page.test.tsx`, and in Chromium with the
stand-in engine `http/routes/server-obs.ui.test.ts` (off, stopped, restarted from the page).

## The Video chip and Settings › Health and logs

In Relay Max the engine's state has two places, and the dashboard has no card for it
([ONE-APP.md](ONE-APP.md), build step 4).

- **The Video chip** is in Relay's header on every page, for everyone: Running, Starting,
  Restarting, Stopped or Problem. While the engine answers and OBS inside it is still loading
  (its health says `obs: "starting"`), the chip and the card's badge say Starting for up to three
  minutes after start, not Problem; after that it is a problem. For an admin it opens Settings › Health and logs; for an
  operator it is a status. Nothing is shown while video is switched off. On a narrow screen it
  steps back while all is well and is its dot and name when something is not. It reads the shared
  status (`GET /api/system/obs`, one request each 5 s for the whole page, none while the tab is
  hidden), so every page reads it now while video is on.
- **Settings › Health and logs** (admins) has the **Video** card: the state in words, the frame
  rate, CPU, skipped frames, the time to draw a frame, frames drawn late and encoded late, memory,
  the recording, restarts, the rendering note, the auto go-live note and **Restart video**. (Its
  outputs are on the feed cards and the notes for a server without a graphics card at the vertical
  switch: The feed cards, below.) The numbers after "skipped frames"
  come from the engine's `/healthz` (`renderTimeMs`, `renderLagged`, `encodeLagged`, `memoryMb`,
  `record`) and show a dash until it reports them; their rows are always there, so the card keeps
  its height. An engine that reports none of them (one from before it had them) gets one line
  under the numbers that says so, so the dashes are not read as broken. Under it, **Logs**: the last 500 lines of Relay's own log or of video, one at a
  time, in a box that scrolls.
- **`GET /api/system/logs?tail=N`** (admins; `404` in Relay Pro) answers `{ relay: [line],
  video: [line] | null, videoError: text | null }`, oldest first, at most 2,000 lines of each.
  Relay keeps a masked copy of its own lines in memory as they are written (Relay Max only; the
  container's output is unchanged). The engine's lines come from its own server over loopback
  (`GET /api/logs?tail=N`, signed with the same identity as the `/obs/` proxy:
  `relay/server/src/studio/obs-call.ts`); it masks them, and Relay masks them once more.
  **Masked** (`relay/server/src/log-view.ts`): any address with a scheme, down to the scheme;
  `key=`, `passphrase=`, `token=` style values, and names that end in such a word (`api_key=`,
  `client_secret:`, `x-api-key:`); bearer and basic values in any case; IPv4 and bracketed IPv6 addresses except
  loopback; e-mail addresses; API tokens and bearer values; the first-run setup code (in the
  banner, in its `setupCode` field, and its shape anywhere); the IDs of API tokens (`tokenId`,
  `token_id`, `fromTokenId`), such as the two built-in tokens Relay issues at first start.
- **The landscape feed card** on the dashboard says when OBS draws fewer frames than it
  sends ("26.3 fps drawn, 30 fps sent"), where the frame rate is read.

Tests: `relay/server/src/log-view.test.ts` and `http/routes/system-logs.test.ts` (a fake key and
fake public addresses in both logs, against the stand-in engine), `web/src/components/
video-chip.test.tsx`, and in Chromium `http/routes/server-obs.ui.test.ts`.

## The feed cards of the profile OBS feeds

On the dashboard of the profile OBS feeds, each input card says where its picture comes
from ([ONE-APP.md](ONE-APP.md), build step 6; `feedSource` in `web/src/state/server-obs.ts`).
There is nothing to link or unlink in Relay Max: OBS feeds the profile's inputs.

| The card says | When |
| --- | --- |
| From OBS. | Always, unless a row below applies |
| From OBS. Its landscape output reports an error. (or "says: reconnecting.", or "is stopped.") | The engine says its output is neither sending nor idle, or that a person stopped it (it does not start again by itself). Whether a picture arrives is the card's own Online or Offline, which Relay measures |
| Made by Relay from the landscape picture (no graphics card). | Relay makes the vertical input itself (Without a graphics card, below), with what it waits for or why it fails |
| From OBS, whose vertical canvas is off. Turn on the vertical canvas in Settings › Video. | The vertical canvas is off and Relay is not making the picture either |
| Not fed by OBS: this input was unlinked from it. | An input that an earlier version's Unlink button, or `PUT /api/obs-local/:profileId`, took from OBS. An admin gets **Feed it from OBS** (not while a show runs). Relay Max has no button to unlink |

An offline card says what it waits for from that source ("Waiting for the picture from
OBS.", "Waiting for the vertical picture Relay makes from the landscape."). On a profile
OBS does not feed, the cards have no source line and an offline one says "OBS does
not feed this profile." Relay Pro's cards are unchanged.

The Video card of Settings › Health and logs no longer lists the outputs, and the notes for a
server without a graphics card are at the vertical switch in Settings › Video.

A guest feed can't be routed into an input that already has a picture. Relay Max says so in its
own words ("…a guest feed goes into the picture as a source in OBS"), and where Relay
makes the vertical itself the way out is the vertical switch in Settings › Video.

Tests: `web/src/components/server-obs.test.tsx`, `server/src/media/guest-routes.test.ts`, and in
Chromium `http/routes/server-obs.ui.test.ts` (both cards, the unlinked input and its way back, a
phone without a graphics card).

## Record

**Record** is in the Studio's top bar, next to Go live ([ONE-SCREEN.md](ONE-SCREEN.md)). At `/status`, for
the profile OBS feeds, the stream status card has a row under Go live: **Recording**
([ONE-APP.md](ONE-APP.md), build step 7). For admins and operators.

- Not recording: **Record**. While it records: its running time, **Pause** and **Stop recording**
  (a second tap, so a slip does not cut a recording in two). Paused: where it stands, **Resume**
  and **Stop recording**. After a recording the row names the last file, by its name.
- The running time is the engine's own (`record.timecode` in its health), and the page counts on
  from it between two reads of the status.
- `POST /api/system/record` with `{ "action": "start" | "stop" | "pause" | "resume" }` (anyone
  signed in; `404` in Relay Pro) is one call to the engine's `POST /api/record` over loopback, with
  the signed identity. `200 { record }`; `409 { error, code: "obs_record_refused" }` with the
  engine's words when it says no (already recording, nothing to pause); `503` when video is not
  running or this version of it has no such call. Each action that happened is in the audit log
  (`obs.record`). Relay names no file and no folder: the engine records into its own recordings
  folder, and says the last file's name, never its path.
- Recording does not start, end or change a show.
- The row is there from the first paint on that dashboard, so nothing under it moves: while the
  status is not read, video is not running or the engine reports no recording, it says which, and
  Record waits.

### A recording that stands still or won't stop

The engine can say "recording" while nothing is written (seen once: a 0-byte file that never
grew; why is not known, and it did not happen again), and can take a stop, answer `200` and go on
recording. Its own word is then no use, so Relay keeps count itself
(`relay/server/src/studio/obs-record-watch.ts`):

- **What it goes by:** only what the engine reports of its recording at each look Relay already
  takes at it (its `/healthz`, every 5 s, sooner after a change): no timer of its own, no disk
  read, no extra call, and nothing per browser. What has to move is `record.bytes` (what it has
  written so far) from an engine that reports it, else the running time (`record.timecode`).
  Today's engine reports the running time only.
- **Standing still:** it records, is not paused, and that has not moved for **20 s**
  (`RECORD_STALL_MS`: four looks in a row, where a recording that works moves every fraction of a
  second, also right after its start). The count starts when the recording is first seen and
  again at a resume; a paused one is never judged. It ends once the report has moved again for
  10 s, so it does not flip.
- **Stop:** a stop is a success only once the engine says it no longer records. Until then
  `POST /api/system/record` answers `202 { record, stopping: true }` and the row says
  **Stopping…** (the engine finishes the file after Stop: a healthy stop has been seen to take
  about 6 s, so some seconds of this are normal). Still recording **30 s** later (`RECORD_STOP_MS`): **Did not stop**, and Stop pressed again answers
  `409 { error, code: "obs_record_not_stopped" }`.
- **Where it is said:** the status every page reads (`GET /api/system/obs` → `recordTrouble:
  { kind: "not-writing" | "stopping" | "not-stopped", since }`, absent while nothing is noticed);
  the Recording row on the dashboard, in words, with why it matters; the Recording row of the
  Video card in Settings › Health and logs; and Relay's issues (`record.stuck`, `relay/docs/API.md`
  §17.2), a warning in every profile, not for "stopping". No notice (toast, sound) goes with it.
  Relay's log has one line when it starts and one when it is over. None of it names a file or a
  folder.
- **The way out:** **Restart video**, on the row itself for an admin: the same action with the
  same question as in Settings › Video, which says what a restart costs while a show is live. An
  operator is told that an admin can do it. After the restart nothing is said any more, at once.
- **What it can't see:** with an engine that reports no `bytes`, a recording whose running time
  goes on while nothing reaches the disk; bytes the engine has handed on that never reach the
  file; a recording that writes a little every few seconds.

Tests: `relay/server/src/http/routes/system-video.test.ts` (against the stand-in engine, whose
`/api/record` follows the engine's), `web/src/components/record-control.test.tsx`, and in Chromium
`http/routes/server-obs.ui.test.ts`. For a recording that stands still or won't stop:
`relay/server/src/studio/obs-record-watch.test.ts` (the counting, with a clock the test moves),
`relay/server/src/http/routes/system-record-stuck.test.ts` (the stand-in engine with its faults,
`POST /__stub/record { noWrite, noStop, bytes }`: the answers, the status, the issue, Restart
video) and `relay/server/src/api/issues-recording.test.ts`.

## Overlays in OBS

In Relay Max an overlay goes on stream with one click. Nobody copies a URL, and nothing is set
(`SKP_HOSTS` is not needed for it). For admins and operators.

- On an overlay's page in the Studio the card is **Add to OBS**. The button puts the
  overlay into the scene that is on air, on top of what the scene has and fitted into OBS's picture.
  The page then says what happened ("Added to "Live" in OBS, on
  top.", or that it is there already) with a link to OBS. **Choose a scene in
  OBS** opens `/obs/#add-overlay=<overlay id>`, where OBS asks which scene.
- The URLs to copy are still on that page, closed, under **For OBS on another computer**.
  OBS needs none of them.
- When video is not running, or the person may not use OBS, the page says so in Relay's
  own sentence and nothing is added.

**In the Studio's right column** (tab **Overlays**, `relay/web/src/components/desk/DeskSide.tsx`)
each overlay says whether it is on air in the scene that is on air, with one button: **Show** puts
it there (and adds it to the scene first when it isn't in it), **Hide** takes it off air and leaves
it in the scene. **Overlay from a template** makes a new one: a template, a name, and it is made and
on air. An overlay that can't draw says why in words. What somebody else changes, in OBS or
in another browser, shows within a few seconds.

The routes (a signed-in web session; the POSTs with its CSRF token; never cached; `404` in Relay
Pro; `403` for a role that is neither admin nor operator):

| Route | Answer |
| --- | --- |
| `GET /api/system/video/overlays` | `{ overlays: [{ id, name, width, height, updatedAt, onProgram, problem }], scene, videoProblem }`: the Studio's overlays as this person may read them. No URL and no key. `updatedAt` is always `null` today (the Studio keeps no such time). `width` and `height` are the landscape canvas' and `null` when the template names none |
| `POST /api/system/video/overlays/:id/add` | Body `{ "scene"?: "<a scene's name>" }` and nothing else (anything more is `400 invalid`). Without `scene`: the scene that is on air. `200 { result: "added" \| "already", scene, source }`, `source` being the source's name in the engine |
| `POST /api/system/video/overlays/:id/show` | No body. Puts it on air in the scene that is on air. `200 { result: "added" \| "shown" \| "already", scene, source }`: it was not in the scene, it was there and hidden, it was on air |
| `POST /api/system/video/overlays/:id/hide` | No body. Hides it in that scene; it stays in it. `200 { result: "hidden" \| "already", scene, source }`. Works while the Studio's overlay half is down, and for an overlay that was deleted |
| `GET /api/system/video/overlays/templates` | `{ templates: [{ id, name, description, preview }] }`: what a new overlay can be made from. `preview` is a picture's path on this origin, or `null` |
| `POST /api/system/video/overlays` | Body `{ "template": "<id>", "name": "<what the person typed>", "timeZone"?: "<the browser's, America/New_York>" }`. Makes the overlay in the Studio as the person who asked, then shows it. It has the template's own settings, except a clock: that one starts as the time of day in `timeZone` (without one, or with one that isn't known: this server's), because its own countdown has no time set and shows nothing (`overlay-start.ts`). `201 { overlay: { id, name }, shown, problem }`; when it was made but is not on air, `shown` is `null` and `problem` says why |

In the list, `onProgram` is `on-air`, `hidden` (in the scene, not visible), `absent`, `not-drawing`
(only as a source made by hand from the overlay's public address, which can't be relied on to draw
in the engine, though it may; showing it puts Relay's own in its place and hides that one), or `null` when video could not be
asked: then `videoProblem` says why, and the list answers all the same. `scene` is the scene that is
on air. `problem` is why the overlay can't draw (its template is missing or can't be used), else
`null`. An overlay inside a group or a nested scene is not seen as being in the scene.

What the POSTs answer when they change nothing: `404 overlay_not_found` (no overlay with that id; a
name in place of the id is not taken), `404 scene_not_found` (the engine lists no scene with that
name), `409 overlay_no_page`, `503 studio_unavailable`, `503 obs_unavailable` (video is not
running), `502 obs_refused`, `409 no_program_scene`, `409 overlay_cannot_draw`; for a new one also
`400 invalid_name`, `404 template_not_found`, `409 name_taken`, `502 overlay_not_made`. Each with one
sentence for a person in `error`.

How it is done (`relay/server/src/studio/video-overlays.ts`, `obs-ws.ts`):

- **The browser sends the overlay's id only.** Relay's server reads the overlay's address and size
  from the Studio itself, over loopback, as the person who asked. It never takes a URL, a path, a
  size or source settings from the browser.
- **The address the engine gets is always `http://127.0.0.1:<OVERLAY_PORT>/o/…`**: the Studio's
  own port on this machine, plain http. (The engine's browser draws nothing at Relay's https
  address with a self-signed certificate.) Only the path and query of what the Studio answered
  are used, never its host.
- **That address holds the overlay's key.** It goes from the Studio to the engine and nowhere
  else: it is in no answer of these routes, in no error, in no log line and not in the audit log
  (`obs.overlay` names the overlay, the scene and the source).
- **The engine is asked over its obs-websocket on loopback**, with the password the supervisor
  made, only while its state is `running`: `GetSceneList`, `GetSceneItemList`, `GetInputList`,
  `GetInputSettings`, `GetVideoSettings`, then `CreateInput` (kind `browser_source`, settings `url`,
  `width`, `height`) or `CreateSceneItem`, `SetSceneItemTransform` where it needs a place (next point)
  and `SetSceneItemIndex` to put it on top. Every request is
  written in Relay's code; nothing from the browser is part of one except the scene's name, and
  only after the engine's own list had it.
- **Its place in the picture** (`overlayPlace`): templates are drawn for a frame of 1920x1080, and the
  engine puts a new source at the top left, one to one. Where its picture has another size (a server
  without a graphics card starts at 1280x720) that would cut off the right and the bottom. So the frame
  is fitted into the picture, in the middle where the shape differs, and the overlay keeps its place in
  it: a whole-frame one covers the picture, a chat column keeps its share of it. Such a source is made
  hidden and shown once it is in its place. One that is in the scene already is never moved.
- **In the place of one a person made by hand** from the overlay's public address (`not-drawing`):
  **Show** puts Relay's own where that one is, with its size, its crop and its lock, right above it, and
  hides that one, whose settings stay as they are. So the picture stays the same. This holds when that
  source's page is as large as the overlay's canvas. A page of another size shows another part of the
  overlay, so there Relay's own goes to its usual place, on top.
- **The list is read over one connection that is kept** (`obs-kept.ts`) while somebody has the page
  open, and closed 20 seconds after the last read: the engine writes two lines in its log for every
  connection, and the list is asked every few seconds. Changes use a connection of their own.
- **Relay marks each source it makes** with the overlay's id in the source's own settings:
  `relay_overlay_id`. By that mark it finds the source again, never by its name. The source is called
  what the overlay is called, `text-clock`, so that OBS's narrow lists say which one it is; where that
  name is taken (the scenes' names count too) `text-clock (overlay)`, then `text-clock (overlay 2)` …
  (`overlaySourceName`, `relay/shared/source-names.ts`). Until December 2026 the name was
  `Overlay: text-clock`; a source that has it keeps it.
- **Not twice.** A scene that has the overlay's source answers `already`. So does a scene with a
  browser source a person made by hand for the same overlay page; that source is left as it is.
  Asked for another scene, the source Relay made is used there too, not made a second time.
- **Landscape scenes only.** A scene is named by its name, among the scenes the engine lists. A
  scene of the vertical canvas can have the same name and is never chosen or guessed. (A
  `sceneUuid` may join `scene` later; it is not taken today.)

An engine with an Overlay source of its own gets that instead of a browser source: the next section.

**When an overlay's address changes** (a new key, another name, another `OVERLAY_PORT`), Relay
gives its own sources the new one: `SetInputSettings` with only `url` and `overlay: true`, so
every other setting of the source stays. It looks:

- when the engine becomes ready (a start, a restart);
- when the overlays the Studio shares through Relay's hub change (it says so within a second),
  two seconds later;
- and every ten minutes on the engine's health read, for what neither shows.

There is no timer of its own. A source without the mark is never changed, and neither is one of the
engine's own Overlay kind (it has no address). A source whose overlay
was deleted is left alone. A source that shows one scene or one canvas of the overlay keeps
showing that one.

**The Studio says where the overlays are.** `GET /api/pro/shell` has
`videoOverlays: { path: "/api/system/video/overlays" }` in Relay Max while the Studio and video
are both on, for admins and operators. It is absent otherwise, and never there in Relay Pro. The
Studio draws "Add to OBS" only when it is there.

**The engine's own list of overlays** (what it reads with its built-in token,
`GET /api/v1/profiles/{id}/overlays` on the internal link) has loopback addresses too: see
[STUDIO.md](STUDIO.md) → `SKP_RELAY_EDITION`.

Not tried against the real engine: these were written against its obs-websocket contract and the
stand-ins.

Tests: `relay/server/src/http/routes/system-video-overlays.test.ts` (Relay as `main()` builds it,
the real Overlay as the Studio, a pretend engine behind `api/obs-fake`), `shell.test.ts`,
`relay/server/src/api/obs-builtin.test.ts`, and for the Studio's side
`overlay/test/ui-switcher-add.test.js` (Chromium) and `overlay/test/relay-max-share.test.js`.

## The full OBS page in the Studio

Relay Max's page `/` ([ONE-SCREEN.md](ONE-SCREEN.md)) shows the engine's own page in a frame of the
same origin (`relay/web/src/components/desk/DeskSwitcher.tsx`), at `/obs/?embed=1`: the page then
draws no header, banner or footer and fills its window. `/obs/` without it is the same page on its
own address, as before.

- **A build that doesn't know `?embed=1`** draws its header as ever. Relay takes it away from
  outside: the frame is of its own origin, so the Studio adds a few style rules to the page
  (`switcher-embed.ts`). A browser without constructed style sheets shows the header twice; nothing
  else differs.
- **Until it is there, the Studio says "Opening OBS…" over the frame.** The engine's page opens as the
  page it is on its own, with a password form that is for nobody here, and marks how far it is:
  `supervised` on its root once its server told it that Relay runs it, `signed-in` on its body once it
  has the video. The Studio shows it at `signed-in`, or 5 seconds after it loaded when it is at
  `supervised` (from then on its own words say what it waits for). With neither by then, a script or an
  answer got lost and the page won't ask again: the Studio loads it again, three times at most, then
  says so and has a "Try again". A page without a sign-in (`#signin`) is shown at once.
- **A page that looks after itself is left alone.** With `data-by-relay` on its root (written by its
  server) the page never shows the form, asks again for what got lost and loads itself again when it
  has to. To load it again from outside would only start it over, on a slow server for ever. So the
  Studio waits for it, says after 20 seconds that it can't be shown, and shows it when it gets there.
- **Who may frame what.** The engine's page says `frame-ancestors 'self'` and has no
  `X-Frame-Options`; the proxy passes both on. Relay's own pages can't be framed, but for the one
  Relay answers at `/obs/` while video is away. A browser that says it loads a frame
  (`Sec-Fetch-Dest: iframe`) gets JSON there, and the Studio around it says what is wrong.
- **What leaves OBS** (a link to the Library, "Make or edit overlays…") takes the whole
  window. `/#add-overlay=<id>` is handed on to the page, as `/obs/#add-overlay=<id>` is on its own.
- **The pairing banner and the licence line** are the Studio's, as the framed page has neither.

## The engine's own Overlay source

The contract between Relay and the engine (CTD OBS) for overlays as a source of their own. Relay's
side is built (`relay/server/src/studio/overlay-render.ts`, `video-overlays.ts`,
`relay/server/src/api/v1-video-overlays.ts`). An engine that does not have the kind yet works as
before, with browser sources.

**The kind** (the engine's side): `ctd_overlay_source`, called "Overlay", registered only when Relay
runs the engine (supervised mode). Its settings:

| Setting | What it is |
| --- | --- |
| `overlay_id` | The overlay's id (`[A-Za-z0-9_-]`, 1 to 64 characters) |
| `canvas` | A canvas of that overlay. Empty or absent: the first landscape one (`width` at least `height`, both known), and when there is none, the first in the list |
| `overlay_name` | A label the engine keeps for itself. Relay never writes it and never reads it |

It never holds an address, and Relay never sends it one.

**What Relay does with it**

- It asks `GetInputKindList` (`unversioned: true`) on the connection it is about to use for a change.
  Not listed, or the request is not known: an engine from before the kind, which gets the marked
  browser source of the section above.
- Listed: a new source is `CreateInput { inputKind: "ctd_overlay_source", inputSettings: { overlay_id } }`,
  on top of the scene, named and placed as above. No size: the source takes it from the canvas.
- An overlay is found in a scene by the kind and `overlay_id`, whoever made the source and whatever it
  is called, or by the old mark. **A marked browser source still counts as its overlay**: it is shown,
  hidden, used in other scenes and repaired, never swapped and never made a second time.
- A source of the kind that is set to another canvas than the landscape one counts as its overlay in
  the scene it is in, and is not put into another scene by Relay.
- Relay never writes a setting of such a source after making it. The repair leaves it alone.
- A source of the kind in an engine that doesn't list it (an older image put back) draws nothing: the
  list says `not-drawing`, and **Show** adds a browser source and hides that one.

**Where the engine reads the addresses: `GET /api/v1/video/overlays`** on Relay's internal link, with
the engine's built-in token (`Authorization: Bearer`):

```json
{ "overlays": [
  { "id": "ovl_...", "name": "lower-third", "problem": null,
    "canvases": [ { "id": "main", "width": 1920, "height": 1080,
                    "url": "http://127.0.0.1:<overlay port>/o/lower-third?key=..." } ] } ] }
```

- `problem` is `null`, or why the overlay can't draw, in words for a person. Its `canvases` may then
  still have an entry, with `width` and `height` `null`.
- `url` is always at `127.0.0.1` and the overlay half's own port, written by Relay, over plain http.
  `width` and `height` may be `null`. A canvas `id` is the one the overlay's template gives it, so it
  is the same after a restart. The order is the template's.
- At most 500 overlays. What is past it is left out. (The list for people stops at 400.)
- An `overlay_id` that is not in a `200` answer has been deleted.

| Status | When |
| --- | --- |
| `503`, `code: "overlays_unavailable"` | The overlay half is off, starting, restarting, or did not answer. `error` is a sentence for a person. Keep what is on screen and ask again on the event (or after `Retry-After`) |
| `403`, `code: "internal_only"` | Any other token, whatever its scopes, and the right one on any other port |
| `403`, `code: "missing_scope"` | The right token without `overlays:render` |
| `401` | No token, or one that is not known. A signed-in browser is nobody here |
| `404` | Relay Pro |

Errors have the fields of every `/api/v1` error (`type`, `title`, `status`, `detail`, `code`); the
`503` has `error` too, with the same sentence as `detail`.

**This answer holds every overlay's key.** It is `no-store`, has no CORS header, and is in no log. The
token is known by its id, not by its name or scopes. The scope `overlays:render` is not among those a
page offers (`BUILTIN_ONLY_SCOPES` in `relay/shared/types.ts`): a token a person makes, pairing and a
scope upgrade can't have it. The engine gets it at its next start.

**When to read it again: the event `video.overlays.changed`** on `GET /api/v1/events` of the internal
link, for the same token only (to every other token there is no such type). Its `data` is `{}`. It is
sent when an overlay's key, name, size, canvases or problem changes, when one is made or deleted, and
when the overlay half is back after it was gone, on the same port or another one. Not for a change of
an overlay's settings: its page hears of that itself.

- Within about a second for an overlay that is shared through Relay's hub, within about five seconds
  for one that is not.
- Relay watches the overlays only while such a stream is open. What changed meanwhile is said when
  the engine listens again. So: open the stream, then read the answer, then read it again at each
  event. A `system.reset` on the stream means the same: read it again.
- One event can stand for several changes, and may come when nothing differs any more.

Not tried against a real engine with the kind: there is none yet. Tests:
`relay/server/src/api/v1-video-overlays.test.ts` (the answer, every refusal, the event) and
`relay/server/src/http/routes/system-video-overlays-own.test.ts` (a pretend engine with the kind, one
without it, and one that lost it).

## The Studio's scenes, screens and sound

The Studio's simple view works the engine through Relay's own routes
under `/api/system/desk` (shapes and list: `relay/shared/desk.ts`), for admins and operators; a Relay
without the engine answers 404. The browser never speaks to the engine for it.

- **One connection.** Relay opens one loopback obs-websocket connection when the page first asks and
  closes it 20 s after the last question (`studio/desk-link.ts`). Over it the engine says what
  changed and how loud each source is. The page asks for the state once a second and for the meters
  four times a second; both are answered from memory, so what someone changes in OBS shows
  without a reload and an idle page costs the engine next to nothing. Pictures of the scenes are
  taken at most once a second each, for everyone who looks.
- **Preview** is Relay's own choice, the same for everyone, while the engine's two-screen mode is
  off (as it comes): a change to the scene on Program then shows at once. With that mode on (set in
  OBS) the engine's Preview is used, and the page says that changes wait for the next take.
  After a take the two screens change places.
- **What is added** is made hidden, put in its place, then shown. A camera is the Extra feed's source
  under the feed's name, over the whole picture and behind the overlays; the same camera or file in a
  second scene is the same source. An overlay goes through the route of the section above.
- **What a person reads** are names they gave (`studio/desk-names.ts`); no answer, log line or audit
  entry holds an address, a path or a key. Audit: `obs.scene`, `obs.preview`, `obs.take`,
  `obs.source`, `obs.sound` (one entry when a slider comes to rest).

## Recordings

What Record has recorded is on the **Recordings** page (`/recordings`), for admins and operators
(item V, added to the screen list by the owner).

- **The list:** each file's name, date, length and size, newest first, with **Download**. An admin
  also has **Delete**, which takes a second tap ("Delete for good?"). A file still being recorded
  is marked and has neither, until the recording is stopped.
- **The disk:** how much is free of how much. Under 8 GiB free (about three hours of a 6,000 kbps
  recording) the page warns: a recording stops when the disk is full.
- **Where it is reached from:** the Library, whose Recordings tab it is ([ONE-SCREEN.md](ONE-SCREEN.md)),
  and the Recording row at `/status` ("Recordings"). The address `/recordings` keeps opening it.
- **The routes** (`relay/server/src/http/routes/system-recordings.ts`; `404` in Relay Pro):
  `GET /api/system/recordings` (anyone signed in), `GET /api/system/recordings/<name>` (anyone
  signed in; one byte range, so a download resumes), `DELETE /api/system/recordings/<name>`
  (admins; audited as `obs.recording.delete` with the file's name). Each is one call to the
  engine's own (`/api/recordings…`, loopback only, signed with the identity of whoever asked).
  Relay keeps no copy and no index.
- **A recording is a plain file name.** A name with a slash, a backslash or a control character,
  `.` or `..`, or longer than 255 characters is not one: `404` before the engine is asked. The
  engine checks again against what its folder lists. Relay never names or learns the folder.
- **A download is not read into memory.** The engine's answer is piped to the browser a chunk at
  a time, at the browser's pace (`obsStream`, `relay/server/src/studio/obs-call.ts`); a browser
  that goes away ends the engine's read; a download that stands still for 30 s is given up. The
  browser saves it itself (a plain link), under the file's own name.

Tests: `relay/server/src/http/routes/system-recordings.test.ts` (against the stand-in engine,
which keeps real files: the bytes of a whole file and of each kind of range, 3 GiB through with
Relay's memory flat, names that are not names, who may delete, a file still being recorded),
`web/src/pages/recordings-page.test.tsx`, and in Chromium `http/routes/server-obs.ui.test.ts`
(a real download saved and compared, delete with its second tap, the low-space warning, a phone).

## Settings › Video

What a person needs of the engine's own settings is in Relay ([ONE-APP.md](ONE-APP.md), build
step 5). **Settings › Video** is a tab for admins in Relay Max, in the place where Relay Pro has
OBS setup.

- **Video:** the state in words, the profile OBS feeds, **Restart video**, and the way to
  OBS. There is no switch to run or stop the engine: Relay Max runs it always (below).
- **Picture, encoder, sound and recording:** the canvas size, the size that is sent and the frame
  rate; the encoder's name, its bitrate and (x264) its preset, the keyframe interval; the sample
  rate and channels; what a recording is written as (its format and quality); the vertical canvas
  switch with its size. They are the engine's own settings, read and
  saved through Relay: `GET` and `PUT /api/system/video` (admins; `404` in Relay Pro), which call
  the engine's `GET`/`PUT /api/video` over loopback with the signed identity of whoever asked
  (`relay/server/src/http/routes/system-video.ts`, `shared/video-settings.ts`). Relay keeps
  nothing.
- **Nothing here stops a show, and nothing is stopped to apply a change.** The picture, the
  encoder and the sound can change only while nothing is being sent, and the vertical's size only
  while the vertical is not. While a show is on the page says so above the form; a change that
  needs it stopped is named in words before Save ("Stop the show to change the picture size or
  frame rate."), and Save waits. If Save is tried anyway (the show started a moment ago), the
  engine refuses with `409 { error, code: "obs_video_refused", group, groups }`: its words are
  shown as they are, with "Nothing was changed", and what the person typed stays in the form.
- **The sound** is saved while nothing is sent and applies after Restart video; the page says so
  when it is saved.
- **The recording's format and quality** are the engine's own choices, shown by the names it
  gives them ("Matroska (.mkv)", "Same as stream"); Relay keeps no list of its own. A change
  applies to the next recording. It needs only no recording running: a show being sent does not
  hold it. While a recording runs the page says so above the form, a change to them is named in
  words before Save ("Stop the recording to change its format or quality."), and so is a change
  to the picture ("Stop the recording to change the picture size or frame rate.") or to the
  bitrate or preset ("Stop the recording to change the encoder or bitrate."): the engine can't
  reset its picture under any output, and a recording can share the stream's encoder. The sound
  does not wait for a recording. Where the profile uses Advanced output the format can be changed and the
  quality is not offered, with a line that says why. An engine from before it had these settings
  shows no Recording group. Nothing here stops a recording.
- **The vertical canvas switch** applies at once and needs no stop. Under a show whose vertical
  is being sent it asks first ("Turning the vertical canvas off ends the vertical picture of the
  show"), with Cancel in focus. The server asks too, at the write: `PUT /api/system/video` with
  `vertical.enabled: false` and no `confirm: true` reads what the engine is sending right now and
  answers `409 confirm_required` with the question when the vertical is being sent, so a show
  that started since the page last looked is not cut by one click. Where Relay can't find out
  (that read fails, or the engine's answer does not say), it asks all the same, in words that say
  it couldn't check: the canvas is never switched off on a guess. On a server without a graphics card the engine's own warning is
  next to the switch, or the note about the camera it supports (see Without a graphics card).
  After a save Relay reads the engine's health at once, so its own vertical picture follows
  within the second.
- **Every change is in the audit log** (`obs.video`, the groups and the values: sizes, rates and
  switches, never an address or a key).
- **Hidden in Relay Max, unchanged in Relay Pro:** the tab OBS setup (the server address and
  stream keys to copy into an OBS on a person's own computer, the OBS webhook, the encoder
  table), the card "OBS on your computer" in Settings › API, and the OBS setup links and key
  hints on the Profiles page. SRT encryption, which Relay Pro has on OBS setup, is on Settings ›
  Remote access in Relay Max.

Tests: `relay/server/src/http/routes/system-video.test.ts` (against the stand-in engine, which
follows the engine's rules for `/api/video`), `web/src/pages/settings/video-tab.test.tsx`, and in
Chromium `http/routes/server-obs.ui.test.ts` and `edition.ui.test.ts` (Relay Pro: no Video tab, no
request for it; OBS setup as it was).

## On and off

In Relay Max:

- **Always on.** Relay Max runs video without anyone switching it on, and its web UI has no
  switch for it (`alwaysOnEnv`, `relay/server/src/studio/obs-config.ts`: an environment that does
  not say is read as `RELAY_PRO_OBS=1`). The status says `enabled: true, forced: true`.
- **`RELAY_PRO_OBS=0`** (or `off`, `false`, `no`) is the one way to run a Relay Max without
  video, for a server that must. Video then follows the saved switch of earlier versions
  (`relayPro.obs` → `{ "enabled": true }`, written by `PUT /api/system/obs`), which is off unless
  it was turned on. The web UI says why it is off and the way back ("Take that setting away and
  start Relay Max again"), on the OBS page and in Settings › Video. Switching the saved
  switch takes effect at once: on starts CTD OBS, off stops it (SIGTERM, then SIGKILL after 30 s).
- `RELAY_PRO_OBS=1` (or `on`, `true`, `yes`) says what is already so. Any other value counts as a
  problem (see below).
- An admin can still stop a video engine that misbehaves (`POST /api/system/obs/stop`): it stays
  stopped until Restart video or Relay's next start.
- **Off means inert.** While it is off Relay runs no process for it, opens no port, writes no file
  or directory under `DATA_DIR`, and answers `/healthz` and `GET /api/v1/status` exactly as it did
  before Relay Max (no `obs` in either). Only `GET /api/system/obs`, which is new, says
  `"state": "disabled"`. The same holds for its connection to Relay and its media: no built-in
  token (no row, no file), no RTSP listener in MediaMTX, no key CTD OBS could publish with, and
  the routes for them answer as unknown ones do.

## How it runs

- Once Relay is listening, if CTD OBS is on, Relay runs `RELAY_PRO_OBS_CMD`, which defaults to
  `/opt/ctd-obs/bin/ctd-obs-server`, the path the combined image uses. There is no shell and no
  arguments. If the path doesn't exist, CTD OBS stays **stopped** and `problem` says why. Nothing is
  spawned and Relay carries on. It runs at a lower priority than Relay, so the stream goes first on
  a full processor ("On a busy server" below); the Studio runs at Relay's own.
- Before every start, Relay:
  - makes `$DATA_DIR/obs` and `$DATA_DIR/obs-config` (0700);
  - writes the obs-websocket password (32 random bytes, base64url) to
    `$DATA_DIR/obs-config/ws-password` (0600) if it isn't there, and keeps it;
  - writes the identity secret (32 random bytes, hex) to `$DATA_DIR/obs-config/relay-identity.key`
    (0600) if it isn't there, and keeps it. This is the Studio's signed identity header scheme
    (`studio/identity.ts`) for its own audience, `ctd-obs` ([SIGN-IN.md](SIGN-IN.md) → CTD OBS).
  - To rotate either one, delete the file and switch CTD OBS off and on.
- CTD OBS is **starting** until `GET http://127.0.0.1:<web port>/healthz` answers 200, then
  **running** (a 503 is a report on the status, not "up" yet). If it exits, Relay starts it again after 1 s, then 2, 4, 8 and 16 s, and 30 s at most
  (**restarting**). A run that lasted a minute resets the count. Exit code 78 (a configuration
  error) **stops** it and it is not restarted: `problem` says so and what to do (fix the `CTD_OBS_*`
  setting, then restart CTD OBS: the Restart or Start action below; switching it off and on works
  too, where `RELAY_PRO_OBS=1` doesn't force it on).
- Its log lines go into Relay's log under `mod: "obs"`. JSON lines (`{ level, msg, component,
  context }`) keep their level; other lines are logged as text, with stderr as a warning. Relay
  takes **at most 8 KiB of a line and 500 lines a second** from it (stdout and stderr together):
  a longer line is cut (with `…`), and what is over the 500 is not logged but counted, with one
  line a second saying how many bytes were not (`droppedBytes`). Its output is always read, so
  CTD OBS is never held up by its own logging, and a flood or a line without an end costs Relay
  neither memory nor time.
- **Stopping** it is SIGTERM, then SIGKILL after **30 s** (CTD OBS needs up to 30 s to quit
  cleanly; the Studio keeps its 10 s).
- When Relay shuts down, the order is: the lives end, the pushes stop, **then** CTD OBS is told to
  stop (it is where the picture comes from), while the rest of Relay closes. The Studio is told at
  the start, as before. While CTD OBS is switched on, Relay's own forced exit comes after 58 s
  instead of 28 s (its usual teardown plus CTD OBS's 30 s), so **the container needs a stop grace
  period of 60 s** (`stop_grace_period: 60s`). With CTD OBS off the limit is 28 s, as it always was.
- **CTD OBS never holds Relay up.** Nothing on the go-live path waits on it. Its crash, a missing
  program or a bad setting is only a state on the status. Relay's `/healthz` stays `ok`, so the
  container is never restarted for it, and what other senders feed keeps going. A show that CTD
  OBS itself feeds has no picture from it while it is down, so nothing here says "streaming is
  not affected".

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
own secrets (the tunnel token, the master key, platform keys) stay with Relay, and so do the
Studio's `SKP_*` settings. It runs with no arguments, so nothing is on its command line either.

Other parts of Relay add variables, read at every start, with `obs.addChildEnv(fn)` (type
`ObsChildEnv`). Only `CTD_OBS_*` names are taken, never one of the seven above; what such a part
gives wins over the same name set on the container. `ObsRelayLinkEnv` is the type for the built-in
connection's three, which Relay gives at every start (next section):

| Variable | Value |
| --- | --- |
| `CTD_OBS_RELAY_URL` | `http://127.0.0.1:<port>/api/v1`: Relay's API on its loopback internal link (the Studio's; no second listener) |
| `CTD_OBS_RELAY_TOKEN_FILE` | `$DATA_DIR/obs-config/relay-internal.token` (0600) |
| `CTD_OBS_RELAY_PROFILE` | the profile CTD OBS runs |

## CTD OBS's connection to Relay (built in)

CTD OBS needs no pairing. While it is switched on, Relay gives it a connection of its own
(`relay/server/src/studio/obs-link.ts`), the way it gives the Studio one:

- **A token**, "Relay Max video (built in)", with what pairing gives the CTD OBS plugin
  (`status:read`, `chat:read`, `ingest:read`, `apps:read`, `apps:write`, `obs:write`, `show:read`,
  `show:write`, `show:secrets`, `feeds:watch`) and `overlays:render`, which no other token can have
  (The engine's own Overlay source). Relay issues it, or reuses it, each time CTD OBS
  starts, and writes it to the file above. Settings → API shows it as **built in**, without
  Revoke. It works on Relay's internal link only (403 `internal_only` anywhere else), and it is
  the only token that can register the app id `ctd-obs-server`. It cannot start a show, turn auto
  go-live on or open `/obs/`.
- **Switched off, it is removed**: the token, its file and CTD OBS's entry in the hub. A new one
  is issued the next time it is switched on. To replace it while it is on, delete the file and
  restart CTD OBS.
- **The profile CTD OBS runs** is the default profile unless an admin chooses another:
  `PUT /api/system/obs/profile { "profileId": "<id>" }`. It can be changed only while both
  profiles are offline (409 `session_live`), because CTD OBS is started anew for it. Until one is
  chosen, `CTD_OBS_RELAY_PROFILE` on the container says which. There is no control for it in the
  web UI yet.
- **Both inputs of that profile are marked "fed by CTD OBS (server)"** when it is switched on, so
  both outputs work at once; an admin can unmark one (`PUT /api/obs-local/<profile>`
  `{ "vertical": false }`). Never under a show.
- **Where it sends and what it reads:** CTD OBS asks the endpoints a paired CTD OBS uses and gets
  loopback addresses: SRT into the profile's own inputs with its own key, and RTSP for each extra
  feed. [relay/docs/SRT.md](../../relay/docs/SRT.md) → CTD OBS on the server;
  [MAX-INTEGRATION.md](MAX-INTEGRATION.md) → For Lucia.

## When CTD OBS stops during a show

In server mode CTD OBS **is** the feed. This is what happens today, and it is not changed here (a
holding picture, or a longer wait for this case, is being decided):

- CTD OBS stops (it crashes, it is stopped, it is switched off): its two outputs stop, so both
  inputs of the profile go offline. Relay sees that about a second later.
- Relay waits the **disconnect grace, 15 s by default** (Settings), exactly as when a desktop OBS
  drops. Nothing is sent to the platforms meanwhile.
- If CTD OBS sends again within that time, the show goes on. A single crash usually does: the
  supervisor starts it again after 1 s. Measured with the stand-in: running again 1.6 s after the
  crash, both inputs fed again after 3.0 s.
- If not, **Relay ends the stream on every platform.** The supervisor waits 1 s before the first
  restart and doubles that up to 30 s for a CTD OBS that keeps crashing (1, 2, 4, 8, 16, 30 s), so
  from the fifth start in a row the wait alone is longer than the grace.
- **The show does not start again by itself** when CTD OBS is back: auto go-live is off for the
  profile it feeds (below). Someone presses Go live.

`relay/server/src/orchestrator/server-obs-stops.test.ts` states this, so that changing it is a
decision.

CTD OBS must listen on loopback (`127.0.0.1`) only when `CTD_OBS_SUPERVISED=1`. Neither port is
published by the image or the compose files, and no new port is forwarded.

## Settings (Relay's environment)

| Variable | Default | What |
| --- | --- | --- |
| `RELAY_EDITION` | (empty: Relay Pro) | `max`: this server is Relay Max. Set by the Relay Max image. In Relay Pro the rows below do nothing |
| `RELAY_PRO_OBS` | (empty: on) | Relay Max runs video always. `0` leaves it to the saved switch (off unless it was turned on over the API): On and off, above |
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
    "outputs": { "landscape": "live", "vertical": "live" },
    "fps": 30, "cpu": 12.5, "skippedFrames": 0,
    "at": "2026-12-16T12:00:05.000Z"
  }
}
```

- `state` is one of `starting`, `running`, `restarting`, `stopped` (on, but it can't run: see
  `problem`) or `disabled` (off).
- `health` comes from CTD OBS's `/healthz`, read every 5 s while it runs. CTD OBS answers 200 when
  it is `ok` and 503 when it is not; both are reports and both are shown, so `ok: false` with an
  output in `error` is on the status while the process keeps `running`. It is `null` while CTD OBS
  isn't running or didn't answer. Only the contract's fields are kept, and each one is type-checked:
  - `obs` is `running`, `starting` or `crashed` (OBS itself can crash while CTD OBS's web server
    still answers), or `unknown` when the answer didn't say;
  - each output is a state word (`off`, `starting`, `live`, `error`) or `true`/`false`, as CTD OBS
    reports it; `null` when it didn't say.
  - `renderer` (`"software"`: no graphics card, or `"gpu"`), `rendererName`, `verticalCanvas`
    (`true`/`false`) and `fpsTarget` (the frame rate it is set to send; `fps` is what it really
    draws) are there only when CTD OBS reports them. A build that does not report
    `verticalCanvas` has its vertical canvas on.
- `verticalFromLandscape` (`{ state, message }`) is on the status only while Relay makes the
  profile's vertical input itself: see [Without a graphics card](#without-a-graphics-card).
  - A malformed answer (not JSON, not the contract's object, longer than 64 KiB) is a report that
    says so: `ok: false`, `obs: "unknown"`, everything else `null`.
- A read never holds Relay up: it takes 2 s at most from start to finish, whatever CTD OBS does
  (no answer, an answer without end), one read runs at a time, and its connection is always closed.

None of it holds a secret or a path: not the obs-websocket password, not the identity key, not
where either file is.

`PUT /api/system/obs` `{ "enabled": true | false }` (admins, with CSRF) is the Settings toggle. It
saves the setting, applies it, and answers with the status above. A change is audited
(`obs.settings`). Switching it off answers once CTD OBS has stopped, which can take up to 30 s.

`POST /api/system/obs/start`, `/stop` and `/restart` (admins, with CSRF, no body; audited as
`obs.start`, `obs.stop`, `obs.restart`) answer with the status too:

- **stop** stops CTD OBS and keeps it stopped (`state: "stopped"`, `problem: "stopped by an
  administrator; …"`) until a start, a restart, the toggle switched on, or Relay's next start. The
  saved toggle is not changed.
- **start** runs it again after a stop, and tries again after a configuration error (exit 78).
- **restart** stops it if it runs, then starts it.
- None of them switches CTD OBS on: while it is off they answer **409** `{ "code": "obs_disabled" }`.

While CTD OBS is switched on, `GET /api/v1/status` (`status:read`) has `obs` (additive, the same for
every profile): `{ enabled, state, since, restarts, problem, health }`, the status without the pid
or ports, and Relay's `/healthz` has `"obs": "<state>"`. `/healthz` stays `ok: true` and 200
whatever CTD OBS does. With CTD OBS off neither answer has `obs`.

`profileId` in the status is **the profile this server's CTD OBS runs**: the one whose landscape
and vertical inputs it sends to. As built it is what Relay tells the child, not something measured:

- `CTD_OBS_RELAY_PROFILE` as the child was given it at its last start. Relay's built-in connection
  gives it (above): the profile an admin chose, else the value set on the container, else the
  default profile. Before the child's first start it is what Relay's own environment says.
- A value given with `addChildEnv` counts from the child's next start (`obs.restart()`), which is
  also when the child learns it.
- `obs.feedsProfile(profileId)` is the one place that says "CTD OBS on this server feeds this
  profile": it is switched on (`enabled`; whether its process runs right now does not matter) and
  the profile is that one. Nothing checks where CTD OBS really sends: an output address set by hand
  (`CTD_OBS_OUTPUT_*`) that points at another profile's input is not seen. The marks of the
  loopback media ("fed by CTD OBS (server)", per input) say which inputs take CTD OBS's key; they
  do not change the answer of `feedsProfile`.

## Without a graphics card

On a server with no graphics card CTD OBS draws its picture on the CPU (`renderer: "software"`),
and two canvases cost more than such a server has. So there a fresh CTD OBS starts with landscape
only, 1280x720 at 30 fps, and its vertical canvas off (`verticalCanvas: false`,
`outputs.vertical: "off"`). **Relay then makes the profile's Vertical input itself**
(`relay/server/src/media/vertical-crop.ts`):

- One FFmpeg reads the Landscape input, cuts the centre 9:16 column out of it, scales that to
  720x1280 and publishes it to the profile's Vertical input: H.264 (x264 veryfast, 4000 kbit/s, a
  keyframe every 2 s), with its sound (copied when it is AAC).
- The picture has a fixed frame rate, always given to FFmpeg by Relay: the rate CTD OBS is set to
  (`fpsTarget` in its `/healthz`); without one, the landscape input's measured rate when that is
  close to 24, 25, 30, 50 or 60; else 30. It is never left to what FFmpeg makes of the landscape
  input. The encode looks at its input for only 1 s so that it starts fast, CTD OBS sends a
  keyframe every 2 s, and in about half of the starts FFmpeg saw no keyframe in that second and
  took the video for 1,000 fps. The encoder then spread its 4,000 kbit/s over 1,000 frames a
  second: a blocky vertical at 70 to 300 kbit/s for the whole show.
  The landscape's real size is used, whatever it is. Nothing is padded: the sides of the landscape
  picture are not in the vertical one, so keep what matters in the middle.
- To the profile it is a vertical feed like any other: feed card, destinations, Go live, reports.
  It is a little behind the landscape feed (one more encode).
- It never starts a show. For auto go-live only a feed OBS itself sends counts.
- The dashboard card says **"Vertical made by Relay from landscape (no graphics card)"**, and the
  Vertical output's badge reads how Relay's picture is doing (Sending, Starting, Waiting, Error).

It runs only while all of this holds, and stops within a few seconds of any of it ending (a feed
going offline or an Unlink at once; CTD OBS's health is read every 5 s):

| Condition | When it ends |
|-----------|--------------|
| CTD OBS on this server is on, and its last health report said `renderer: "software"` and `verticalCanvas: false` | A new report says otherwise. A missed report changes nothing. |
| The profile's vertical input is linked to CTD OBS on this server | An admin presses Unlink on the Vertical feed card. The input then takes another OBS with the profile's stream key. |
| The landscape input is online | CTD OBS stops sending. There is nothing to cut then: the card says it waits. |
| Nothing else holds the vertical input | A guest feed is routed into it, or CTD OBS is let in on it again. |

**CTD OBS's own vertical output always wins.** When someone turns the vertical canvas on, CTD OBS
publishes to the vertical input with its own key. The media server lets the newer publisher take
the input, and the same check that lets CTD OBS in tells Relay's encode to stop. From then on the
input is CTD OBS's until it leaves it, or until it has reported its canvas on and later off again.
So the two never take the input from each other in turns.

**When CTD OBS reports the canvas off, Relay does not wait for its old output to close.** CTD OBS
reports the switch at once, and closing its vertical output takes it a couple of seconds more.
The report is CTD OBS saying the input is no longer its own, so Relay publishes its picture right
away and the media server drops the old connection. If CTD OBS publishes there again all the same
(it should not, with its canvas off), it wins as ever, and Relay stays away until it has left.
An output that CTD OBS started before it had said anything about its canvas (in its first seconds
`/healthz` answers without `renderer` and `verticalCanvas`) counts as an old output too: if its
first full report says "off", Relay takes over on that report.

For Relay to hear of that report in time, CTD OBS's health is read every half second
(`OBS_CLOSE_WATCH_MS`), not every 5 s, for as long as CTD OBS draws in software and sends the
vertical input itself: the one state in which a switch-off needs Relay to take over. The same
goes while it sends the vertical input and has not yet said how it draws: a CTD OBS that has just
started answers `/healthz` before it reports its renderer, and a switch-off in those first seconds
would otherwise be heard only at the next regular read. With a graphics card the health is never
read closely.

**Switching the canvas off during a show.** The vertical input is dark from the moment CTD OBS
stops its vertical output until Relay's picture is online. To keep that short, Relay does not wait
for its next regular health read (every 5 s): when the vertical input of the profile CTD OBS feeds
goes offline while CTD OBS runs, its `/healthz` is read again every half second for 4 s
(`OBS_LOOK_SOON_MS`), and Relay's encode starts on the first report that says the canvas is off.
The encode itself is started to be quick: FFmpeg probes the landscape input for 1 s at most (its
default is 5 s) and x264 runs with `-tune zerolatency`, so it holds no pictures back to look ahead.
That also keeps the vertical picture closer in time to the landscape one. It costs nothing
measurable: the same CPU time and the same SSIM on a test picture.

Measured with the stand-in and a real MediaMTX and FFmpeg, from the report "canvas off":

| | Relay's encode starts | Vertical input online |
|--|--|--|
| At first (regular 5 s health read, 2 s look) | 4.0 s | 7.0 s |
| With the early health reads | 0.2 to 0.3 s | 3.9 to 4.0 s |
| With the quick start as well | 0.2 to 0.3 s | 3.0 s |

On the real CTD OBS add its own delay before it reports (0.4 s measured). What is left is FFmpeg
connecting and probing, the first encoded frame, MediaMTX taking the new publisher in, and Relay's
own look at MediaMTX once a second.

**On a busy server.** CTD OBS draws on the same processor, so this encode must not need all of it
at the same moment. By itself `-tune zerolatency` cuts every picture into one slice per processor
thread, and the next picture waits for the slowest of them. x264 therefore works on four whole
pictures side by side (`threads=4:sliced-threads=0`), and the decoder on two (`-threads 2`; it
takes one per processor thread otherwise, and holds a picture back for each).

Measured on a 12-thread server without a graphics card that had four times more to do than it
could (load average 45 to 60), CTD OBS at 1280x720 and 30 fps, both reading the same landscape
input at the same time:

| | Slices | Four whole pictures |
|--|--|--|
| Pictures a second it can make (30 are needed) | 24 | 38 to 51 |
| Behind the landscape input after a minute | 8 s, and growing | 0 s |
| From a picture coming in to its going out | 1.8 s, and growing | 0.2 s |
| Processor time for a picture | 42 to 43 ms | 37 to 42 ms |
| SSIM | 0.9950 | 0.9949 |

An encode that falls behind does not only show an old picture. After about 10 s of it the media
server closes its connection ("Relay's encode of the vertical input stopped … Broken pipe" in
Relay's log), and the vertical input is dark until the next one has started. With the slices that
happened every 71 to 180 s on that server.

**The stream goes first.** Another program (a backup, a scan, another app) can leave Relay and CTD
OBS only a few cores for a while. Drawing without a graphics card takes all the processor it gets,
so CTD OBS runs 5 below Relay's own priority (`nice`; `OBS_NICENESS` in `studio/obs.ts`), and so
does everything it starts. While the processor is full, CTD OBS draws fewer pictures and sends the
last one again: the motion is less smooth, the frame rate of the stream stays. With a core to spare
it changes nothing.

Measured with 3 of those 12 threads for the whole container, a 720p camera and an overlay in the
scene, 48 s each:

| | At the same priority | 5 below |
|--|--|--|
| Vertical input, pictures a second | 25.4 | 30, and it made up for what it was behind |
| Vertical input behind the clock | 5.9 s, and growing | 0 s |
| Landscape input, pictures a second | 29.5 | 29.9 |
| Pictures CTD OBS draws a second | 5.1 | 3.8 |

**The camera.** Without a graphics card a 720p camera is the supported setup, and the card says so
whenever CTD OBS reports software rendering:

- vertical canvas off: "A 720p camera is the supported setup without a graphics card." (the
  sentence CTD OBS Web shows under "Software rendering (no GPU)")
- vertical canvas on: CTD OBS's own warning, in the same words as its canvas dock and CTD OBS Web:
  "Without a graphics card, a 720p camera is the supported setup. Both formats at once also need
  24 fps and use most of this server."

**Frames drawn against frames sent.** With a larger camera CTD OBS cannot draw every frame in
time, and its encoder sends the last frame again to keep the rate (about 1 frame in 8 with a 1080p
camera on the dev machine). Relay counts the frames that arrive, so the frame rates on its feed
and destination cards still read 30. The card therefore compares the rate CTD OBS really draws
(`health.fps`) with the rate it is set to send (`health.fpsTarget`, when it reports it; else the
rate Relay measures on the landscape input). When CTD OBS draws at least
3 % fewer, the Frame rate row reads "26.3 fps drawn, 30 fps sent" and a line says "CTD OBS draws
26.3 frames a second but sends 30: about 1 frame in 8 is a repeat." Nothing is said while either
number is unknown.

What it costs: measured on a 4-core machine with a test picture, one minute of this encode took 21
seconds of CPU time, about a third of one core. It is not counted by Settings → Transcoding's CPU
estimate for destinations.

A guest feed can't be routed into an input Relay makes ("Relay makes Vertical of … from its
landscape input"): unlink the input first.

## Auto go-live

**For the profile this server's CTD OBS feeds, auto go-live is off unless someone turned it on for
that profile.** CTD OBS sends all the time, so with auto go-live on a show goes live to every
enabled destination the next time CTD OBS starts sending. Every other profile, and every server
without CTD OBS, keeps its own setting (on unless turned off) and behaves as it always did.

**Turning it on never starts a show by itself** (the CTO's live-safety decision, 2026-12-16). When
it is turned on while CTD OBS is already sending, nothing starts: it counts from the next time CTD
OBS starts sending, which means every input of the profile has been offline once (a restart of CTD
OBS, for example; one input dropping while the other keeps sending is not that). Until then the
session says `autoGoLiveWaits: true` and the dashboard's switch says "On. CTD OBS on this server
is sending now, so nothing starts: the show goes live the next time CTD OBS starts sending". The
wait is not saved: after a restart of Relay, CTD OBS starts anew anyway. For a profile CTD OBS
does not feed, turning auto go-live on while OBS streams starts the show, as it always did.

- There are two saved values per profile, and neither overwrites the other: the profile's own
  setting (`session.autoGoLive`, on by default), and the choice made for CTD OBS
  (`session.autoGoLiveObs`, `true` or no row). `autoGoLive` in the session (`GET /api/session`,
  `GET /api/v1/status`, the dashboard) is the one that counts now: the choice made for CTD OBS
  while it feeds the profile, else the profile's own setting. Relay writes neither by itself.
- **A new server started with `RELAY_PRO_OBS=1`**, with nothing ever switched: off for that
  profile from the first answer. A feed coming online, or already there when Relay starts, does not
  start the show.
- **Switched on in Settings:** off for that profile at once (audited as `session.auto`), whatever
  its own setting says. Its own setting is left as it is.
- **Turning it on for that profile** is `PUT /api/session/auto` with
  `{ "autoGoLive": true, "confirm": true }`. Without `confirm: true` the answer is **409**
  `{ "code": "confirm_required" }`, the message says what it means, and nothing changes. The
  dashboard asks first and then sends it. It is audited as
  `on (confirmed: OBS feeds this profile)`. If CTD OBS is sending at that
  moment nothing starts (above): the show goes live the next time CTD OBS starts sending. Turning
  it off needs no confirmation. No `/api/v1` route changes auto go-live, with any token.
- **Relay restarts:** the choice is kept as long as CTD OBS still feeds the profile, so one that
  was turned on stays on and one that is off stays off.
- **CTD OBS no longer feeds the profile** (switched off, `RELAY_PRO_OBS=1` taken away, or CTD OBS
  started for another profile): the profile's own setting counts again, as before CTD OBS, and the
  choice made for CTD OBS is forgotten. When CTD OBS feeds the profile again, auto go-live starts
  off and is asked for anew. Nothing goes live because of the switch itself: auto go-live only
  reacts to a feed coming online.
- **Another profile, or a profile created while CTD OBS is on:** its own setting, unless it is the
  profile CTD OBS runs.
- **Never under a show.** While the profile is going live, live or ending, auto go-live stays as it
  is, whatever is switched meanwhile. The change counts once the profile is offline.

In the code: `serverObsFeeds(services, profileId)` and `serverObsFeedChanged(services)` in
`studio/obs.ts`, `serverObsFed()` in `orchestrator/orchestrator.ts`, the confirmation in
`http/routes/session.ts`. Tests: `orchestrator/server-obs.test.ts`,
`http/routes/session-obs.test.ts`.

## In the web UI (R6)

- **Off means nothing of it, and nothing asked for it.** Whether CTD OBS is on comes with the
  answer every page already asks for, `GET /api/pro/shell` (its menu has the CTD OBS item or not),
  and is remembered in the browser (`relaypro.obs`). With CTD OBS off there is no menu item, no
  dashboard card, no changed word and no request for it on any page. The one exception is
  Settings › Video, which says why it is off (`RELAY_PRO_OBS=0`) and the way back: it reads
  `GET /api/system/obs` once when it opens (the session lookup every request has, one settings
  row, about 300 bytes of JSON) and not again while the answer is off.
- **On:** the status is read every 5 s by the dashboard card or Settings → OBS, whichever is on
  screen: not while the tab is hidden (and at once when it is shown again), not on any other page,
  not when signed out. The menu item and the card have their place from the first paint: the item
  from the remembered answer, the card as a frame that says "Checking" until its status is read,
  and the words under the dashboard's auto go-live switch from the profile it fed at the last read
  (`relaypro.obs.profile`, a hint for words only: the server decides).
- Settings › Video: the state, the profile OBS feeds, Restart video, Open OBS,
  and the engine's settings (Settings › Video, above). No switch to run or stop it.
- Dashboard: no card for the engine (the Video chip, and Settings › Health and logs). The input
  cards of the profile it feeds say where their picture comes from (The feed cards, above).
- Navigation: OBS is no item of the menu. Its page is at `/obs/`, for admins and operators,
  and belongs to the Studio, whose item is marked there; `GET /api/pro/shell` says where it is while
  video is on (`video`: [STUDIO.md](STUDIO.md) → Relay Max: five items).

What each state says (`web/src/state/server-obs.ts`):

| State | Badge | Words |
| --- | --- | --- |
| Off | Off | nothing is shown outside Settings |
| Starting, restarting | Starting, Restarting | that it is starting, or stopped and is starting again (with `problem`) |
| Running, its health report OK | Running | its numbers; how often it restarted |
| Running, no report yet (the first 15 s) | Running | waiting for its first health report; outputs **Unknown** |
| Running, no report after that | Not answering | it runs but is not answering its health check, its numbers and outputs are unknown, it may still be sending |
| Running, its report says not OK | Problem | what the report says: an output in `error`, OBS inside still starting, an answer Relay couldn't read; its numbers are still shown |
| Running, OBS inside crashed | Crashed (an alert) | restart CTD OBS to bring it back |
| Stopped by an admin | Stopped | restart it to run it again |
| Can't run (program missing, a bad setting, exit code 78) | Can't start (an alert) | `problem`, which for exit 78 says it is not restarted and what to fix |

**Before a show is taken off air.** Restarting video asks first when something is at stake, and
says what: an output that reports sending; the profile it feeds being
live or going live, whatever the outputs report; or a CTD OBS that runs but is not answering (it
may be sending). Otherwise it is one click. The server
does not refuse it: an admin must be able to restart a video engine that misbehaves while live. What
protects a show from a mistake is that these are admin-only writes with the CSRF header, the
question above, and Relay's own grace period (the session is not ended if a feed is back within
`disconnectGraceSec`, 15 s by default).

**Auto go-live** (above): for the profile CTD OBS feeds, the dashboard's switch says why it is off,
the card says how to turn it on, and turning it on asks first with what it means, then sends
`confirm: true`. Where the page did not know to ask (the status not read yet), the server's 409
`confirm_required` opens the same question. For every other profile, and with CTD OBS off, the
switch and its words are as they always were.

Nothing in the web UI, and nothing `/obs/` answers when CTD OBS is off or down, says that
streaming is not affected: CTD OBS is what feeds the show it runs.

## For the other parts

The service is `obsOf(services)` (`studio/obs.ts`):

- `identity.headersFor(req, path)`: the signed identity header for the `/obs/` proxy, with
  `config.webPort` as its target. It is signed with the OBS child's own key
  (`$DATA_DIR/obs-config/relay-identity.key`), which is another secret than the Studio's.
- `wsPassword()` and `config.wsPort`: for the local OBS link to obs-websocket. `wsPassword()` reads
  the file each time; it is `null` until CTD OBS first started. Never log it. The link is built
  (`relay/server/src/api/obs-local.ts`): while CTD OBS is `running`, the Live apps' socket
  `GET /api/v1/obs/socket` reaches it on `127.0.0.1` ([MAX-INTEGRATION.md](MAX-INTEGRATION.md) →
  The local OBS link; `relay/docs/API.md` §12.4).
- `addChildEnv(fn)`: more environment for CTD OBS, `CTD_OBS_*` only. The built-in connection
  uses it (`obsLinkOf(services).childEnv`, an `ObsRelayLinkEnv`).
- `obsLinkOf(services)` (`studio/obs-link.ts`): the built-in connection: `sync()` after a switch,
  `profile()`, `setProfile(id)`, `tokenId()`. `obsLocalOf(services)` (`media/obs-local.ts`): the
  loopback media: the marks, the keys, who is publishing.
- `status()` / `apiStatus()`: for the dashboard. `startNow()`, `stopNow()`, `restart()`,
  `setEnabled()`: what the routes above call.
- `feedsProfile(profileId)`: whether CTD OBS on this server feeds that profile (above). A part that
  changes the answer calls `serverObsFeedChanged(services)` afterwards, so every profile's go-live
  engine looks again and its dashboards are told.
- `OBS_PREFIX` (`/obs`), `OBS_SETTINGS_KEY` (`relayPro.obs`), `OBS_FIXED_ENV`, `OBS_STOP_TIMEOUT_MS`,
  `OBS_OUTPUT_LIMITS`, and the types `Obs`, `ObsStatus`, `ApiObsStatus`, `ObsHealth`, `ObsConfig`,
  `ObsChildEnv`, `ObsChildEnvVars`, `ObsRelayLinkEnv` are all exported from `studio/obs.ts`.

The names and rules shared with the other parts: [MAX-INTEGRATION.md](MAX-INTEGRATION.md).

## Tests

- `relay/server/src/studio/obs.test.ts`:
  - with a fake child process: on/off, the environment, file modes, the toggle, restarts, exit 78,
    a missing program, shutdown, health;
  - with a small stand-in child (`fixtures/fake-ctd-obs.mjs`) and its real `/healthz`.
- `relay/server/src/studio/obs-supervision.test.ts`: one group for each thing the seams page asks
  of the OBS child: off means inert, the switch and the command, the environment allow-list and its
  typed way in, the files and their modes, 30 s to stop against the Studio's 10 s, exit 78, start,
  stop and restart, nothing secret shown.
- `relay/server/src/studio/obs-health.test.ts`: the `/healthz` read against a listener that hangs,
  drips, floods, resets and answers rubbish.
- `relay/server/src/media/vertical-crop.test.ts`: when Relay makes the vertical input and when it
  stops, with a fake FFmpeg. `vertical-crop.integration.test.ts`: the same with a real MediaMTX and
  FFmpeg (720x1280 out of 1280x720; CTD OBS's own vertical output takes the input and Relay's
  picture stays away; it returns when the canvas is off again).
- `relay/server/src/studio/supervisor-output.test.ts`: the limits on a child's output.
- `relay/server/src/studio/obs.e2e.test.ts`: Relay's app with the **real stand-in CTD OBS**
  (`relay/tools/ctd-obs-stub`) as its supervised child, started through `RELAY_PRO_OBS_CMD`: off,
  on, health, a crash, a flood, stop, exit 78 (about 15 s; not on Windows).
- `relay/server/src/http/routes/system-obs.test.ts` and `system-obs-admin.test.ts`: the routes,
  `/healthz` and `GET /api/v1/status` → `obs`, with CTD OBS on and off.
- `relay/server/src/main-shutdown.test.ts`: the order of Relay's shutdown and its forced exit.
- `relay/server/src/studio/obs-link.test.ts` and `relay/server/src/api/obs-builtin.test.ts`: the
  built-in connection on a Relay as `main()` builds it: the token, its file, the three variables,
  the profile, the marks, what the token cannot do, its answers and everyone else's.
- `relay/server/src/orchestrator/server-obs-stops.test.ts`: what happens when CTD OBS stops
  during a show.
- `relay/server/src/studio/obs-media.e2e.test.ts` (`npm run e2e:max`; needs MediaMTX and FFmpeg,
  else it is skipped and says so): the whole path with the stand-in as the child: a camera into an
  extra feed, read over loopback RTSP, composited, sent over loopback SRT into both inputs.
- `relay/server/src/orchestrator/server-obs.test.ts` and
  `relay/server/src/http/routes/session-obs.test.ts`: the auto go-live rule, in the go-live engine
  and on Relay's real app.
- `relay/web/src/components/server-obs.test.tsx`: the web UI's states and words, what it asks the
  server and when, the menu item.
- `relay/server/src/http/routes/server-obs.ui.test.ts` (Chromium; skipped with `CI_NO_BROWSER=1`):
  Relay's whole web UI against Relay's real app with the stand-in CTD OBS as its child: off asks
  nothing, the reads while on, the dashboard card, the question before auto go-live is turned on,
  first paint, 1280 px and a phone, Night and Paper.
