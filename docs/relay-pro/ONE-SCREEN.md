# Relay Max: one screen runs the show

Decided by Juan on 22 December 2026 after the first look at Relay Max: it felt like three programs
listed in one menu. This is how Relay Max works instead. It holds for **Relay Max only**: Relay Pro
(no video engine) keeps its menu and its pages exactly as they are. The rules of
[ONE-APP.md](ONE-APP.md) still hold (one name, the Switcher and "video", never the engine's name).

## The menu: five items

| Item | Address | What it is | Replaces |
|---|---|---|---|
| **Studio** | `/` | The one screen that runs a show | Dashboard, Live, Switcher, Chat |
| **Shows** | `/studio/#/shows` | A show remembers its scenes, overlays and where it goes | Shows |
| **Library** | `/library` | Overlays, Templates, Media, Assets, Recordings, as tabs of one page | five menu items |
| **Reports** | `/reports` | As today | Reports |
| **Settings** | `/settings` | One Settings: its sections include Destinations, Accounts, Connections, the overlay settings and My account | two Settings pages and four menu items |

Every old address keeps working (overlay addresses are permanent; a bookmark to `/chat`,
`/destinations`, `/obs/` and so on still opens something sensible). The header is the same on every
page: the same items, the same chips, the same height, on a desktop and on a phone.

What the old dashboard showed that the Studio does not (ingest details, the feed cards, numbers)
is one click from the header's status chip, at `/status`.

## The Studio screen

```
[Relay Max] Studio Shows Library Reports Settings      [Test mode] [● 30 fps] [● Record] [Go live]
+-----------+--------------------------------------+---------------------------+
| SCENES    |  PREVIEW            PROGRAM          | Overlays | Chat | Going to |
|  Camera 1 |                                      |  Lower third     ON AIR    |
|  ...      |        [Cut] [Fade] [Stinger]        |  Scoreboard      Show      |
|  + Scene  |  SOUND                               |  + Overlay from a template |
| IN THIS   |  Stage camera ▮▮▮  Music ▮  Out ▮▮   | GOING TO  YouTube ● ...    |
| SCENE     |                                      | CAMERAS   Stage camera ●   |
|  + Add…   |                                      |  + Camera                  |
+-----------+--------------------------------------+---------------------------+
```

- **Left**: the scenes, and what is in the chosen scene. **+ Add…** opens one list with plain
  names: Camera (your feeds, by the name you gave them), Overlay (your overlays, or one from a
  template), Media (pictures, clips and music from the Library), Other (web page, text, colour).
- **Middle**: Preview and Program, the transitions, and the sound of every source with a level
  and a mute.
- **Right**: Overlays (one click puts one on air or takes it off; "+ Overlay from a template" makes
  one and puts it in the scene), Chat, and Going to (the destinations, each with its state and a
  switch). Under them the cameras, each with its state, and "+ Camera".
- **Top**: Record and Go live, the test-mode chip and the video chip.
- On a phone the three columns become tabs under the picture.

Nobody copies an address to show an overlay. Nobody reads a source's internal name: a camera is
"Stage camera", never "Ctd Relay Feed Source".

## The first start

After the one-time setup, a short guide instead of an empty page: choose a template pack, add a
camera (the ingest details to copy, and it waits until the camera arrives), choose where the show
goes (can be skipped), and you are in the Studio with a scene that already has the camera and one
overlay in it. It can be skipped at every step and opened again from Settings.

## Who builds what (four branches into `studio`)

| Part | Owns |
|---|---|
| **shell** | The five-item menu and header on every page (Relay's and the overlay pages), `/library`, the one Settings, `/status`, old addresses |
| **desk** | `relay/web/src/pages/StudioDeskPage.tsx`: left and middle columns and the top bar's Record and Go live; the server routes they need |
| **side** | `relay/web/src/components/desk/DeskSide.tsx`: the right column; the server routes it needs |
| **start** | `relay/web/src/pages/FirstStartPage.tsx`: the first-start guide; plain names for sources; the words sweep |
