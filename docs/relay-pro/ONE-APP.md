# Relay Max as one app: the screen list

Phase 2, item O (hub `team/plans/RELAY-MAX.md`). In Relay Max a person must never feel they are
using two programs. This page lists every screen and element that shows OBS today, on both
sides, and says what happens to each: **keep**, **move** or **hide**. Nothing is built from it
until the CTO has approved it.

- **Relay's side** (this repository): Lester. Written below.
- **CTD OBS Web's side** (supervised mode): Lucia. Her table comes into this same file.

"Max" below means: the OBS engine is in the image (item C decides how Relay knows). In Relay Pro,
which has no engine, none of the Max screens exist and everything about an OBS on the customer's
own computer stays as it is today.

## The seven rules, in short

| # | Rule |
|---|------|
| 1 | One shell: Relay's header, navigation, sign-in, status chips and design tokens only. |
| 2 | No "CTD OBS" in the Max UI. The tab is **Switcher**; the engine is "video" in messages. No separate "CTD OBS on this server" card. |
| 3 | No pairing, no links to make, no OBS stream keys. Relay owns the link and the destinations. |
| 4 | One go-live: Relay's Go live and test mode. The engine sends to Relay all the time. |
| 5 | One settings: what a person needs of OBS lives in Relay **Settings › Video**. |
| 6 | One health view: the engine's stats join Relay's health and the stream card. One place for logs. |
| 7 | Everything else of OBS stays, inside the Switcher, with Relay's look. |

## Relay's side

### Navigation and shell

| Today | Where | Max | Becomes | Rule |
|-------|-------|-----|---------|------|
| Menu item **CTD OBS** (`/obs/`), a full page load into CTD OBS Web | Relay's menu, after the Studio's pages | move | Menu item **Switcher**, in the same place. The address stays `/obs/` (it is in bookmarks and in CTD OBS Web's links); the label, the page title and every mention change. | 1, 2 |
| CTD OBS Web's page under `/obs/` draws its own header | CTD OBS Web | move | Relay's header and menu are the only ones on that page (Lucia drops her chrome; how Relay's shell is drawn there is the first open point below). | 1 |
| Brand: the app calls itself **Relay Pro** in the header, the page title, the home-screen name and on Overlay's pages | Everywhere | move | **Relay Max** in Max, **Relay Pro** in Pro. One answer from the server decides it (item C). | 1 |
| Sign-in to `/obs/` with Relay's session; signed out goes to Relay's sign-in | Relay's proxy | keep | Unchanged. | 1 |
| "CTD OBS is not available" answer of the proxy (502, with the state) | `/obs/` while the engine is down | move | Relay's own page inside the shell: "Video is starting" or "Video is not running", with **Restart video** for an admin. No "CTD OBS". | 2, 6 |

### Dashboard

| Today | Where | Max | Becomes | Rule |
|-------|-------|-----|---------|------|
| Card **CTD OBS on this server** (subtitle Relay Max): state badge, frame rate, CPU, skipped frames, restarts, rendering, both outputs with their targets, notes, **Open CTD OBS**, **Restart CTD OBS** | Dashboard, its own card | hide | The card is gone. Its parts move as the next four rows say. | 2, 6 |
| State badge and state sentence ("Starting CTD OBS…", "OBS inside CTD OBS crashed…") | That card | move | A **Video** chip in Relay's status chips (Running, Starting, Restarting, Stopped, Problem), with the sentence in the health view: "Video is starting", "Video stopped. Restart video to run it again." | 2, 6 |
| Frame rate (drawn and sent), CPU, skipped frames, restarts, "Software rendering (no graphics card)" | That card | move | Relay's **health view**, a Video group next to the server's own numbers. The frames-drawn warning ("26.3 fps drawn, 30 fps sent") also shows on the landscape stream card, where the frame rate is read. | 6 |
| Outputs: "Landscape output → Landscape of *profile*", "Vertical output → …", "Vertical made by Relay from landscape", the 720p-camera notes | That card | move | Onto the two **feed cards** of the profile the engine feeds: each says where its picture comes from ("From the Switcher", or "Made by Relay from the landscape picture (no graphics card)"). The camera notes go to Settings › Video next to the vertical switch. | 3, 5, 6 |
| **Open CTD OBS** | That card | hide | The menu's Switcher item is the way in. | 2 |
| **Restart CTD OBS** with its question | That card | move | **Restart video**, in the health view's Video group and in Settings › Video. Same question, reworded: "Restart video? The live show loses its picture until it is back…" | 2, 6 |
| Feed card line "Linked to CTD OBS on this server. Another OBS with this profile's stream key is refused here…" with **Unlink** / **Link to CTD OBS** | Each feed card of the fed profile | hide | Nothing to link in Max: the engine feeds the profile's inputs, always. Sending from an outside OBS instead is the second open point below. | 3 |
| Auto go-live for the fed profile: off by default, a question with a code before it is turned on, help text naming CTD OBS | Dashboard, Go live area | keep | Kept as it is (it is what keeps a restart from starting a show). Reworded: "Video is sent all the time, so Relay doesn't go live by itself…" | 2, 4 |
| "Start the vertical stream in CTD OBS." hint on an offline vertical feed | Feed card | move | "Turn on the vertical canvas in Settings › Video." | 2, 5 |
| Guest feeds card: "…for CTD OBS to use as a source (CTD Relay Feed)" | Dashboard | keep | Kept. Reworded: "…to use as a source in the Switcher." | 2 |
| Guest route refused: "Relay makes Vertical of *profile* from its landscape input, because CTD OBS on this server has no graphics card. Unlink that input…" | Guest feeds | move | "…because this server has no graphics card." The way out is the vertical switch in Settings › Video, not Unlink. | 2, 3 |

### Settings

| Today | Where | Max | Becomes | Rule |
|-------|-------|-----|---------|------|
| Tab **OBS**: "Stream to this server" (server address and stream keys to copy into OBS), "Main output (landscape)", "Vertical (Aitum Vertical)", "Recommended encoder settings" | Settings › OBS | hide | Hidden in Max: no stream keys, nothing to copy. In Relay Pro the tab stays as it is. (See the second open point.) | 3 |
| Card **CTD OBS on this server**: the switch "Run CTD OBS on this server", its state, which profile it feeds, **Restart CTD OBS** | Settings › OBS | move | New tab **Settings › Video**. No on/off switch in Max (the engine is the product); the profile it feeds and Restart video stay. | 2, 5 |
| Nothing today: canvas size and fps, encoder and bitrate, audio, the vertical canvas switch with its no-graphics-card warning live only in CTD OBS Web's own settings | CTD OBS Web | move | **Settings › Video** in Relay, read and written through the plugin (the third open point). The vertical switch carries the notes that are on the card today ("A 720p camera is the supported setup without a graphics card."). | 5 |
| OBS Profiles and Scene Collections | CTD OBS Web | hide | Follow Relay's profiles by themselves; no panel. (Lucia's side.) | 5 |
| The OBS control card (how phone apps reach OBS through Relay: address, port, password, **Test**) | Settings › API | hide | Hidden in Max: Relay reaches the engine by itself. The test sentence "Connected to …, the CTD OBS running on this server" goes with it. In Relay Pro it stays. | 3 |
| "OBS webhook" card (for an OBS script or a Stream Deck) | Settings › OBS | hide | Hidden in Max: the engine tells Relay itself. In Relay Pro it stays. | 3 |
| API tokens list: a built-in token marked as issued for "CTD OBS on this server" | Settings › API | keep | Kept, reworded: "…or the video engine of this server." | 2 |
| SRT encryption, remote access, HTTPS, transcoding, users | Settings | keep | Unchanged. | |

### Health and logs

| Today | Where | Max | Becomes | Rule |
|-------|-------|-----|---------|------|
| `GET /api/system/obs` (state, health, `verticalFromLandscape`) and `obs` in `GET /api/v1/status` | API | keep | The API keeps its names: apps read them. Only what a person sees changes. | |
| Relay's health (`/healthz`, Settings › About, the server's own numbers) says nothing of the engine | Relay | move | The Video group: state, fps drawn and sent, render time (when the plugin reports it), skipped frames, CPU, "Software rendering (no graphics card)", restarts. | 6 |
| The engine's log lines are in Relay's log already (`mod: obs`) | Server log | keep | One place, as now. CTD OBS Web's own log view is Lucia's side. | 6 |
| Any place that names who feeds an input (the source `ctd-obs-server`: feed cards, a show's report) | Dashboard, Reports | keep | Kept. The API value stays; a person reads "the Switcher". | 2 |

### Overlay's pages (the Studio)

| Today | Where | Max | Becomes | Rule |
|-------|-------|-----|---------|------|
| The Studio's OBS page: connections to an OBS, scenes per connection | `/studio/` | keep | In Max the built-in connection to the engine is the only one shown, named "Switcher"; no "add a connection". In Relay Pro unchanged. | 2, 3 |
| Overlay pages call the app "Relay Pro" | `/studio/` | move | The same brand answer as Relay's own pages. | 1 |

## Open points for the CTO

1. **How Relay's shell is drawn on the Switcher page.** Proposed: the Switcher stays CTD OBS Web's
   own page at `/obs/`, without its chrome, and draws Relay's header and menu the way Overlay's
   pages do today (the shell answer Relay already serves, the same stylesheet tokens). No
   iframe: a page in a frame would need its own scrolling and focus handling on a phone.
2. **Sending from an outside OBS in Max.** Today an admin can unlink an input and send to it from
   another OBS with the profile's stream key. Rule 3 says no stream keys in Max. Proposed: gone
   from the Max UI entirely; the inputs of the fed profile are the engine's. A second profile fed
   from an outside OBS stays possible only in Relay Pro. Say if Max must keep that for a second
   profile.
3. **Settings › Video needs the plugin.** Reading and writing canvas, encoder, bitrate, audio and
   the vertical switch from Relay needs requests the plugin may not have yet. Until Lucia names
   them, Settings › Video shows what Relay already knows (the vertical switch's state, the
   renderer, the frame rates) and Restart video.
4. **The word.** "Switcher" for the tab and "video" for the engine, as the plan says. Juan can
   rename the tab; it is one constant.

## CTD OBS Web's side

Lucia's table comes here: each panel and control of CTD OBS Web in supervised mode, with keep,
move or hide.

## Build order once approved

1. The brand and the "is this Max" answer (item C), because every row above depends on it.
2. Wording: no "CTD OBS" anywhere a person reads, in Max.
3. The Switcher item and the proxy's own "video is not running" page.
4. The Video group in the health view and the Video chip; the card goes.
5. Settings › Video; the OBS tab, the remote-control card and the webhook card hide in Max.
6. Feed cards: the source lines; the link lines go.
7. A walkthrough at desktop and phone width, from sign-in to a test-mode live and back.
