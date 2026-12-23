# Relay Max: one screen runs the show

Decided by Juan on 22 December 2026 after the first look at Relay Max: it felt like three programs
listed in one menu. This is how Relay Max works instead. The Studio screen and the first start are
**Relay Max only** (Relay Pro has no video engine). The short menu, the Library and the one Settings
are Relay Pro's too since 23 December 2026: see [Relay Pro](#relay-pro) below. The rules of
[ONE-APP.md](ONE-APP.md) still hold (one name, "OBS" and "video", never the engine's own name).

## The menu: five items

| Item | Address | What it is | Replaces |
|---|---|---|---|
| **Studio** | `/` | The one screen that runs a show | Dashboard, Live, OBS, Chat |
| **Shows** | `/studio/#/shows` | A show remembers its scenes, overlays and where it goes | Shows |
| **Library** | `/library` | Overlays, Templates, Media, Assets, Recordings, as tabs of one page | five menu items |
| **Reports** | `/reports` | As today | Reports |
| **Settings** | `/settings` | One Settings: its sections include Destinations, Accounts, Connections, the overlay settings and My account | two Settings pages and four menu items |

Every old address keeps working (overlay addresses are permanent; a bookmark to `/chat`,
`/destinations`, `/obs/` and so on still opens something sensible). The header is the same on every
page: the same items, the same chips, the same height, on a desktop and on a phone. On a window wider
than 1100 px it is one row of 48 px with the menu in it, so the picture gets the rest
([STUDIO.md](STUDIO.md) → The page frame).

What the old dashboard showed that the Studio does not (ingest details, the feed cards, numbers)
is one click from the header's status chip, at `/status`.

## The Studio screen

OBS **is** the Studio (the owner, on the first build: "Advanced mode should be the
default. This software is not for the faint of heart"). Relay's own controls are docks around it.

```
[Relay Max] Studio Shows Library Reports Settings      [Main v] [Video running] [Offline] [account]
[Offline]            [Test mode] [Go live] [Record] [Recordings]          [Full OBS | Simple view]
+-------------------------------------------------------------------+-----------------------------+
|                                                                   | Overlays | Chat | Going to  |
|   OBS: big picture, scenes, sources, mixer, transitions,          |  Lower third       ON AIR   |
|   transform, filters, hotkeys, vertical canvas                    |  Scoreboard        Show     |
|                                                                   | CAMERAS   Stage camera ●    |
+-------------------------------------------------------------------+-----------------------------+
  version · licences and source
```

- **As high as the window**, edge to edge, and the page never scrolls.
- **One slim bar** (at most 48 px on a wide window): how the show is, Test mode, Go live or End,
  Record with its time, and the view.
- **OBS** fills the rest: the engine's own page in a frame ([OBS.md](OBS.md), "The full OBS page in
  the Studio"). While video is off, starting or not answering, that is said in its place.
- **The dock on the right**: Overlays, Chat, Going to and the cameras. It takes its room from
  OBS and never covers it. Open by itself from 1600 px; below, a thin rail. Its edge is dragged
  (or moved with the arrow keys). Open or closed, how wide, and which view: remembered per person, in
  their browser.
- **Simple view**, for someone who only runs the show: Preview and Program as large as the window
  lets them (side by side from 1100 px, one over the other below), and under them the scenes, what is
  in the chosen one (**+ Add…**: camera, overlay, media, other) and the sound. On a phone it is what
  opens, with tabs under the pictures; the full OBS page is one tap away.

Nobody copies an address to show an overlay. Nobody reads a source's internal name: a camera is
"Stage camera", never "Ctd Relay Feed Source".

## The first start

After the one-time setup, a short guide instead of an empty page: choose a template pack, add a
camera (the ingest details to copy, and it waits until the camera arrives), choose where the show
goes (can be skipped), and you are in the Studio with a scene that already has the camera and one
overlay in it. A clock starts as the time of day where the person is, so there is something to see. It
can be skipped at every step and opened again from Settings.

## Relay Pro

Asked by Juan on 23 December 2026: Relay Max's menu and Settings were cleaner and easier to use than
Relay Pro's twelve items and row of fifteen tabs, so Relay Pro has the same.

| Item | Address | What it is | Replaces |
|---|---|---|---|
| **Dashboard** | `/` | As before | Dashboard |
| **Live** | `/studio/#/live` | As before | Live |
| **Chat** | `/chat` | As before | Chat |
| **Shows** | `/studio/#/shows` | As before | Shows |
| **Library** | `/library` | Overlays, Templates, Media and Assets, as tabs of one page | four menu items |
| **Reports** | `/reports` | As before | Reports |
| **Settings** | `/settings` | One Settings, its sections in a list beside the page | Settings, Destinations, Accounts, My account |

- Relay Pro has no Studio screen to hold Live and Chat, so they stay items of the menu.
- The sections of Settings are in the same groups as Relay Max's, with **OBS** (OBS setup,
  Transcoding) where Relay Max has **Picture**: Streaming (Destinations, Accounts, Streaming
  profiles, Spotify), OBS, Overlays (Overlays, Connections), Server, You (My account). Basic chat
  overlay is listed only while the overlay pages are off: with them on, a chat overlay is made from
  the Chat template, and its page is reached from Overlays.
- The menu is the same for everyone. Someone who is not an admin has a Settings too: the overlays'
  two sections and their own account.
- While the overlay pages are off there is no Library: Assets is an item of the menu, as before.
- The Library has no Recordings (Relay Pro records in OBS). `/status`, `/recordings` and `/obs/`
  are no addresses of Relay Pro's. An unknown address still opens the dashboard.
- Every old address opens the page it always did.

## Who builds what (four branches into `studio`)

| Part | Owns |
|---|---|
| **shell** | The five-item menu and header on every page (Relay's and the overlay pages), `/library`, the one Settings, `/status`, old addresses |
| **desk** | `relay/web/src/pages/StudioDeskPage.tsx`: the frame with OBS, the slim bar, the dock around DeskSide and the simple view; the server routes they need |
| **side** | `relay/web/src/components/desk/DeskSide.tsx`: the right column; the server routes it needs |
| **start** | `relay/web/src/pages/FirstStartPage.tsx`: the first-start guide; plain names for sources; the words sweep |
