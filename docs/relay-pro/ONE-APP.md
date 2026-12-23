# Relay Max as one app: the screen list

Phase 2, item O (hub `team/plans/RELAY-MAX.md`). In Relay Max a person must never feel they are
using two programs. This page lists every screen and element that shows OBS today, on both
sides, and says what happens to each. Nothing is built from it until the CTO has approved it.

- **Relay's side** (this repository): Lester writes and builds it.
- **CTD OBS Web's side** (supervised mode, the page under `/obs/`): Lucia writes and builds it.
  Her tables are copied here from the hub's `team/plans/RELAY-MAX-SCREENS.md` (67dfb36), with a
  column added for where each moved thing lands in Relay. This file is the one source from now on.

**Keep**: it stays where it is. **Move**: the function goes to another screen and disappears
here. **Hide**: gone in Max, with nothing in its place, because Relay already owns it.

"Max" means the OBS engine is in the image (item C decides how Relay knows). In Relay Pro, which
has no engine, none of the Max screens exist, and everything about an OBS on the customer's own
computer stays as it is today. Standalone CTD OBS Web (desktop CTD OBS's own web UI) also keeps
every screen.

## Since 22 December 2026: one screen runs the show

[ONE-SCREEN.md](ONE-SCREEN.md) changed **where** things are in Relay Max: five menu items (Studio,
Shows, Library, Reports, Settings) in place of fourteen, with the dashboard, Live, OBS and
Chat as one screen, the **Studio**, at `/`. The seven rules below hold as they are, and so does what
each table decides to keep, move or hide. Where a table names a place, read it so:

| In the tables below | Where it is now |
|---|---|
| Dashboard | The **Studio** (`/`) runs the show; the feed cards, the ingest details and the numbers are at `/status`, one click from the header's status chip |
| Record, "next to Go live" on the dashboard | The Studio's top bar, next to Go live |
| The page **OBS** (`/obs/`), a menu item before | No item of its own: the Studio's left and middle columns. The address still opens |
| The Studio, meaning Overlay's pages (`/studio/`) | **Overlays**, **Templates** and **Media** in the Library; **Overlays** and **Connections** in Settings. "The Studio" is the one screen now, and nothing else |
| Recordings page, Assets | Tabs of the **Library** (`/library`) |
| Destinations, Accounts, My account | Sections of **Settings** |

Relay Pro has none of this: its menu and pages are what they were.

### The first start

An admin who opens a new Relay Max gets a short guide in place of an empty Studio
(`relay/web/src/pages/FirstStartPage.tsx`): choose a template for the first overlay, add a camera
(the address and key to put into it; the page waits and says when the picture arrives), choose where
the show goes, and the Studio opens with a scene that has the camera and the overlay in it. Every
step can be skipped, and so can the whole guide. It shows until an admin has finished
or skipped it, and to admins only. Only a server that was set up (its first admin account made) on a
version that has the guide shows it; one that was set up before and then updated never shows it by
itself. **Open the set-up guide** in Settings › General opens it on either.

The server decides this once and keeps it, with what was done or skipped (`GET`/`PUT /api/system/first-start`, admins only;
`404` in Relay Pro), so it is not asked again in another browser.

### Names a person reads

- **A source** has a plain name, never its kind's own: a camera is what it was called when it was
  added ("Stage camera"), a web page is "Web page". Written once, in `relay/shared/source-names.ts`.
- **The words Relay Max never says**, on any page, in any message, title, tooltip or example: the
  engine's name (CTD OBS), "the OBS", "Switcher", "CTD Relay", "CTD Overlay", "Relay Pro", "plugin",
  and an example address that could be somebody's own. Three tests read them: `relay/scripts/max-words.test.ts` (every string in the
  source that Relay Max can show, the server's messages included; there "OBS" is written with
  `SWITCHER`, so it is never the OBS of Relay Pro's sentences),
  `relay/server/src/http/routes/max-words.ui.test.ts` (every page and Settings tab in a browser) and
  `overlay/test/ui-relay-max-words.test.js` (every overlay page in a browser).
- **Relay's log, the engine's log and the audit log** are shown in those words too
  (`relay/server/src/max-words.ts`). The log on the container's output keeps the programs' own names,
  for whoever runs the server.

## The seven rules, in short

| # | Rule |
|---|------|
| 1 | One shell: Relay's header, navigation, sign-in, status chips and design tokens only. |
| 2 | No "CTD OBS" in the Max UI. What puts the picture together is **OBS**, with no article (the owner's word since 23 December 2026; it was "the Switcher"); the engine is "video" in messages. No separate "CTD OBS on this server" card. |
| 3 | No pairing, no links to make, no OBS stream keys. Relay owns the link and the destinations. |
| 4 | One go-live: Relay's Go live and test mode. The engine sends to Relay all the time. |
| 5 | One settings: what a person needs of OBS lives in Relay **Settings › Video**. |
| 6 | One health view: the engine's stats join Relay's health and the stream card. One place for logs. |
| 7 | Everything else OBS has stays on its own page, with Relay's look. |

## New in Relay for Max

Four things do not exist in Relay today and are built for Max. The tables below point at them.

| New | Where | What it holds |
|-----|-------|---------------|
| **Settings › Video** | A Settings tab, admins | Canvas size and frame rate, encoder and bitrate, audio, the vertical canvas switch with its no-graphics-card notes, recording format and quality, which profile OBS feeds, **Restart video**. |
| **Settings › Health and logs** | A Settings tab, admins | A Video group (state, frames drawn and sent, render time, lag, skipped frames, CPU, memory, "Software rendering (no graphics card)", restarts) and one log view: Relay's log and the video engine's, with addresses and keys masked. |
| **Video chip** | Relay's status chips in the header, everyone | Running, Starting, Restarting, Stopped or Problem. For an admin it opens Settings › Health and logs. |
| **Record** | Dashboard, next to Go live, admins and operators | Start, stop, pause and resume a recording, with its running time. A recording that stands still or won't stop is said there, with Restart video ([OBS.md](OBS.md) → Record). |

## Relay's side

### Navigation and shell

| Today | Where | Max | Becomes | Rule |
|-------|-------|-----|---------|------|
| Menu item **CTD OBS** (`/obs/`), a full page load into CTD OBS Web | Relay's menu, after the Studio's pages | move | Menu item **OBS**, in the same place. The address stays `/obs/` (it is in bookmarks and in CTD OBS Web's own links); the label, the page title and every mention change. | 1, 2 |
| Brand: the app calls itself **Relay Pro** in the header, the page title, the home-screen name and on Overlay's pages | Everywhere | move | **Relay Max** in Max, **Relay Pro** in Pro. One answer from the server decides it (item C), and the OBS page reads the same answer. | 1 |
| Sign-in to `/obs/` with Relay's session; signed out goes to Relay's sign-in | Relay's proxy | keep | Unchanged. | 1 |
| The proxy's answer while the engine is down (502 with the state, as data) | `/obs/` | move | Relay's own page inside the shell: "Video is starting" or "Video is not running", with **Restart video** for an admin. | 2, 6 |

### Dashboard

| Today | Where | Max | Becomes | Rule |
|-------|-------|-----|---------|------|
| Card **CTD OBS on this server** (subtitle Relay Max): state, frame rate, CPU, skipped frames, restarts, rendering, both outputs with their targets, notes, **Open CTD OBS**, **Restart CTD OBS** | Dashboard, its own card | hide | The card is gone. Its parts move as the next four rows say. | 2, 6 |
| State badge and state sentence ("Starting CTD OBS…", "OBS inside CTD OBS crashed…") | That card | move | The **Video chip**, and the sentence in Settings › Health and logs: "Video is starting", "Video stopped. Restart video to run it again." | 2, 6 |
| Frame rate (drawn and sent), CPU, skipped frames, restarts, "Software rendering (no graphics card)" | That card | move | Settings › Health and logs. The frames-drawn warning ("26.3 fps drawn, 30 fps sent") also shows on the landscape feed card, where the frame rate is read. | 6 |
| Outputs: "Landscape output → Landscape of *profile*", "Vertical output → …", "Vertical made by Relay from landscape", the 720p-camera notes | That card | move | Onto the two **feed cards** of the profile OBS feeds: each says where its picture comes from ("From OBS", or "Made by Relay from the landscape picture (no graphics card)"). The camera notes go to Settings › Video, next to the vertical switch. | 3, 5, 6 |
| **Open CTD OBS** | That card | hide | The menu's OBS item is the way in. | 2 |
| **Restart CTD OBS** with its question | That card | move | **Restart video**, in Settings › Health and logs and Settings › Video. The same question, reworded: "Restart video? The live show loses its picture until it is back…" | 2, 6 |
| Feed card line "Linked to CTD OBS on this server. Another OBS with this profile's stream key is refused here…" with **Unlink** / **Link to CTD OBS** | Each feed card of the fed profile | hide | Nothing to link in Max: OBS feeds the profile's inputs, always. (Open point 2.) | 3 |
| Auto go-live for the fed profile: off by default, a question with a code before it is turned on, help text naming CTD OBS | Dashboard, Go live area | keep | Kept as it is: it is what keeps a restart from starting a show. Reworded: "Video is sent all the time, so Relay doesn't go live by itself…" | 2, 4 |
| "Start the vertical stream in CTD OBS." hint on an offline vertical feed | Feed card | move | "Turn on the vertical canvas in Settings › Video." | 2, 5 |
| Guest feeds card: "…for CTD OBS to use as a source (CTD Relay Feed)" | Dashboard | keep | Kept, reworded: "…to use as a source in OBS." | 2 |
| Guest route refused: "Relay makes Vertical of *profile* from its landscape input, because CTD OBS on this server has no graphics card. Unlink that input…" | Guest feeds | move | "…because this server has no graphics card." The way out is the vertical switch in Settings › Video, not Unlink. | 2, 3 |
| Any place that names who feeds an input (the source `ctd-obs-server`: feed cards, a show's report) | Dashboard, Reports | keep | Kept. The API value stays; a person reads "OBS". | 2 |

### Settings

| Today | Where | Max | Becomes | Rule |
|-------|-------|-----|---------|------|
| Tab **OBS**: "Stream to this server" (server address and stream keys to copy into OBS), "Main output (landscape)", "Vertical (Aitum Vertical)", "Recommended encoder settings" | Settings › OBS | hide | Hidden in Max: no stream keys, nothing to copy. In Relay Pro the tab stays as it is. (Open point 2.) | 3 |
| Card **CTD OBS on this server**: the switch "Run CTD OBS on this server", its state, which profile it feeds, **Restart CTD OBS** | Settings › OBS | move | **Settings › Video**. No on/off switch in Max (the engine is the product); the profile it feeds and Restart video stay. | 2, 5 |
| The OBS control card (how phone apps reach OBS through Relay: address, port, password, **Test**) | Settings › API | hide | Hidden in Max: Relay reaches the engine by itself, and phone apps reach it through Relay as now. In Relay Pro it stays. | 3 |
| "OBS webhook" card (for an OBS script or a Stream Deck) | Settings › OBS | hide | Hidden in Max: the engine tells Relay itself. In Relay Pro it stays. | 3 |
| API tokens list: a built-in token marked as issued for "CTD OBS on this server" | Settings › API | keep | Kept, reworded: "…or the video engine of this server." | 2 |
| SRT encryption, remote access, HTTPS, transcoding, users | Settings | keep | Unchanged. | |

### Health, logs and the API

| Today | Where | Max | Becomes | Rule |
|-------|-------|-----|---------|------|
| `GET /api/system/obs` (state, health, `verticalFromLandscape`) and `obs` in `GET /api/v1/status` | API | keep | The API keeps its names: apps read them. Only what a person sees changes. | |
| Relay's UI has no page for the server's own health and no log view | Relay | move | Settings › Health and logs (new, see above). | 6 |
| The engine's log lines are already in Relay's server log (`mod: obs`) | Server log | keep | One place, as now; the new log view reads it and the engine's own log. | 6 |

### Overlay's pages (the Studio)

| Today | Where | Max | Becomes | Rule |
|-------|-------|-----|---------|------|
| The Studio's OBS strip and page: connections to an OBS, scenes per connection | `/studio/` | keep | In Max the built-in connection to the engine is the only one shown, named "OBS"; no "add a connection". In Relay Pro unchanged. | 2, 3 |
| Overlay's pages call the app "Relay Pro" | `/studio/` | move | The same brand answer as Relay's own pages. | 1 |
| Overlay's pages say "OBS" for what shows the overlays ("paste it into an OBS browser source", "Role in OBS", "Follow OBS", "OBS scenes", "converted for OBS", "Works with OBS 30 or newer") | `/studio/` | move | "OBS" in Max too, the one inside it, by the word in the header's answer (`words.switcher`); what is only true of an OBS on a person's own computer (the plugin, "whose OBS") is said another way: `overlay/src/ui/names.js` has the word for each place in a sentence. A template's "Works with OBS…" line is not shown. In Relay Pro and at Overlay's own address unchanged. **Built.** | 2 |
| Overlay's server names the other half and itself: the connection "Relay Pro (built in)", its connector "CTD Relay", "sign in to Relay Pro", the templates' "Made by CTD Overlay" | `/studio/`, the log | move | The product's name, which Relay gives Overlay at start (`SKP_PRODUCT_NAME`, [STUDIO.md](STUDIO.md)): "Relay Max (built in)", "Relay Max · feeds chat…". In Relay Pro the connector is "Relay Pro", never "CTD Relay". **Built.** | 1 |

## CTD OBS Web's side (Lucia)

Supervised mode only (`config.json` → `supervised: true`). The last column says where a moved
thing lands in Relay.

### Chrome

| Today (supervised) | Max | Rule | Lands in Relay |
|--------------------|-----|------|----------------|
| Relay's header, drawn by the page itself from `GET /api/pro/shell` (`js/shell/relay-shell.js`) | keep (open point 1) | 1 | Relay serves the same answer, with the item named OBS and the brand Relay Max. |
| Its own bar under the header: Start streaming, Start recording, stats strip, connection chip, keyboard help, sign out | hide the bar; each item is below | 1 | |
| "Back to CTD Relay" link | hide | 1 | Relay's menu does it. |
| Sign-in page | hide (already never shown supervised) | 1 | Relay's sign-in. |
| Start streaming / Stop streaming | hide | 4 | Go live is Relay's; the engine always sends. |
| Start / Stop / Pause recording | move | 4 | **Record** on the dashboard. |
| Stats strip (CPU, fps, render lag, encode lag, kb/s, dropped) | move | 6 | Settings › Health and logs. Bitrate and frame rate per stream are on Relay's feed and destination cards already. |
| Connection chip (Connected / Reconnecting) | move | 2, 6 | The **Video chip**. |
| Keyboard shortcuts help (`?`) | keep, as an OBS control | 7 | |

### Programme area and docks

| Today | Max | Rule | Lands in Relay |
|-------|-----|------|----------------|
| Program / Preview, studio mode, T-bar | keep | 7 | |
| Scenes, Sources (with Add, context menus, Properties) | keep | 7 | |
| Audio mixer, Advanced Audio Properties | keep | 7 | |
| Scene Transitions, Studio settings | keep | 7 | |
| Filters, Transform | keep | 7 | |
| Controls: Studio Mode toggle, Replay buffer (start, save) | keep (open point 5) | 7 | |
| Controls: stream time, bitrate, dropped frames, congestion | move | 6 | Relay's feed cards and destination cards, which show time live, bitrate and frame rate per stream already; dropped frames and congestion of the engine's own send go to Settings › Health and logs. |
| Controls: Pause Recording | move | 4 | **Record** on the dashboard. |
| Controls: Settings button | hide (Settings is split below) | 5 | |

### CTD panels

| Today | Max | Rule | Lands in Relay |
|-------|-----|------|----------------|
| CTD Relay (pairing, already read-only in Max) | hide | 3 | |
| Outputs to Relay | hide | 3 | Relay owns the link and the destinations. |
| Feeds (Relay Feed sources, sync groups, nudges) | keep | 7 | It is how cameras become sources. |
| Vertical: the canvas, its scenes and sources | keep | 7 | |
| Vertical: the on/off switch and its no-graphics-card warning | move | 5 | Settings › Video, with the same warning text. |

### Settings

| Today | Max | Rule | Lands in Relay |
|-------|-----|------|----------------|
| General (language, confirmations, projectors…) | hide | 5 | Relay's own preferences cover what matters. |
| Stream (server, key) | hide | 3 | Already locked "Set by Relay". |
| Output: encoder, bitrate, keyframes, preset | move | 5 | Settings › Video. |
| Output: recording format, quality, path | move | 5 | Settings › Video, a Recording group. No path to set: recordings go to the image's recordings folder (open point 7). |
| Audio: sample rate, channels | move | 5 | Settings › Video. |
| Video: base and output size, frame rate | move | 5 | Settings › Video. |
| Hotkeys | keep, as a panel of its own in OBS (open point 6) | 7 | |
| Advanced (process priority, colour, network) | hide | 5 | Not in Relay either, unless asked for. |
| Profiles, Scene Collections | hide | 5 | They follow Relay's profiles; the plugin binds them. |

### Other panels

| Today | Max | Rule | Lands in Relay |
|-------|-----|------|----------------|
| Stats (fps, render time, skipped, CPU, "Software rendering (no GPU)") | move | 6 | Settings › Health and logs. |
| Logs | move | 6 | Settings › Health and logs, the one log view. |
| Outputs (OBS's own list: start or stop any output) | hide | 4 | |

### Words

In supervised mode no text says "CTD OBS". The engine is "video": "Video is starting",
"Restart video", "Video isn't responding". Each side lists every changed string in its build PR.

## The seam: what the engine gives Relay

Lucia builds these on CTD OBS Web's server, behind the same signed identity as `/obs/`. Relay's
server calls them over loopback; the browser never does. Shapes agreed between us, open to the
CTO's changes before either side builds.

| Call | Shape | Relay uses it for |
|------|-------|-------------------|
| `GET /api/video` | As built: `{ video: { baseWidth, baseHeight, outputWidth, outputHeight, fpsNum, fpsDen }, encoder: { mode: "simple" \| "advanced", id, bitrateKbps, preset, keyframeSec }, audio: { sampleRate, channels }, recording: { format, quality, formats: [{ value, label }], qualities: [{ value, label }] }, vertical: { enabled, warning, width, height } \| null, sending: { landscape, vertical, recording }, resetNeeded: { video, encoder, audio, recording, verticalSize, verticalEnabled } }`. `resetNeeded` says what each group needs before it can change: `stop` (nothing sending and no recording running), `stop-vertical`, `stop-recording`, `restart` or `none`, so Relay can warn before Save while `sending` is true. `recording.quality` is null and `qualities` empty in Advanced output. | Settings › Video. |
| `PUT /api/video` | Any part of the same shape (admins). Every value is checked first (400 `{ error, group }`). 200 `{ applied: true, groups, restartNeeded, video }`. 409 `{ error, group, groups }` when the change needs the show stopped: the words are for the person as they are, and nothing changes until they stop it. Nothing is ever stopped to apply a change. The vertical switch needs no stop. The 409 is the backstop behind the warning. | Settings › Video. |
| `/healthz`, more fields | `renderTimeMs`, `renderLagged`, `encodeLagged`, `memoryMb`, `record: { active, paused, timecode }` with the last file's name (never its path) and, wanted, `bytes` (what it has written to the recording so far: Relay notices a recording that stands still by it, and by `timecode` until the engine reports it), next to today's `fps`, `fpsTarget`, `cpu`, `skippedFrames`, `renderer`, `rendererName`, `verticalCanvas`, `outputs` | The Video chip, Settings › Health and logs, Record. |
| `POST /api/record` | `{ action: "start" \| "stop" \| "pause" \| "resume" }`. No path from Relay: the engine records into the image's recordings folder (`CTD_OBS_RECORDINGS_DIR`). | Record. |
| `GET /api/logs?tail=N` | The engine's current log as plain text, one line each with its time, addresses and keys masked | The one log view. |

The signal for "supervised" is the existing flag (`config.json`, `supervised: true`). Nothing new
from Relay.

## Open points for the CTO

1. **Who draws the header on the OBS page.** Both of us recommend: the page stays CTD OBS
   Web's own document at `/obs/` and goes on drawing Relay's header from `/api/pro/shell`, as
   today, with its own bar gone and the item named OBS. One document, so hotkeys, focus and
   phone scrolling keep working. The other way (Relay hosts a page and embeds `/obs/` in a
   frame) costs those.
2. **Sending from an outside OBS in Max.** Today an admin can unlink an input and send to it from
   another OBS with the profile's stream key. Rule 3 says no stream keys in Max. Proposed: gone
   from the Max UI entirely; the inputs of the fed profile are OBS's, and that stays a
   Relay Pro thing. Say if Max must keep it for a second profile.
3. **No on/off switch for the engine in Max.** Proposed: the engine is always on in Max; today's
   switch "Run CTD OBS on this server" goes, Restart video stays.
4. **The words.** "Switcher" for the tab and "video" for the engine, as the plan says. One
   constant each; Juan can rename the tab. **Renamed on 23 December 2026:** the tab is "OBS".
5. **Replay buffer.** Lucia recommends it stays in OBS (it is one of its functions). The
   other way is to make it Relay's, like recording.
6. **Hotkeys.** Lucia recommends they stay as a panel of their own in OBS. The other way is Relay's
   Settings.
7. **Listing and downloading recordings.** Record starts and stops them, and they land in the
   image's recordings folder. A page to list and download them is not in this list: it is a
   separate piece of work if Juan wants it (the engine already reports the last file's name for
   it). **Wanted, and built as item V:** the Recordings page ([OBS.md](OBS.md) → Recordings).

## Build order once approved

Relay's side:

1. The brand and the "is this Max" answer (item C), because every row above depends on it.
   **Built:** `RELAY_EDITION` ([OBS.md](OBS.md) → Relay Pro or Relay Max). Relay Pro has nothing of
   the engine; Relay Max is named so on every page. The engine's own on/off switch is still there
   in Max until step 5 takes it away.
2. Wording: no "CTD OBS" anywhere a person reads, in Max.
   **Built:** the two words are `SWITCHER` and `VIDEO` in `relay/shared/words.ts`; the menu item is
   OBS ([OBS.md](OBS.md) → The words a person reads). What Settings says about an OBS on a
   person's own computer goes with those screens in step 5.
3. The OBS item and the proxy's own "video is not running" page.
   **Built:** the item came with step 2; the page is Relay's own at `/obs/`
   ([OBS.md](OBS.md) → At `/obs/` while OBS can't be shown).
4. The Video chip and Settings › Health and logs (first with today's `/healthz`, then the new
   fields and the log view when the engine has them); the dashboard card goes.
   **Built:** [OBS.md](OBS.md) → The Video chip and Settings › Health and logs. The card's
   outputs and notes are on the Video card there until steps 5 and 6 give them their last place.
5. Settings › Video (first with what Relay knows today plus Restart video, then `GET/PUT
   /api/video`); the OBS tab, the OBS control card and the webhook card hide in Max.
   **Built:** [OBS.md](OBS.md) → Settings › Video, and On and off (Relay Max runs video always;
   `RELAY_PRO_OBS=0` is the one way without). The recording's format and quality came with the
   engine's `recording` group (ctd-obs #129). The notes for a server without a graphics card are
   next to the vertical switch; they leave the Video card of Health and logs with step 6.
6. Feed cards: the source lines; the link lines go.
   **Built:** [OBS.md](OBS.md) → The feed cards of the profile OBS feeds. The outputs and
   the no-graphics-card notes have left the Video card of Health and logs. One thing kept: an
   input that was unlinked before (or over the API) says so, with a button for an admin to give
   it back to OBS, so no server is left with an input nobody can get back.
7. Record on the dashboard, when `POST /api/record` exists.
   **Built:** [OBS.md](OBS.md) → Record. It is a row under Go live in the stream status card (the
   row with Test mode and Go live has no room for a running time and two buttons on a phone).
   A recording the engine says is running while nothing is written, or after a stop it took, is
   said there in words with Restart video (OBS.md → A recording that stands still or won't stop).
8. A walkthrough at desktop and phone width, from sign-in to a test-mode live and back.
   **Built:** `relay/server/src/http/routes/walkthrough.ui.test.ts` walks it in Chromium at 1280
   and 390 px with the stand-in engine: sign in, the dashboard, OBS from the menu,
   Settings › Video, Settings › Health and logs, then Record, Test mode, Go live, End stream.
   On every stop: the product is Relay Max, the engine is never named, nothing scrolls sideways,
   no page error. `WALK_SHOTS_DIR=<folder>` saves a picture of each stop. It found one line that
   sent a Relay Max user to "OBS" (under the status, with auto go-live on); that line now says
   "video". The same walk on the real image is the Runner's.

CTD OBS Web's side (Lucia): drop the bar, hide what the tables hide, the four calls of the seam,
and the words.
