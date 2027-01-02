# Changelog

Versions follow the hub's CONVENTIONS.md → Versioning. Each release that ships to a TrueNAS install has a runbook in `docs/RELEASE-*.md` (backup, update, verify, rollback).

## Unreleased (Relay Pro)

Relay Pro (CTD Relay and CTD Overlay as one install, the repository's `docs/PLAN.md`) is unreleased:
no version is bumped here. Releasing is a separate step with the owner. Entries are newest first.

**Instagram's chat: several names in one "joined" line, and new followers.** No API revision, no database
schema change. The built-in selector pack is `builtin-4`.

### Fixed
- **Some joins were shown as comments.** Instagram now also writes "<name>, <name> joined" and "<name>, <name>
  and 1 other joined". Each is one join by the first name, with the others in `othersCount`.
- **"<name> started following you" was shown as a comment.** It is an event.
- A stored selector pack override with its own `classify.event` or `classify.join` list replaces the built-in
  one whole, so it needs the new patterns too.

**A review before the first real show.** No API revision, no database schema change.

### Fixed
- **A platform that stopped receiving without a word stayed "live".** When a connection dies silently (a
  router restarts, a server hangs), FFmpeg goes on reporting the same numbers, and Relay took that for
  progress. Now a destination that sent nothing for 30 seconds connects again and says why, and its
  bitrate shows 0 instead of the average so far.
- **A full disk locked everybody out.** Noting when a session or an API token was last used failed the whole
  request. Relay goes on without the note, so the stream can still be controlled and ended.
- **Large uploads over the local network were cut off after 15 seconds** where Relay serves HTTPS itself.
- **Uploads were deleted for good when Overlay's database was lost or restored from an older backup.** Files
  without a record now move to `media/orphaned/`, and come back when their record does.
- Chat kept memory for every message until its connection closed.
- `/api/v1/openapi.json` was built again for each request. It is now kept for a minute.
- An overlay that stopped reading its updates was kept forever. It is now disconnected, and connects again.
- Overlay's settings files are written completely or not at all when the disk fills up.

**Security updates of what the image bundles.** No API revision, no database schema change.

### Security
- **Node.js 24.24.0** (was 24.21.0). Three security releases, one of them for a crash of the HTTPS server
  that anyone who can reach it could cause (CVE-2026-126051).
- **npm packages** at their newest compatible versions. `npm audit` named six with known holes (`ws`,
  `node-forge`, `minimatch`, `glob`, `semver` among them) and now names none.
- **FFmpeg** n8.1.3 with another month of its release branch's fixes, **cloudflared** 2026.12.2. Newer FFmpeg
  builds can't read an encrypted SRT feed from MediaMTX: their SRT library changed its encryption.
- **MediaMTX 1.23.0** (was 1.21.2): no crash on damaged input over SRT and RTMP, limits on what a sender
  can make it hold in memory, and keys and passphrases out of more log lines.

**Relay Max: the Studio waits for OBS on a slow server.** No API revision, no database schema change. Relay
Pro is unchanged.

### Changed
- **With the next CTD OBS, its page repairs its own opening.** The Studio no longer loads such a page again
  after 5 seconds, which on a slow server started it over each time. It waits, says after 20 seconds that
  OBS can't be shown, and shows it when it gets there after all.
- The guide for extra feeds: in Relay Max an H.265 camera is back as fast as one with H.264.

**Relay Max: the Studio never asks for OBS's password.** No API revision, no database schema change. Relay
Pro is unchanged.

### Fixed
- **"Sign in to CTD OBS" in the middle of the Studio.** OBS's page opens with a password form that is for
  nobody in Relay Max. It was seen for a moment each time, and it stayed when one request got lost (a
  change of network, a laptop that just woke up). Now the Studio says "Opening OBS…" until OBS is there,
  and loads it again by itself when something got lost.

**The stream goes first on a busy server.** Where OBS runs on this server, it now runs at a lower
priority than Relay. No API revision, no database schema change. Nothing changes while the server has
time to spare, or where OBS runs on another computer.

### Fixed
- **The vertical picture still fell behind while another program kept the server busy** (a backup, for
  example): OBS's drawing took the processor away from it. Now OBS draws fewer pictures for that time,
  so motion is less smooth, and both streams go on at their full frame rate.

**The vertical picture keeps up on a busy server.** Where OBS runs on this server without a graphics
card, Relay makes the vertical input from landscape. No API revision, no database schema change. Nothing
changes where OBS runs on another computer, or for a destination with a quality of its own.

### Fixed
- **It fell behind and went dark every 1 to 3 minutes** on a server with a lot to do: each picture was cut
  into as many pieces as the processor has threads, and waited for the slowest. Now four whole pictures are
  worked on side by side. On the same busy server it kept up, for the same work and the same quality.
- **It is closer to the landscape picture**: 0.2 s behind it. It was 1.8 s and growing there.

**Relay Max: a camera gets addresses that work.** Relay Max never opens its RTMP port to anybody, but the
set-up guide, "Copy ingest details", the help for extra feeds and the pull links gave the RTMP address
first. No API revision, no database schema change. Relay Pro is unchanged.

### Fixed
- **Only SRT and SRTLA are offered**, in the shape a camera's app asks for: the address in one line
  (Moblin), or server, stream ID and passphrase (Larix Broadcaster). The line carries no `latency=`: an
  app counts it in milliseconds, so our 500000 would have been a buffer of 500 seconds.
- **It says what to change in Moblin**, whose new streams use an SRT without encryption, which this
  server refuses, and send H.265: SRT(LA) → Implementation to "Official", and the video codec to H.264/AVC.
- **An H.265 camera is no longer called useless.** The message said that a camera needs H.264. Relay Max's
  own OBS plays H.265 too; only the browser can't. It now says that, and what H.264 is better for. A camera
  with another codec (AV1) is no success in the set-up guide any more: it said "Camera connected", in green.
- **With SRT off nothing "works as usual".** The pages said so of RTMP; they now say that no video from
  another device can come in, and why SRT is off.
- **Settings › HTTPS names the ports for cameras outside the network** (UDP 8890, and 5000 for SRTLA)
  instead of a warning about 1935, and Settings › Remote access says where each app takes the passphrase.

**Relay Max: an overlay that somebody had added to OBS by hand.** An install from before the Overlay
source has its overlays in OBS as browser sources with a copied address. No API revision, no database
schema change. Relay Pro is unchanged.

### Fixed
- **"Show" keeps its place.** The Studio's Show puts the overlay in properly and hides the one added by
  hand. It now goes where that one was: as large, as high in the stack, cropped and locked the same. It
  went to its usual place at its usual size, on top of everything.
- **Its badge says "Added by hand".** It said "Not drawing", also of one that draws.

**Relay Max: its own parts, without the names they have inside.** No API revision, no database schema
change. Relay Pro is unchanged.

### Fixed
- **The audit log says "system" for what the server did by itself to overlays and shows,** as it does for
  the rest. It said "relay-pro".
- **Settings › API lists Relay Max's own OBS as "OBS",** and no longer with "ctd-obs-plugin",
  "ctd-obs-server", a version that is not OBS's, and a Remove button that had no lasting effect.
- **Sentences that called OBS "video" where that reads badly** say it plainly now: "What OBS draws and
  sends. Saved in OBS itself." in Settings › Video, "Recordings are made on this server" under Library ›
  Recordings, and the frame rate's, the logs' and the stuck recording's words.

**Relay Max: more picture, and overlays that fit it.** No API revision, no database schema change.
Relay Pro's header and pages are unchanged.

### Changed
- **The header is one row.** On a window wider than 1100 px the five items stand in the top bar itself,
  after the name, and the bar is 48 px high instead of 96: every page has the difference, and in the
  Studio the picture gets it. The bar is as wide as the window. The profile is at its right end now,
  beside the chips that speak of it. When it gets crowded (a show on air in test mode, another profile on
  air, long names) the chips say less and names are cut, and the menu stays whole. A small window and a
  phone are as they were.
- **An overlay is called by its own name in OBS**: "text-clock" in its lists, where the narrow ones showed
  "Overlay…" for each of them. If something else has the name, "text-clock (overlay)". An overlay that is
  in a scene already keeps the name it has there.

### Fixed
- **An overlay put into OBS fits OBS's picture, whatever its size.** Overlays are drawn for 1920x1080 and
  went in one to one. A server without a graphics card starts OBS at 1280x720: there the right and the
  bottom third of a new overlay were outside the picture, and the guide's clock, at the bottom left, could
  not be seen at all. A new one is fitted before it is seen; a chat column or a counter keeps its share of
  the picture. One that is in a scene already stays as it is: in OBS, choose it and then Transform › Fit
  to screen.

**Relay Pro: one way to make a chat overlay.** No API revision, no database schema change. Relay Max
is unchanged.

### Changed
- **"Basic chat overlay" is a section of Settings only while the overlays are off.** With them on, a chat
  overlay is made from the Chat template. **Every link already in OBS keeps working**, and Settings →
  Overlays leads to the basic one, to copy or rotate its link.

**Relay Pro: Relay Max's short menu, Library and one Settings.** No API revision, no database schema
change. `GET /api/pro/shell` answers Relay Pro's menu in the shape Relay Max's has (`covers` on an
item, `group` on a section of Settings).

### Changed
- **The menu is Dashboard, Live, Chat, Shows, Library, Reports and Settings,** seven items where
  there were twelve, the same for everyone.
- **The Library** has Overlays, Templates, Media and Assets as tabs of one page. While the overlay
  pages are off there is no Library and Assets is in the menu, as before.
- **Settings is a list of sections beside the page, in groups,** not a row of fifteen tabs:
  Streaming, OBS, Overlays, Server and You. Destinations, Accounts, Streaming profiles and My
  account are sections of it. Someone who is not an admin has a Settings too, with the overlays'
  two sections and their own account.
- **Every old address still opens its page,** with Library or Settings marked in the menu.

**Reports say which show it was.** No API revision: a stream in
`GET /reports/…` has one more field, `show`. The report tables go to **r2** (two columns more, made at
the first start); the main database schema stays at v4.

### Added
- **A stream's report names the show it was for,** in the list, on the report and in the exports (a last
  column, "Show", in the Summary sheet; `show` in the JSON). It is that night's show of the stream's
  profile, by the name it had then. Streams from before this have none, and so has a stream with no
  show, or with two that fit equally well.

### Going back
- An earlier version that has reports starts as usual on this database, but its Reports page says
  reports are not available, and it records none, until this version runs again. What was recorded is kept.

**Relay Max: a new clock shows the time.** No API revision, no database schema change. Relay Pro is
unchanged.

### Fixed
- **A clock made in the first-start guide, or in the Studio with "Overlay from a template", shows the
  time of day where you are.** It was a countdown to a time nobody had set: on air, with nothing on it.
  A clock made on the Overlays page still starts with the template's own settings, which are filled in
  there.
- **"Overlay from a template" describes the templates in Relay Max's own words,** as the guide does.
- **The guide shows each template's whole picture.** A wide one was cut off at both sides.

**Relay Max: its own pages, by their names.** No API revision, no database schema change. Relay Pro is
unchanged.

### Fixed
- **No page of Relay Max sends anyone to "the dashboard" any more.** It has none: Record, Go live and Test
  mode are in the Studio, Auto go-live and the stream title on the Status page, and the Recordings page,
  the Video card, the recording alert, Transcoding, Destinations and the platforms' help now say so.
- **"Go live in the Studio"** on a show's Live page leads to the Studio (it said "on the Dashboard" and
  led to the Status page).

**Relay Max: "OBS" in place of "the Switcher".** No API revision, no database schema change. Relay Pro
is unchanged.

### Changed
- **What was called the Switcher is called OBS**, on every page, in every message and in the audit log:
  "Add to OBS", "From OBS.", "Open OBS". The owner chose the word: OBS is what is inside Relay Max. The
  engine is still "video" in messages about its state, and its own name, CTD OBS, is still never shown.
  Entries further down that say "the Switcher" are about the same page.
- **The server's entry in the list of OBS a phone can pick** is named "OBS" (it was "Switcher"; `appId`
  is still `ctd-obs-server`). `words.switcher` in `GET /api/pro/shell` keeps its name and says "OBS".

**Relay Max: a guide for the first start, and only its own words.** No API revision
(`/api/system/first-start` is a web-session route), no database schema change. Relay Pro is unchanged.

### Added
- **The first-start guide.** A new Relay Max opens with a short guide in place of an empty page: a
  template for the first overlay, the first camera (it waits until the picture arrives), where the show
  goes. It ends in a scene with the camera and the overlay in it. Every step can be skipped, and
  Settings › General opens it again. A server that was already set up before this update doesn't show it by itself.
- **Add to scene** beside each camera in the Studio puts it into the scene on Preview.

### Changed
- **Relay Max names only itself.** No page, message, tooltip or example names CTD OBS, CTD Relay,
  CTD Overlay, Relay Pro or a plugin any more, the log and the audit log in Settings included. Example
  addresses are ones nobody has. The OBS dock is the **live panel** there.
- **An authenticator app added from now on** lists a Relay Max account under "Relay Max", where it said
  "CTD Relay". Codes set up before keep working.

**Relay Max: five menu items and one Settings.** No API revision, no database schema change. Relay
Pro was unchanged by it (it has the same since the entry above).

### Changed
- **The menu is Studio, Shows, Library, Reports and Settings,** the same on every page, for everyone.
- **The dashboard is at `/status`,** opened from the status chip in the header. The first page is the
  Studio.
- **The Library** has Overlays, Templates, Media, Assets and Recordings as tabs of one page.
- **There is one Settings.** Its sections, in a list beside the page, include Destinations, Accounts,
  Streaming profiles, Overlays, Connections and My account. Someone who is not an admin has a
  Settings too, with the sections that are theirs.
- **Every old address still opens its page.** An address with no page now says so and leads to the
  Studio.

**One app, not two side by side.** No API revision, no database schema change.

### Changed
- **One Settings page.** What the overlays need is two of its tabs, Overlays and Connections, in the
  same row as the rest, instead of links to other pages with their own title and tabs. An operator
  has those two, under Settings in the menu under their name.
- **One place for files.** Assets is a tab of Media ("For overlays", "For OBS") while overlays are
  on; its address is what it was.
- **The menu is in the order of a show**: Dashboard, Live, Chat, Shows, Overlays, Templates, Media,
  Destinations, Accounts, Reports, Settings, My account.
- **The Dashboard lists the shows** of the profile on screen, with a way to each.

### Added
- `GET /api/pro/shell` also says the tabs of those two pages (`settings`, `files`).

**The header stays between pages.** No API revision, no database schema change.

### Changed
- **The header no longer vanishes while a page loads:** coming back from Live, Shows, Overlays,
  Templates or Media, and on any reload, the header with its menu and the bottom line are on screen
  from the first moment, with the page's spinner inside the frame, instead of an empty page with a
  spinner in the middle. Those five pages do the same, with the same spinner in the same place. The
  browser remembers a name, a role and the build for this (nothing secret) and forgets them at
  sign-out; what a person may open is still decided by the server.
- **The header's fonts and logo load with the page,** so its words no longer change typeface, and
  the menu no longer shifts sideways, a moment after they appear.

### Fixed
- **By keyboard and with a screen reader, you stay where you were.** The first Tab on a page is "Skip
  to content". The small-screen menu closes on Escape, a press outside it or when you leave it, and
  a page opened from it has the focus. After a dialog, a question or a button that waited, the
  focus is back where it was asked. The question about SRT encryption starts on Cancel.
- **Overlay pages and the Switcher no longer fail to load now and then.** Relay kept its connections
  to them open, and one could be closed just as Relay used it again: the page's file or data came
  back as `502`. A read is now sent once more, and a change goes over a connection of its own.

**Relay Max: an overlay goes on stream with one click.** No API revision, no database schema
change. Relay Pro is unchanged.

### Added
- **Add to the Switcher.** On an overlay's page in Relay Max, one button puts the overlay into the
  scene that is on air, at its own size, on top. Nobody copies a URL and nothing is set. Pressed
  again, it says the overlay is already there and adds nothing. For admins and operators. When
  video is not running, the page says so.
- **Relay does it on the server.** `POST /api/system/video/overlays/:id/add` (and
  `GET /api/system/video/overlays` for the list) take the overlay's id and, if wanted, a scene's
  name. Relay reads the overlay's address and size from the Studio itself and gives them to the
  video engine over loopback. The address holds the overlay's key, so it is never in an answer, an
  error or the log. `docs/relay-pro/OBS.md` → Overlays in the Switcher.
- **A new key no longer breaks the picture.** Relay marks each source it makes
  (`relay_overlay_id`) and gives it the overlay's new address when the key, the name or the
  Studio's port changes. Sources people made themselves are never touched.
- **`GET /api/pro/shell`** says where the overlays are (`videoOverlays.path`) in Relay Max while
  the Studio and video are on, for admins and operators.
- **The Video chip is on every page.** `GET /api/pro/status` says how video is in Relay Max
  (`video`), and the header of the overlay pages shows the same word as Relay's own.

### Fixed
- **Relay Max: "0 overlays" and a warning about `SKP_HOSTS` on Connections.** The Studio is now
  told which product it runs inside (`SKP_RELAY_EDITION`), and in Relay Max it shares its overlays
  with the Switcher at its own loopback address with nothing set. A plugin on another computer
  still gets the local network or public address when one is known.

**The overlay half and the dock name the product, and a token's permissions say "overlays and shows".**
No new API revision, no database schema change.

### Changed
- **Overlays' own words name the product.** Relay now starts the overlay half with
  `SKP_PRODUCT_NAME` (`Relay Pro` or `Relay Max`, always set, never the operator's:
  `docs/relay-pro/STUDIO.md`), so its connection is "Relay Max (built in)" in Relay Max and what
  feeds the overlays reads "Relay Pro" or "Relay Max", never "CTD Relay". Words only.
- **The OBS dock is named for the product**: "Relay Pro dock" or "Relay Max dock" (its title, its
  set-up steps, "Cannot reach Relay Max; retrying…"), where it said "Relay".
- **Settings → API: "the Studio" is gone from a token's permissions**, in both products. "Set up
  the Studio" is **Set up overlays and shows**, and the helps say "overlays and shows". The scopes
  (`studio:read`, `studio:write`, `studio:admin`) and the API's paths are unchanged.
- **Relay Max only:**
  - The token Relay issues for its overlays is **Relay Max overlays (built in)**, beside "Relay Max
    video (built in)". A server set up before keeps the same token (Relay finds it by its id);
    Settings → API shows it with the new name. Relay Pro's is still "Relay Pro Studio (built in)".
  - Settings → General no longer names OBS: Ingest host is "The host in the addresses a camera or
    another program sends video to", and Disconnect grace waits "after the video stops arriving".
  - A built-in token's note says "its built-in overlays and shows", and removing the built-in
    overlays' app answers in Relay Max's name.

**Relay Max: a recording that isn't being saved, or won't stop, is said.** No new API revision
(issue kind `record.stuck` joins v1.24, additive), no database schema change. Relay Pro is unchanged.

### Fixed
- **Record no longer fails without a word.** Once, the video engine went on saying it was
  recording while the file stayed empty, Stop answered as if it had worked, and the dashboard kept
  showing RECORDING (why the file stayed empty is not known; it did not happen again). Relay
  now watches what the engine reports of the recording at each look it already takes (every 5 s,
  no new timer, no disk read):
  - **Nothing added for 20 seconds** while it records and is not paused: the Recording row says
    **Not being saved**, why that matters and what to do. A recording that just started or is
    paused is never judged.
  - **Stop tells the truth.** While the recording still runs after Stop the row says **Stopping…**
    (`POST /api/system/record` answers `202 { stopping: true }`, not `200`; a healthy stop can
    take several seconds). Still running 30 seconds later: **Did not stop**, and Stop pressed again answers `409 obs_record_not_stopped`.
  - **The way out is on the row:** **Restart video** for an admin, the same action and the same
    question as in Settings › Video, which says what a restart costs while a show is live. An
    operator is told an admin can do it. After the restart the row is back to normal at once.
  - It is also in the Recording row of Settings › Health and logs, and among Relay's issues in
    every profile (`record.stuck`, a warning). No toast or sound goes with it.
- What Relay goes by is the engine's own report: the bytes written so far when the engine says them
  (`record.bytes`, which today's engine does not send yet), else the recording's running time. A
  recording whose running time goes on while nothing reaches the disk is seen only with `bytes`
  (`docs/relay-pro/OBS.md` → A recording that stands still or won't stop).

**Phones and touch screens.** No API revision, no database schema change.

### Changed
- **Easier to press on a phone or tablet:** buttons, filter chips, tabs, menu items and a dialog's
  Close are 44 px tall on a touch screen or a narrow window; switches and the top bar's menu button,
  profile, LIVE pill and account button look the same and take a press 44 px tall. Nothing changes
  with a mouse on a wide screen. The Studio's header has the same sizes.
- **Easier to read in a light theme:** green, amber and red are a step darker; "You", a user's
  initial and counts no longer show pale cyan on pale cyan; names and alert tags in chat keep their
  colour but are dark enough on white. In the dark theme the time on an alert's row and "LIVE" in
  the profile menu are easier to read.
- Settings → Transcoding lists each encoder as its own block on a phone instead of a table that
  scrolls sideways. A long badge in "Add an account" wraps inside its card. The Settings tabs and
  the chat filters fade at the edge they scroll past. A control reached with Tab or a link stops
  below the header, not under it.

**One way of asking, one set of names.** No API revision, no database schema change. `GET /api/pro/shell`
answers the same items with one label changed (`profile` is now "My account").

### Changed
- **Deleting asks in a dialog that says what happens.** Delete, Remove, Revoke and Rotate used to be
  a button you clicked twice. Now a dialog names the thing and the consequence in one sentence
  ("Delete "Twitch main"? Your stream is no longer sent there…"), with Cancel and a button named
  after the action, as overlays and shows already asked. Focus starts on Cancel, Escape closes it,
  the button is busy while it works, and an error is shown in the dialog. It covers destinations,
  accounts, users (and turning off their 2FA), API tokens, streaming profiles, assets, recordings,
  "Forget this user", extra feeds and their keys, pull links, the OBS stream keys, the chat overlay
  URL, the OBS webhook, the tunnel token and the Instagram selector pack. The two-click button
  stays for what is easily put back: ending a stream, stopping a recording, restarting video,
  disconnecting Spotify, removing a connected app or a route.
- **New API token: a permission for overlays and shows sets Profile to "Every profile" at once,**
  and says why beside the field, instead of failing at Create with a message at the bottom. The
  field stays there until those permissions are unticked; each of them is marked "every profile
  only" in the list.
- **`/settings?tab=api#api-tokens`** opens Settings → API at the API tokens card.
- **The browser tab names the settings tab:** "Settings · Users · Relay Pro", as on the pages of
  overlays and shows.
- **"Profile" in the menu is now "My account"** (your own password, alerts and two-factor), so it no
  longer reads as a streaming profile next to the profile switcher. The page's heading and the
  menu under your name ("Account & security") say the same. The address stays `/profile`.
- **Settings → "Chat overlay" is now "Basic chat overlay"**, with a line saying that designed chat
  overlays are under Templates. The Assets page says what it is for (files for OBS set-ups) and
  that pictures, video and sounds for overlays go to Media.

**One audit log.** No API revision, no database schema change.

### Changed
- **Settings → Audit log shows the whole product:** what was done to overlays, templates and shows is
  in the same list as sign-ins, destinations and go-live actions, newest first, with Everything /
  Streams and accounts / Overlays and shows to narrow it. The page reads the Studio's entries with
  the signed-in session, so nothing new is trusted on the server. When the Studio is off or can't be
  reached, the list shows the rest and says so in one line.

**Removing someone removes them from the Studio too.** No API revision, no database schema change.

### Fixed
- **A removed user loses the Studio at once.** Removing someone in Users used to leave their Studio
  account and every API token they had made there working. Now the account is turned off the moment
  they are removed: its tokens are refused and its sessions end. Nothing they made is deleted. Added
  again later, they start with a new Studio account.
- **A changed role is the role in the Studio at once.** Someone made an operator kept an admin's
  reach on their Studio tokens until they next opened the Studio. The Studio now follows without
  anyone visiting.
- It holds after either half was down: Relay tells the Studio who its users are each time the
  Studio starts, on every change, and every 30 s (`docs/relay-pro/SIGN-IN.md` → Removed users and
  changed roles). The list is signed by Relay for that one request and its body, and nobody else
  can send it: not a signed-in person, not a token, not through `/studio/` or `/api/v1/studio/`.
  If the Studio can't be told, Relay logs it once and keeps trying; removing the user still works.

**One API.** API 1.24 (additive). No database schema change.

### Added
- **One token and one address for the whole product.** A token from Settings → API can be given the
  Studio too (read, run shows, or set up), and overlays, templates and shows are at
  `/api/v1/studio/…` beside everything else, in the same API document (docs/API.md §22). The Studio's
  own API address and older tokens keep working.
- **Relay says when overlays and shows aren't running.** If they stay down for 20 seconds, keep
  restarting or couldn't start, the Dashboard shows "Overlays and shows aren't running" with what to
  do, in the same list, history, alerts and API events as every other issue (new kind `studio.down`,
  docs/API.md §17.2); it is critical while you are live and clears by itself when they run again. A
  normal start or one restart says nothing, and neither does a server with them switched off.
  Settings → About has a row with their state.

**The Studio is not a connected app.** No API revision, no database schema change.

### Fixed
- **Settings → API no longer lists Relay Pro's own Studio among the connected apps** ("CTD Overlay"
  with Open app and Remove, as if it were an outside app). The server leaves out what the built-in
  token registered, and refuses to remove it (`409 builtin_app`). It goes by the token, never by
  the app's name or id, so a CTD Overlay on another server that paired normally is listed as
  before. `GET /api/v1/apps` is unchanged: the CTD OBS plugin still finds the overlays there.

**Relay Pro's own logo.** No API revision, no database schema change.

### Changed
- **The logo is Relay Pro's everywhere:** the header, the sign-in page, the browser tab, the
  home-screen icon, notifications and the Studio's pages all had CTD Relay's. Relay Max shows Relay
  Max's. Every size is made from the two drawings in `web/icons/` by `npm run icons`. An icon
  already on a phone's home screen changes when it is added again.
- **`/favicon.ico` answers with the icon** (it got the web UI's page), so the OBS dock, the chat
  overlay and other pages that name no icon have the same one.

**A request can't hide in another's body.** No API revision, no database schema change.

### Security
- **A chunked body on a GET, HEAD, DELETE or OPTIONS request was passed to the Studio (and to Relay
  Max's Switcher) without its framing,** so what was in it could be read there as a second request
  that Relay had not checked, with a client address of the sender's choosing. It needed no sign-in.
  Such a body now stays part of its request.

**Chat filter by type.** No API revision, no database schema change.

### Added
- **Chat can show only the chat, the events or the joins,** or any two of them (Chat and Events
  together hide who joined). On the Chat page, beside the platform filter, and on the dashboard's
  chat panel; the choice is kept in the browser.

### Fixed
- **A join line says the name once** ("dj_fan joined"), not twice.

**Relay Max: what the gate of build steps 4 to 7 found.** No API revision, no database schema
change. Relay Pro: the log view is Relay Max's only; nothing else changed.

### Fixed
- **Settings › Health and logs masks the first-run setup code and the IDs of API tokens.** The
  page said keys and tokens are masked, but the setup code banner (whoever reads it can create the
  first admin) and the two built-in tokens' IDs showed as written.
- **The Video chip says Starting while OBS inside the engine is still loading,** not Problem, for
  up to three minutes after start.
- **An engine from before Settings › Video, the Recordings page or the newer health numbers** is
  said as a fact with what comes next, not as a read that failed with a Try again that changes
  nothing.

**Relay Max: the recording's format and quality in Settings › Video.** No API revision
(`/api/system/video` is a web-session route). No database schema change. Relay Pro: nothing
changed.

### Added
- **Settings › Video has a Recording group:** what the next recording is written as (its format
  and quality), with the video engine's own choices by their names. It needs only no recording
  running; a show being sent does not hold it.
- While a recording runs, the page says so, and a change to the recording's format or quality, to
  the picture, or to the bitrate or preset is named in words before Save. Nothing stops the
  recording.

### Fixed
- **The vertical canvas is never switched off on a guess:** where Relay can't find out whether the
  vertical is being sent, it asks first, in words that say it couldn't check.
- **Recordings: a refresh that failed is said on an empty list too,** not hidden behind "No
  recordings yet".
- **Record waits for video to be up:** while the engine is still starting, the dashboard's row
  says "Video is starting." and has nothing to press.

**Relay Max: the Recordings page.** No API revision (`/api/system/recordings` are web-session
routes). No database schema change. Relay Pro: nothing changed.

### Added
- **Recordings** (`/recordings`), for admins and operators: what Record has recorded, with each
  file's name, date, length and size, and **Download**. Admins also **Delete** (a second tap).
  The disk's free space is on top, with a warning when it runs low. Reached from the dashboard's
  Recording row and the account menu.
- A download goes from the video engine to the browser a chunk at a time and is never held in
  Relay's memory; it can be resumed (byte ranges).

**Relay Max: the walkthrough, and what it and the reviews found.** No API revision, no database
schema change. Relay Pro: nothing changed.

### Added
- A walkthrough test in Chromium at desktop and phone width, from the sign-in page to a test-mode
  live and back (`walkthrough.ui.test.ts`).

### Fixed
- **The log view masks more:** names that end in key, secret or token whatever stands before them
  (`api_key=`, `client_secret:`, `x-api-key:`), and bearer or basic values in any case.
- **Turning the vertical canvas off is asked at the write.** If a show started since the page last
  looked, the server answers with the question instead of switching (`409 confirm_required`).
- A feed card says when the Switcher's output was stopped by a person.
- Under the stream status, with auto go-live on, Relay Max said "Waiting for OBS". It says
  "Waiting for video" now.

**Relay Max: Record on the dashboard.** No API revision (`/api/system/record` is a web-session
route). No database schema change. Relay Pro: nothing changed.

### Added
- **Record**, a row under Go live on the dashboard of the profile the Switcher feeds, for admins
  and operators: start, pause, resume and stop the recording, with its running time, and the last
  file's name afterwards (`POST /api/system/record`). Each action is in the audit log. Recording
  never starts or ends a show.

**Relay Max: the feed cards say where their picture comes from; nothing to link.** No API
revision, no database schema change. Relay Pro: nothing changed.

### Changed
- **The input cards of the profile the Switcher feeds** say their source: "From the Switcher.",
  or "Made by Relay from the landscape picture (no graphics card)." with what it waits for or why
  it fails. The line "Linked to the Switcher…" with **Unlink** / **Link to the Switcher** is gone:
  the Switcher feeds the profile's inputs. An input that was unlinked before says so, and an admin
  can give it back.
- An offline input card says what it waits for from its source; on a profile the Switcher does not
  feed it says that.
- **The Video card** (Settings › Health and logs) no longer lists the outputs, and the notes for a
  server without a graphics card are only at the vertical switch in Settings › Video.
- A guest route refused because the input already has a picture says so in Relay Max's words, and
  where Relay makes the vertical itself it points at the vertical switch, not at Unlink.

**Relay Max: Settings › Video, and video is always on.** No API revision (`/api/system/video` is a
web-session route). No database schema change. Relay Pro: nothing changed.

### Added
- **Settings › Video** (admins), in the place where Relay Pro has OBS setup: the state, the
  profile the Switcher feeds and Restart video; the picture size and frame rate, the encoder's
  bitrate and preset, the sound, and the vertical canvas switch with its size, read from the video
  engine and saved to it (`GET`/`PUT /api/system/video`). Every change is in the audit log.
- A change that needs the show stopped is named in words before Save and is refused by the engine
  too; nothing changes, and nothing is ever stopped to apply a change. The vertical canvas switch
  applies at once and asks first while the vertical is being sent.

### Changed
- **Relay Max runs video always.** There is no switch for it in the web UI. `RELAY_PRO_OBS` no
  longer needs to be set; `RELAY_PRO_OBS=0` is for a server that must run without video (it then
  follows the saved switch of earlier versions, off unless it was turned on).
- **Hidden in Relay Max** (unchanged in Relay Pro): the OBS setup tab with its server address,
  stream keys, OBS webhook and encoder table; the card "OBS on your computer" in Settings › API;
  the OBS setup links and key hints on the Profiles page. SRT encryption is on Settings › Remote
  access in Relay Max.
- While video is switched off the web UI says why (`RELAY_PRO_OBS=0`) and the way back, where it
  used to point at a switch in Settings.

### Removed
- The card with the switch "Run video on this server" (Settings › OBS, Relay Max).

**Relay Max: the Video chip and Settings › Health and logs.** No API revision (`/api/system/logs`
is a web-session route). No database schema change. Relay Pro: nothing changed.

### Added
- **The Video chip** in the header, on every page, for everyone: Running, Starting, Restarting,
  Stopped or Problem. For an admin it opens Settings › Health and logs.
- **Settings › Health and logs** (admins): the Video card with the engine's new numbers (time to
  draw a frame, frames drawn and encoded late, memory, the recording) and **Logs**, the last lines
  of Relay's own log and of video, with addresses, keys and tokens masked
  (`GET /api/system/logs`).
- The landscape feed card says when fewer frames are drawn than sent.

### Changed
- **The dashboard has no card for the engine.** Its state is the chip; its numbers, outputs and
  Restart video are in Settings › Health and logs. The card's button to open the Switcher is gone:
  the menu's item is the way in.
- While video is on, every page reads its status every 5 s (the chip), not only the dashboard.

**Relay Max: Relay's own page at `/obs/` while the Switcher can't be shown.** No API revision, no
database schema change. Relay Pro: nothing changed (it has no `/obs/`).

### Added
- While video is switched off, starting or not running, `/obs/` shows Relay's own page inside its
  header: the state in words, **Restart video** for an admin (or a link to Settings when it is
  off), and it opens the Switcher by itself when video runs. The status code stays the honest one
  (503 or 502); scripts and WebSockets get JSON as before.

### Changed
- The proxy's own answers (no access, too large, too many connections, and the plain page for a
  Relay with no web UI) say the Switcher, video and Relay Max.

**Relay Max: the engine is "the Switcher" and "video" to a person.** No API revision, no database
schema change. Relay Pro: no text changed.

### Changed
- **The menu item is Switcher** (it was CTD OBS; the address is still `/obs/`), and every sentence
  Relay Max wrote about "CTD OBS on this server" says video or the Switcher: the dashboard card,
  the settings card, the feed cards' link lines, auto go-live, the server's messages and audit
  entries. The two words are written once (`shared/words.ts`); `GET /api/pro/shell` carries them
  in Relay Max (`words`), and Overlay's pages use them.
- **Two names that are data:** the server's engine in `GET /api/v1/obs/targets` is named
  "Switcher" (it was "CTD OBS (server)"; `appId` is still `ctd-obs-server`), and a built-in token
  issued from now on is "Relay Max video (built in)" (an existing one keeps its name until it is
  issued again).
- Messages written in code both products run (a feed that is not H.264 or AAC, an extra feed that
  went away) have Relay Max words of their own; Relay Pro's are unchanged.

**One codebase, two products: Relay Pro and Relay Max (`RELAY_EDITION`).** No API revision
(`/api/pro/shell` is a web-session route). No database schema change.

### Added
- **`RELAY_EDITION`** (`pro`, the default, or `max`): which product a server is. The Relay Max image
  sets it. `GET /api/pro/shell` says it (`edition`, and `brand` is "Relay Pro" or "Relay Max").
- **Relay Max is named so** on the sign-in page, in the header, the page title, the home-screen
  name, Settings → About, the web UI's own messages and Overlay's pages. The web UI is built once;
  Relay Max serves its page and manifest with the name and a `relay-edition` tag.

### Changed
- **Relay Pro has nothing of CTD OBS on the server.** Until now the same code with the engine
  switched off showed a (hidden) card and asked for its status once on Settings → OBS, and
  `RELAY_PRO_OBS=1` could switch it on in any image. Now the supervisor, the built-in connection,
  `/obs/` and their routes exist only in Relay Max; in Relay Pro `RELAY_PRO_OBS` does nothing (one
  line in the log says so) and the web UI asks nothing. **An image that carries the engine must
  set `RELAY_EDITION=max`** or it runs as Relay Pro.

**The product with OBS inside it is named Relay Max (it was Relay Pro Max).** Text only: the
dashboard card, Settings, messages, the API's descriptions and the docs say Relay Max. No API
change, no setting renamed (`RELAY_PRO_OBS` and the rest keep their names), no database schema
change. Entries below this one keep the name they were written under.

**RELAY PRO MAX R3: OBS control to the CTD OBS on the server (API 1.23).** No database schema change.
API 1.23 is the one revision for Relay Pro Max so far (it also covers `obs` in `GET /api/v1/status`).

### Added
- **Server mode:** while Relay runs CTD OBS (`RELAY_PRO_OBS=1` or the Settings toggle) and it is
  running, phones on `/api/v1/obs/socket` reach it (obs-websocket on `127.0.0.1:CTD_OBS_WS_PORT`,
  with the password from the supervisor's 0600 file, read per session), a built-in target with the
  reserved app id `ctd-obs-server` (`api/obs-local.ts`, through R1's `obsOf(services)`). The order
  is: the server's CTD OBS while it runs, then the OBS uplink, then dialling; one function decides
  (`chooseObs`). A desktop CTD OBS keeps its uplink. While the server's is not running and nothing
  else can be reached, phones get 4101 and try again. With CTD OBS off nothing changes.
- **Picking an OBS:** `GET /api/v1/apps/{appId}/obs/socket` reaches exactly the OBS picked (the
  server's, or a desktop CTD OBS's uplink under the #49 profile rules); `GET /api/v1/obs/targets`
  lists them and the default. A picked OBS that isn't connected is 4100 (4101 for the server's
  while it isn't running), never a stand-in.

**One interface (docs/PLAN.md §9).** No external API revision (`/api/pro/shell` is a web-session
route). No database change.

### Added
- **`GET /api/pro/shell`** (any signed-in session, `no-store`): the product name, the menu for this
  person (by role, Studio items only while the Studio is on), who is signed in and how to sign
  out; more links of their account menu (`account`), the build (`version`) and where the live
  side of the header is read from (`live`). The Studio draws Relay Pro's header and footer from
  it. The menu is defined once, in `shared/shell.ts`.
- **`GET /api/pro/status`** (any signed-in session, `no-store`): every profile with its status,
  start time, colour and test mode, and for an admin the pairing requests still waiting. The
  Studio draws the profile switcher, the live indicators and the pairing banner from it.
- **Settings → Overlays and shows**: links to the Studio's own settings and connections, while the
  Studio is on. Someone who is not an admin has them in the account menu under their name
  (**Overlay settings**, **Connections**).
- **A page, not JSON, when the Studio can't be reached**: a browser loading a page under
  `/studio/` while Overlay is down (502) or the Studio is off (503) gets a small page in Relay
  Pro's name with a link back to the dashboard; while Overlay is down it tries again every 5 s.
  Scripts, API clients and overlay pages at `/o/` get the JSON as before.

### Changed
- **The product is named Relay Pro** in the web UI: the top bar, the tab title, the sign-in and
  setup pages, the footer, Settings → About, browser notifications, the app manifest.
- **One menu, on its own row under the top bar**: Dashboard, Live, Shows, Overlays, Templates,
  Media, Chat, Reports, Destinations, Accounts, Assets, Settings, Profile. Live to Media open the
  Studio (`/studio/#/…`). At 1100 px and below it stays the drop-down behind the menu button. The
  brand's name and the signed-in person's name now show from 1101 px up (they were hidden below
  1360 px to make room for the menu).
- **The menu is drawn once.** On a first visit (nothing remembered in the browser) the menu row
  and the Settings page wait for `/api/pro/shell` instead of growing from Relay's items to all of
  them; a failed request, or 4 s without an answer, ends the wait with the Studio's items off.
- **A text field's edge is brighter on Night** (`--input-border`, 3:1 against the field and the
  page): the same edge as the Studio's fields.
- **Relay Pro in its own words**: "through Relay Pro" in Settings → API and the scope help, "Relay
  Pro guest feed" in the copied ingest details.

### Fixed
- **The footer's build link and the API guide link** go to Relay Pro's repository: a build's commit
  is one of its commits, not ctd-relay's.
- **`npm run dev:web`** proxies `/studio` and Overlay's root paths (`/o/`, `/sdk/`, `/media/`) to
  the backend, so the menu's Studio items open the Studio in development.
- **Signing in from a Studio page goes back to that page.** A Studio page is a fragment
  (`/studio/#/overlays`), which the server never sees: opened signed out, the person signed in and
  landed on Live. The sign-in page now puts the fragment the browser carried over back on `next`.

**Audit fixes (#48, #49).** No API revision of its own (the OBS uplink's limits are in API.md §12.3).
No database schema change.

### Fixed
- **Relay closes `app.db` at the end of shutdown** (WAL checkpointed, no `-wal` left after a clean
  stop); reports, music and issue history share the one connection.
- **Private data directory:** umask 077 in `main()`, `DATA_DIR` made 0700 (a warning when it can't
  be), older `app.db` files 0600, imported databases 0600.
- **`relay-pro import` with a left-over `-wal`** (a stopped Relay 0.2.120 or older): copied byte for
  byte with its `-shm` into the import's scratch directory, replayed and checked there, then
  `VACUUM INTO`. The old directories are never written to (dry run included).
- **`SKP_HOSTS` default for the Studio:** unless the operator set it, Overlay gets what Relay knows
  (the OBS ingest host, `LAN_HTTP_HOST`, this machine's LAN addresses, the public host;
  `studio/hosts.ts`), so CTD OBS gets overlay addresses after the move.
- **OBS uplink limits:** one uplink per token and at most 4 in all (`429` / close `4304`); frames
  over 1 MB only while a session is open; a channel never opened, or a big control message, closes
  it.
- **Profile routing:** a phone allowed every profile never uses a plugin's uplink limited to some
  profiles.
- **Studio proxy:** through the tunnel the client's scheme is `https` (the `Origin` match and
  `X-Forwarded-Proto`, so the Studio saves and its links say https); the client's `Connection`
  header can never name end-to-end headers (`Authorization`, `Cookie`, `Content-*`, `x-skp-*`); an
  Overlay token alone never reaches Overlay's setup, sign-in/session or OpenAPI routes.
- **Tunnel visitors:** Relay's stand-in client address is `192.0.2.1` (TEST-NET-1, nobody's LAN),
  and Overlay's LAN rules use `isLanClient`.
- `deploy/truenas/relay-pro.yaml` (Relay Pro's TrueNAS YAML) and MOVING-OVER.md's TrueNAS steps
  (the old apps' host ports, stop then snapshot).

**SRT encryption: one SRT passphrase per install, on by default.** API revision **1.22** (additive). No database schema change (a new secret and a new setting row).

### Added
- **SRT encryption** ([docs/SRT.md → Encryption](docs/SRT.md#encryption)): a random passphrase (32 base64url characters), stored encrypted (secrets scope `srt`), never logged. MediaMTX gets it as `srtPublishPassphrase` / `srtReadPassphrase` in `pathDefaults`, so every SRT and SRTLA sender and every SRT Pull link reader needs it; packets are AES-encrypted end to end from the sender (`srtla_rec` only forwards them).
- Every SRT address Relay shows or returns carries `&passphrase=<URL-encoded>`: OBS setup, extra feeds' ingest details, Pull links, `/api/v1/profiles/{id}/ingest` (what CTD OBS reads). SRTLA endpoints gain `passphrase` (BELABOX/Moblin) and their Moblin URL carries it; `SrtStatus` gains `encrypted`.
- **Settings → OBS setup → SRT encryption**: the passphrase masked with Show and Copy, Regenerate (asks first; senders must be updated), an on/off switch (off is for old senders that can't encrypt). Changes apply to the running MediaMTX without a restart; because MediaMTX recreates its paths, they are refused while a feed is coming in unless you choose **Apply anyway**. Audited without the value.
- `npm run e2e:srt-passphrase`: the real MediaMTX, FFmpeg and SRTLA through Relay's media server: with the passphrase accepted, without or with a wrong one refused, Pull link reads, regenerate at runtime, off.

### Changed
- **On for existing installs too.** An install that had SRT gets a new passphrase on update: every SRT sender (OBS over SRT, BELABOX, Moblin, extra feeds) and every SRT Pull link has to be updated with its new address. Settings → OBS setup says so until dismissed. RTMP is not affected.
- Remote-video advice everywhere (docs, OBS setup, extra feeds, Remote access): OBS outside your network sends over a forwarded SRT port (8890/udp, 5000/udp for SRTLA), encrypted with the SRT passphrase; RTMP 1935 is never forwarded; the web UI and the apps use Relay's own HTTPS on a forwarded 443/80, or the optional Cloudflare tunnel. The VPN/Tailscale suggestions are gone.
- The log redactor also hides `passphrase=` values.

**OBS uplink.** API revision **1.21**. No database change.

### Added
- **OBS uplink: OBS never has a port opened.** The CTD OBS plugin can connect out to Relay and keep
  one WebSocket open (`GET /api/v1/apps/{appId}/obs/uplink`, `obs:write`; docs/API.md §12.3). Relay
  then reaches OBS through it for CTD Live mobile and Test connection, with OBS on any network:
  - one uplink carries several obs-websocket sessions at once (`<channel> <payload>` text frames);
  - the plugin answers OBS's password challenge on the OBS computer, so the password never reaches Relay;
  - a connected uplink is used first; dialling OBS on the LAN stays as the fallback;
  - it works through a forwarded 443, the Cloudflare tunnel and, on the LAN, the plain-HTTP port.
- Settings → API → **OBS on your computer** says "Connected from OBS, no port needed" while a plugin's
  uplink is up, and Test connection says which way it reached OBS.
- `PUT /api/v1/apps/{appId}/obs-websocket`: `password: null` takes back a password the plugin shared;
  the answer says whether the app's uplink is connected.

The plugin side is in the CTD OBS repo.

**The Studio, one sign-in, the internal link and the OBS webhook, remote access, the import.** API
revision **1.20** (additive). Relay's database schema is unchanged; Overlay's data lives under
`DATA_DIR`.

### Added
- **API 1.20** (docs/API.md §20):
  - **OBS webhook** `POST /api/v1/hooks/obs/{secret}` (no token: a secret per profile, made,
    replaced and revoked in Settings → OBS → OBS webhook) for an OBS script, Advanced Scene
    Switcher or a Stream Deck: `{ recording, streaming, scene, canvas }` become the same
    `obs.output` / `obs.scene` events as the plugin's, from app id `obs-webhook`;
    `GET /api/v1/profiles/{id}/obs` lists it with `webhook: true`. Admin routes
    `GET`/`POST /api/obs-webhooks`, `DELETE /api/obs-webhooks/{profileId}`.
  - **The internal link:** at startup Relay issues the built-in token "Relay Pro Studio (built in)"
    (can't be revoked: `409 builtin_token`), writes it to `$DATA_DIR/overlay-config/relay-internal.token`
    (0600), and serves `/api/v1` on a loopback-only listener (`RELAY_INTERNAL_PORT`, default a free
    port). The Studio connects through it with no pairing, so CTD OBS gets overlays, scenes and the
    summary from Relay as before.
- **The Studio** (docs/relay-pro/STUDIO.md): Relay runs CTD Overlay as a child process
  (`OVERLAY_DIR`, `OVERLAY_PORT` 4848; `STUDIO=off` turns it off), restarts it with backoff, and
  serves it under `/studio/` (admin UI and API), `/o/`, `/sdk/` and `/media/` on its own port. A
  crash in Overlay never stops a stream. `GET /api/system/studio` (state, pid, restarts, last exit)
  and `"studio": "<state>"` on `/healthz`. One image: the repository root's `Dockerfile`.
- **One sign-in** (docs/relay-pro/SIGN-IN.md): people sign in to Relay; Relay passes who they are
  to Overlay in a signed `x-relaypro-identity` header over loopback (HMAC-SHA256, 30 s, one use, its
  secret in `$DATA_DIR/overlay-config/relay-identity.key`), stripped from every incoming request.
  Admins are Overlay admins, operators operators, the one who set Relay Pro up its owner.
- **Cloudflare tunnel, optional** (docs/relay-pro/REMOTE-ACCESS.md): an alternative to forwarding
  443/80, off unless a token is set (Settings → Remote access, or `TUNNEL_TOKEN`). Relay runs
  `cloudflared` 2026.11.2 (pinned, checksum-verified; `CLOUDFLARED_BIN`) with the token in its
  environment and its log redacted, on a loopback listener of its own (`TUNNEL_PORT`, 8090) whose
  requests count as internet traffic. `services.publicBaseUrl()` falls back to the tunnel's
  hostname. With a token set, `TLS_MODE=auto` skips Let's Encrypt, so a forwarded 443 beside the
  tunnel serves the self-signed certificate: use one or the other. Admin routes
  `GET`/`PUT /api/remote-access`, `PUT`/`DELETE /api/remote-access/token`.
- **The import command** (docs/relay-pro/MOVING-OVER.md): `relay-pro import --relay <dir>
  --overlay <dir> --overlay-config <dir>` (`npm run import` from `relay/`) moves regular CTD Relay's
  and CTD Overlay's data into Relay Pro's `DATA_DIR`: databases with `VACUUM INTO`, both master keys
  checked to decrypt first, `--dry-run`, `--force` (a `pre-import-<time>/` backup), `--live`. The
  old directories are only read. Overlay's paired CTD Relay connection becomes the built-in one.

## 0.2.120 (2026-11-29)

**Low-delay Pull link settings for OBS.** Includes everything in 0.2.110 (SRTLA, not tagged on its own). API revision **1.19** (unchanged). No database change. Runbook: [docs/RELEASE-v0.2.120.md](docs/RELEASE-v0.2.120.md).

### Added
- **The Pull link card shows the exact OBS Media Source settings** under each address, RTMP and SRT, ready to copy:
  - FFmpeg Options `fflags=nobuffer probesize=32768 analyzeduration=0`;
  - Input Format (empty, or `mpegts` for SRT);
  - Network Buffering 0 MB;
  - hardware decoding on, and restart-on-active off;
  - a one-line why (players buffer when they start and keep that delay).

  **Copy with steps** includes them. A **Check your delay** help has the five-minute clock test.
- `npm run e2e:srt` also measures Media Source option strings through Relay, and checks that both tracks are found.

### Changed
- The last places the web UI said "guest feed" now say **extra feed**:
  - the empty card, the **Add extra feed** button and the slot limit;
  - the route help, and the route refusal "Nothing is being sent to this extra feed right now";
  - the codec warning;
  - the issue titles and messages, "Extra feed "…" lost" and "Extra feed "…" is HEVC", which CTD Live also shows.

  The issue kinds (`guest.feed.*`), the API, the `/guest/<slot>` address and the settings are unchanged.

### Docs
- New **docs/README.md**: what each guide is for (extra feeds, routes, Pull link, SRT, SRTLA, stream issues, permissions, feed timing, reports …), linked from the README.
- docs/GUEST-FEEDS.md, PREVIEW.md, SECURITY.md and SRT.md say "extra feeds" for the UI, with a naming note: the address and the API keep *guest*.

### Fixed
- **docs/PULL-LINK.md recommended `probesize=32`, which gives no picture at all** (measured with the real MediaMTX/FFmpeg). It now recommends `fflags=nobuffer probesize=32768 analyzeduration=0`:
  - a joining player starts ≈0 s behind over RTMP, and the SRT latency over SRT;
  - video and audio are both found;
  - without options it starts 1.35 s / 5.5 s behind.

  docs/SRT.md's suggestion (`probesize=500000`) gave no picture over SRT and is replaced too.

## 0.2.110 (2026-11-26, not tagged: shipped in 0.2.120)

**SRTLA: bonded SRT ingest from BELABOX and Moblin.** API revision **1.19** (additive). Database: no change (schema **v4**; 0.2.80, 0.2.90 and 0.2.100 still open it). Passthrough stays the default; nothing transcodes. Runbook: [docs/RELEASE-v0.2.110.md](docs/RELEASE-v0.2.110.md).

### Added
- **SRTLA ingest** ([docs/SRTLA.md](docs/SRTLA.md)): Relay supervises upstream `srtla_rec` ([BELABOX/srtla](https://github.com/BELABOX/srtla), AGPL-3.0, pinned to `37862da3d0c13b46956efd3f88877053293d97d6`, unmodified) on its own UDP port (`SRTLA_PORT`, default **5000/udp**, `0` = off; `EXPOSE 5000/udp`, compose and the TrueNAS YAML map it). It forwards to the local SRT listener (`127.0.0.1:SRT_PORT`), so a bonded sender publishes a profile's Landscape/Vertical or an extra feed with the same `streamid` and key as SRT. Off, with a plain reason in the status, when `SRTLA_PORT=0`, SRT is off, the port is taken or the binary is missing; Relay works as before. Restarts with backoff, stops with Relay, output redacted.
- **Group cap** `SRTLA_MAX_GROUPS` (default 4), enforced in Relay's auth hook (`srtla_rec` has no option for it).
- **API 1.19:** `srtla` (`{ host, port, streamId, url }`) next to every `srtUrl` (ingest details, `/api/v1/profiles/{id}/ingest`, guest ingest details) and `srtlaStatus` (`SrtlaStatus`), with OpenAPI.
- **Web UI:** Settings → OBS setup gains **Bonded cellular: SRTLA** next to *Low delay: SRT* (Moblin URL and BELABOX streamid per feed, BELABOX/Moblin steps, the UDP port to map and forward); an extra feed's *Copy ingest details* carries the SRTLA lines.
- Docker: a build stage compiles `srtla_rec` from source at the pinned commit for each target architecture; its license is in `/usr/share/doc/srtla/`. `npm run setup-tools` builds `srtla_rec` + `srtla_send` into `./tools` when `cc`, `make` and `git` are there (Linux), else skips with a message (`--skip-srtla` to skip).
- `npm run e2e:srtla`: FFmpeg → `srtla_send` (two links) → `srtla_rec` → MediaMTX through Relay's media server, with the real binaries.

### Security
- Over SRT, a loopback source address no longer grants anything: `srtla_rec` forwards remote senders from 127.0.0.1. The internal reader password reads only over RTMP/HLS, and a guest route's one-time publish key works only over RTMP (Relay itself never used SRT for either).

### Not included
- Bonded link counts per sender: `srtla_rec` doesn't expose them (`srtlaStatus.linkCounts` is `false`).

## 0.2.100 (2026-11-26)

**SRT, the Pull link delay, stream issues in the dashboard, scope upgrades, a Show Profiles audit, and feed timing for CTD OBS.** API revision **1.18** (additive). Database: one new table on its own track (`issue_history`, `issue_history_meta` h1); schema stays **v4**, reports **r1**, guest feeds **g2**, so 0.2.90 and 0.2.80 still open `app.db` after a rollback. Runbook: [docs/RELEASE-v0.2.100.md](docs/RELEASE-v0.2.100.md).

### Added
- **SRT** ingest and SRT pull links (ctd-relay#37, docs/SRT.md) on one UDP port of the bundled MediaMTX (`SRT_PORT`, default **8890/udp**; `0` = off; `EXPOSE 8890/udp`, compose and the TrueNAS YAML map it). The same keys and rules as RTMP: ingest keys publish (profile feeds and extra feeds), only a feed's Pull link read key reads, and the Pull link reader cap counts RTMP and SRT readers together; rotating or turning a link off disconnects SRT readers too. If the UDP port is taken at start, SRT turns off with a plain reason and RTMP works as before; an unmapped port breaks nothing. Addresses carry the internet latency (`latency=500000`, 500 ms); the LAN value (150 ms) is shown as the alternative. Passthrough only (MPEG-TS, H.264 + AAC).
- **API 1.18:** `srtUrl` and `srt` (SrtStatus) on the ingest details, guest ingest details and Pull link admin objects.
- **Stream issues in the web dashboard.** An **issues strip** at the top of the dashboard, and on each profile's row in Profiles: plain-language title, what it affects (feed, destination, OBS source, extra feed), how long it has been open; it appears and clears live (`issue.raised` / `issue.cleared`). **Badges** on the affected feed and destination cards. A **7-day history** (Reports → Issues), bounded: kept 7 days after an issue cleared, 5,000 rows at most, pruned at start and hourly; issues left open by a restart close as `restarted`. A Stream Report lists the issues open during that stream, and its .xlsx/CSV export has an **Issues** sheet (last, so existing CSV numbering is unchanged).
- **API 1.18:** `GET /api/v1/issues/history?profile=<id>|*&limit=` (`status:read`; a profile-limited token sees only its profile), docs/API.md §17.7; a Stream Report session gains `issues`. No existing field or event changes.
- **Scope upgrades (API 1.18, docs/API.md §9.3.1):** a paired app asks for more permissions with the token it already has (`POST /api/v1/pairing/upgrade`, poll `GET /api/v1/pairing/upgrade/{id}`); an admin approves or denies in **Settings → API** (a banner on every page, live). Approving adds exactly the listed scopes to the same token: same secret, same profile, no pairing again. Sensitive scopes are marked with why; `system:admin` is never granted this way. Audited (`scope_upgrade.*`). No database change (the token's existing scopes column).
- **Feed timing for CTD OBS (roadmap F6, API 1.18, docs/API.md §19):** `GET /api/v1/profiles/{id}/timing` (`status:read`) and the opt-in `feed.timing` event (about 1/s per measured feed; sent only to `/events` streams that name it exactly, never buffered or replayed). Per feed (landscape, vertical, every extra feed): the stream's own timestamp, Relay's receive time, extra transit over the best of the last 30 s and that best, jitter (RFC 3550), fps, and an SEI `HH:MM:SS:FF` timecode when the stream carries one (H.264 `user_data_unregistered`). Copy readers only (no decode), only while an app asks, stopped 30 s after; `FEED_TIMING_MAX` (default 8, `0` = off) caps them server-wide. Measured: about 3 % of one core per measured 1080p feed. Read-only, no keys; the clock is the existing `GET /api/v1/clock`.
- `npm run e2e:srt`: SRT end to end with the real MediaMTX/FFmpeg, and the delay measurement (steady state and how old a joining reader's first frame is, with low-delay and default reader settings).

### Fixed
- **Show profiles (audit, API 1.18, no new fields):** a malformed body on `POST /api/v1/profiles/{id}/show/revisions` or `POST /api/v1/blobs/check` answered `500 internal` (and was logged as a server error); it is now `400 invalid`. A save body over the route's ~3 MB limit is `413 limit`, as docs/API.md §14.4 says (was `413 invalid`). A `value` in a manifest `secrets[]` entry is now dropped on save and when a revision is read (also for revisions saved before): the manifest is readable with `show:read`, so the value would have reached tokens without `show:secrets`. Dropped, not refused, so a plugin that still sends one keeps saving; the values belong in the save body's `secrets`. Deleting a profile that had asset-library entries now emits `library.changed`, so library mirrors drop them. A save that stores secrets writes a `show.secrets.write` audit entry (count only).

### Docs
- docs/API.md: the `show:*` scope rows and the show-profile problem codes were listed twice; §14 examples use `relay.example.com`; §14.7 says how a library mirror spots deletions. OpenAPI: `304` on the bundle download.
- [docs/PULL-LINK.md](docs/PULL-LINK.md): where the ~4 s Pull link delay comes from. Relay adds about nothing (136 ms through Relay against 137 ms direct, loopback), a player with FFmpeg's default settings starts 1.35 s (RTMP) or 5.5 s (SRT) behind and keeps it; the best OBS Media Source settings, a VLC Video Source alternative, and a five-minute test to find the rest.

## 0.2.90 (2026-11-25)

**Guest feeds (Relay F1 / CTD OBS F1)**, shown in the web UI as **Extra feeds**, with routing and Pull links. A remote camera operator or guest sends video to Relay over RTMP; CTD OBS pulls it in as a source (CTD Relay Feed) over LL-HLS behind Relay's auth. Guest feeds are **never restreamed** to destinations. API revision **1.17** (additive; the read uses the existing `feeds:watch` scope). Database: two new tables on their own track (`guest_feeds`, `guest_routes`, `guest_feeds_meta`); schema stays **v4**, reports **r1**, so 0.2.80 still opens `app.db` after a rollback. Runbook: [docs/RELEASE-v0.2.90.md](docs/RELEASE-v0.2.90.md). Guide: [docs/GUEST-FEEDS.md](docs/GUEST-FEEDS.md).

### Added
- **Guest feed slots per profile** (default 4, `GUEST_FEEDS_MAX`): a name and an own ingest key each. Guests publish to `rtmp://<relay host>:<RTMP port>/guest` with stream key `<slot>?key=<key>`, on the same MediaMTX, port and key check as OBS's feeds. Keys are encrypted (secrets scope `guest:<profileId>`), never logged, and can be rotated (the guest is disconnected, the old key stops at once) or revoked from the web UI.
- **Web UI: Extra feeds card** (the guest feeds; labelled so it also fits your own extra inputs, like a second camera) on the dashboard, under the feed cards: add, rename and remove slots, **Copy ingest details**, rotate/revoke keys (admins); state, codec, resolution, bitrate, a thumbnail and **Watch** (everyone signed in). A **How to send video to an extra feed** help covers OBS, Larix and other RTMP apps.
- **External API 1.17** (docs/API.md §18): `GET /profiles/{id}/guest-feeds` and `…/guest-feeds/{slot}/preview` (`status:read`); `…/guest-feeds/{slot}/live.m3u8` and `…/live/{file}` (`feeds:watch`): the 0.2.60 live preview machinery (LL-HLS on demand, passthrough, proxied, a viewer cap, an idle stop). Events `guest.feed.status` and `guest.feeds.changed`; issue kinds `guest.feed.offline` and `guest.feed.codec` (subject `guest.feed`) on the 0.2.80 alert contract. Problem code `unknown_guest_feed`.
- **Limits for a weak CPU-only server:** no transcoding or probing of guest feeds; muxing only while watched; `GUEST_FEED_MAX_VIEWERS` (default 2) players per guest feed; a bitrate warning above `GUEST_FEED_WARN_KBPS` (8000); a guest above `GUEST_FEED_MAX_KBPS` (20000) for 10 s is disconnected. H.264 + AAC only (the codec guard, `problem`).
- `npm run e2e:guests`: guest feeds with the real MediaMTX/FFmpeg, and the starvation measurement (docs/GUEST-FEEDS.md → What we measured).
- **Guest feed routing** (docs/GUEST-FEEDS.md → Routing, docs/API.md §18.8): **Send this feed to…** on the Extra feeds card. A guest feed can go, passthrough only (`-c copy`, never transcoded), to up to 3 **custom RTMP/RTMPS servers** (URL + stream key; keys encrypted in secrets scope `guest-route:<id>`, write-only, never logged) or into a **profile's Landscape or Vertical feed** (its own or another's), where it works exactly like a feed from OBS (feed card with "Source: extra feed <name>", codec guard, Go live, test mode, destinations, reports, alerts). Started by hand or **when the feed is online**; stopped when the guest stops. Guards: OBS's own feed always wins (routing into an input OBS is sending is refused; OBS coming back stops the route), one route per input, no manual start/stop of a profile route while that profile is live, a route never starts Go live, custom servers can't be loopback, link-local or this Relay (LAN hosts allowed unless the owner turns them off). External API (additive): `GET /profiles/{id}/guest-routes`, `…/guest-feeds/{slot}/routes` (`status:read`); `POST`/`PATCH`/`DELETE`/`start`/`stop` (`system:admin`); problem codes `unknown_route`, `invalid_target`, `input_busy`, `session_live`, `route_active`, `exists`. Database: table `guest_routes` (g2 on the guest feeds' own track; schema stays v4).

- **Pull link** (docs/GUEST-FEEDS.md → Pull link): a guest feed, or a profile's own Landscape or Vertical feed, can have an RTMP address with its **own read key** to paste into an OBS Media Source or VLC (no extra server). Off until an admin turns it on; the read key only reads (it never publishes, and an ingest key never reads), is encrypted (secrets scope `pull`), and rotating it or turning the link off disconnects its readers. At most `PULL_LINK_MAX_READERS` players per feed (default 2; `0` turns pull links off). Passthrough, never transcoded.

### Changed
- `LivePreviewService` and `PreviewService` take any stream key (a feed or a guest slot); the feed routes behave as before.
- MediaMTX's LL-HLS server also starts when `LIVE_PREVIEW_MAX_VIEWERS=0` but guest feeds can be watched.

### Changed (VP check)
- An **automatic** profile route ("when the feed is online") no longer takes the input of a live profile that OBS was feeding. Before, if a live profile's OBS feed dropped for a moment and the guest came online, the route could take that input and the guest would reach the live destinations; now it waits (state *Blocked*, "… is live"). A route that was itself the input's source still resumes when its guest comes back, like OBS reconnecting.
- The web UI says **Extra feeds** instead of Guest feeds (card title, help, Watch label, "Source: extra feed …" on a feed card, Pull link label). The RTMP address (`/guest/<slot>`), the API (`/guest-feeds`, `guest.feed.*` events) and the database are unchanged.

### Not in this release
- **SRT** ingest and SRT pull links (ctd-relay#37): not finished or measured yet (delay numbers, tests, docs); planned for the next release. It needs one UDP port mapped on the app.
- The Pull link shows about 4 s of delay in a second OBS (RTMP read + OBS Media Source buffering); parked, to be measured hop by hop before anything changes.
- An SRT read path (lower latency) needs a UDP port: out of scope, room left in the contract (API.md §18.7).
- RTMPS/SRT ingest for guests. Guests outside the network connect through a VPN; the RTMP port is never forwarded (docs/SECURITY.md, docs/GUEST-FEEDS.md).

## 0.2.80 (2026-11-24)

**Alerts and transcoding.** One alert contract for the suite, `issue.raised` / `issue.cleared` (Relay F2), that CTD Live and the CTD OBS plugin build on; and per-destination transcoding (Relay F3, #1), CPU-first and **off by default**, with a CPU guard. Includes everything in 0.2.70 (overlay summaries). API revision **1.16** (additive, no new scope). No database change: schema **v4**, reports **r1** (a destination's transcoding profile is one settings row, `transcode.profile.<id>`), so 0.2.70 still opens `app.db` after a rollback. Runbook: [docs/RELEASE-v0.2.80.md](docs/RELEASE-v0.2.80.md).

### Added
- **Issues: one alert contract for the suite (Relay F2).** Two new events on `/api/v1/events`, `issue.raised` and `issue.cleared` (`status:read`), tell every CTD app that something is wrong and when it is fixed. Relay raises `feed.offline` (a live session's feed from OBS went away and OBS didn't stop on purpose), `destination.down` (a destination stayed down 5 s; critical once Relay gave up), `stream.down` (every destination is down) and `obs.output.down` (OBS reconnecting), and passes on the CTD OBS plugin's issues as `obs.issue`. Each issue has a stable `id`, a `severity` (`info` / `warning` / `critical`), a `subject`, and a `resolution` when it clears (`recovered`, `ended`, `removed`, `stale`). Hold times keep one-second blips from becoming alerts, an OBS stream stopped on purpose is not one, and a show still being set up (a session waiting for its first feed) gets 30 s before anything is said. `GET /api/v1/status` carries the open ones in `issues`. Kept in memory only. See docs/API.md §17 and docs/CONTRACTS.md → Alert contract.
- **`obs.failover`**: a new OBS event type the CTD OBS plugin sends when it switches program away from a dead feed. Relay re-emits it on `/events` and keeps no state. `obs.issue.raised` may carry `onProgram` and `scene`.
- **OBS dock:** lists the open issues that aren't a down destination, and flashes and beeps for a new critical one when Alert is ticked.
- **Transcoding (#1).** A destination can get a re-encoded version of the feed instead of the copy: send one high-quality H.264 feed from OBS (for example ultrawide, or 1080p60) and let Relay make what the platform accepts. The feed must be H.264: Relay reads feeds over classic RTMP, so an HEVC/AV1 feed is held by the feed codec guard for transcoding destinations too. Off by default twice over: **Settings → Transcoding → Allow transcoding on this server**, then **Destinations → Edit → Transcoding** per destination (codec, frame size, frame rate, bitrate, encoder, audio). Only what the platform takes and this server can encode is offered. Built around CPU encoders (`libx264`, `libx265`, `libsvtav1`); a GPU encoder is used where it passed the startup test.
- The dashboard card shows what a destination encodes, with which encoder and how fast. If the encode runs slower than real time it warns; after 30 s (or when the encoder keeps failing) the destination sends the original feed instead when the platform accepts it, keeps transcoding with the warning when it doesn't, or stops if set to. Other destinations are never affected, and a destination without transcoding is pushed exactly as before.
- **Settings → Transcoding** also lists every encoder with its test result and has **Check again**. At most 2 destinations transcode at once by default (1 to 8).
- **CPU guard.** A CPU encode the server's own test puts at 100 % or more of real time is refused on save, with what to lower (on a 3.07× libx264: 1080p60 refused, 1080p30 and 720p60 allowed). At every start, a CPU encode doesn't start while Twitch Dual Format through Relay or another CPU transcode is already behind, or when it and the CPU transcodes already running would reach 100 %: the destination sends the original feed (or stops, or transcodes with a "may stutter" warning when the platform can't take the original). The destination form shows a CPU warning for every CPU encode, and Settings → Transcoding a "CPU only" warning when no GPU encoder works.

### Changed (SR check)
- The alert contract is **API 1.16 / docs/API.md §17**: it was written as 1.12 / §16, which 0.2.40 and 0.2.50 took in the meantime. Event names, fields, kinds, severities, hold times and resolutions are as documented in PR #25.
- `obs.output.down` is raised for an OBS output that keeps reconnecting while its feed never reached Relay this session (no `feed.offline` covers it then), as §17.2 says; it is still folded into a lost feed's `feed.offline`.
- Transcoding stores its profile in the settings table instead of migration v5's `destinations.transcode_json`, so the schema stays v4 and the rollback is "change the image back".

### Docs
- [docs/TRANSCODING.md](docs/TRANSCODING.md) §0: what the first version does, where it differs from the design, the CPU guard, and why the feed must be H.264.
- docs/DEVELOPMENT.md: `scripts/transcode-cpu.ts`, transcoding's CPU check (copy vs libx264 through MediaMTX, next to the guard's estimate).

### Not in this release
- Transcoding an HEVC or AV1 feed: Relay reads feeds over classic RTMP, so the feed codec guard holds those for every destination, transcoding ones included (a read path that carries HEVC/AV1 is a follow-up).
- Issues in the web dashboard (it keeps its toasts); open issues are in memory only.
- CTD Overlay's two addresses (`meta.addresses`, ctd-overlay#23) need no Relay change: overlay `meta` is stored and passed to `apps:read` as sent.

## 0.2.70 (2026-11-21)

**Overlay summaries** for the CTD OBS plugin's **CTD Overlays** dock: CTD Overlay's version and its templates' updates, through Relay (Relay is the hub: the plugin never talks to CTD Overlay). Includes everything in 0.2.60 (feed previews). API revision **1.15** (additive, no new scope). No database change: schema **v4**, reports **r1**, so 0.2.60 still opens `app.db` after a rollback. Runbook: [docs/RELEASE-v0.2.70.md](docs/RELEASE-v0.2.70.md).

### Added
- **API (1.15):** `PUT /api/v1/apps/{appId}/summary` (`apps:write`, only the token that registered the app: `404 not_found` before registration, `409 app_owned` for another token) and `GET /api/v1/profiles/{id}/overlay-summary` (`apps:read`; a token limited to a profile reads only that one, `403 profile_forbidden`). docs/API.md §9.5, OpenAPI schemas `OverlaySummary`, `OverlaySummaryTemplate`, `OverlaySummaryOverlay`.
- The summary (`ctd-overlay-summary/1`): the server's version, the admin UI's address (origin only: no credentials, query or fragment), each template's installed, oldest-in-use and newest version, its source (`owner/name` and release tag prefix: one repository can hold several templates), whether updates move by themselves, the update kind (patch / minor / major), a problem **code** (never the message), up to 8 plain lines of release notes, and the overlays that wait for the operator and why.
- Kept apart from the registration, so an overlay resource's `meta` stays within its 4 KB. At most 64 KB per app (200 templates, 500 overlays), **in memory only**, every field the schema doesn't name is dropped before it is stored (an overlay's URL or key, a token, an error's stack), control and bidi-override characters are refused. A profile's view holds only the overlays the app registered for that profile and the templates they use (plus templates no overlay uses). Forgotten when the app unregisters or another token takes its id.

## 0.2.60 (2026-11-21)

**Feed previews**: see what OBS sends to Relay without leaving the web UI. Includes everything in 0.2.50 (Stream Reports). API revision **1.14** (additive). No database change: schema **v4**, reports **r1**, so 0.2.50 still opens `app.db` after a rollback. See [docs/PREVIEW.md](docs/PREVIEW.md). Runbook: [docs/RELEASE-v0.2.60.md](docs/RELEASE-v0.2.60.md).

### Added
- **Feed thumbnails** on the dashboard's Landscape and Vertical feed cards and on every profile's row in **Profiles**: a frame of each feed in its own shape (16:9, 9:16), refreshed while the page is on screen and the feed is online (asked for 3 s after the last frame arrived: about every 5–6 s with 2 s keyframes); an "Offline" placeholder otherwise. Nothing is fetched from a background tab.
- **Watch:** a live player for a feed, about 2 s behind (2.1 s measured), muted until you turn the sound on, with volume (remembered per browser) and an audio level meter. It is the bundled MediaMTX's Low-Latency HLS, passed through unchanged (no transcoding), muxed only while someone watches (stops ~30–40 s after the last player closes), and proxied through Relay's own HTTPS server with the same login as the web UI. MediaMTX's HLS server listens on loopback only. At most 4 players per feed at once (`LIVE_PREVIEW_MAX_VIEWERS`; `0` turns Watch off). Played with hls.js 1.7.4 (bundled, loaded only when you press Watch) or Safari's own HLS player.
- An **HEVC/AV1 feed** shows the codec warning in place of the thumbnail and has no Watch button (the feed codec guard's message says what to change in OBS).
- **API (1.14):** `GET /api/v1/profiles/{id}/feeds/{feed}/live.m3u8` (+ `live/{file}`) with a new scope, **`feeds:watch`** ("Watch the feeds live"), header auth only, for CTD Live Studio, CTD Live mobile and the CTD OBS Producer. Existing tokens and paired apps don't get it; the JPEG previews stay under `status:read`. New problem codes `feed_codec`, `viewer_cap`, `live_off`, `live_ended`. docs/API.md §10.
- Web UI routes `GET /api/profiles/{id}/feeds/{feed}/preview.jpg`, `…/live.m3u8`, `…/live/{file}` (any signed-in user).
- `npm run e2e:preview`: the previews end to end in Chromium with the real Relay, MediaMTX and FFmpeg, including the CPU/RAM they cost. `npm run smoke` also checks LL-HLS against the real MediaMTX.

### Changed
- The JPEG preview is cached 2.5 s instead of 5 s, so a 3 s refresh always gets a new frame (still at most one grab per feed per 2.5 s, however many clients ask).
- Content-Security-Policy: `media-src 'self' blob:` (the player's Media Source).
- New settings `LIVE_PREVIEW_MAX_VIEWERS` (default 4) and `MEDIAMTX_HLS_PORT` (default 9996, loopback; never map it). `.env.example`, docs/SECURITY.md → Live preview.

### Changed (Senior check)
- **Viewer cap:** a player holds its place from the moment it asks for the playlist, not from when MediaMTX answers. Before, players opening at the same moment all passed the check (12 logins opening at once on a cold feed all got a player with a cap of 4), and a request abandoned while MediaMTX started the muxer still took a place for 15 s. Now an abandoned request gives its place back (the abort reaches MediaMTX too).
- **Live video has its own API scope, `feeds:watch`,** instead of `status:read`: every paired app holds `status:read`, and live video with sound (and a feed's full bitrate per player, out of the upload the restreams use) is more than status and still frames.
- **Watch plays about 2 s behind instead of ~1 s** (hls.js `liveSyncDuration: 2`): at MediaMTX's own target hls.js kept under a second buffered and rebuffered in 3 of 3 one-minute runs on the dashboard (3–6 frozen seconds each, then catching up at 1.2× into the next stall); at 2 s none did.
- **Safari's own HLS player** (Safari without Media Source, e.g. iOS before 17.1) plays the sound through the `<video>` element without the level meter: WebKit gives a Web Audio graph silence for an HLS `<video>`, which would have muted it.
- docs/PREVIEW.md: reverse proxy notes for Caddy (nothing to add; leave `flush_interval` out; `encode` is fine; HTTP/2) and nginx, measured resource safety. `scripts/preview-stress.ts` repeats the SR measurements (restream with and without 4 players, also on one CPU; cap; opens abandoned during a cold start; killed tab; frozen network; 100 open/close cycles; hidden page).

### Cost
- Thumbnails: about 5 % of one core while a page shows them; a player: a few percent more on Relay and MediaMTX, ~35 MB RAM per feed being watched; nothing while no preview is shown. Each player uses the feed's bitrate in bandwidth (upload, when watched from outside). Measured numbers in docs/PREVIEW.md → What it costs.

## 0.2.50 (2026-11-20)

**Stream reports**: every stream's viewers per platform over time, chat per minute, what went wrong and when, and who in your audience chats, joins and watches the most, on a new **Reports** page with **Excel (.xlsx)**, CSV and JSON export. API revision **1.13** (additive). Database schema stays at **v4**: the report tables have their own schema track (`reports_meta`, r1), so 0.2.40 still opens `app.db` after a rollback and ignores them. See [docs/REPORTS.md](docs/REPORTS.md). Runbook: [docs/RELEASE-v0.2.50.md](docs/RELEASE-v0.2.50.md).

### Added
- **Reports page** (main menu, every signed-in user): every stream of a profile (session start to end) with duration, peak and average concurrent viewers, viewer-minutes (labelled as such, not unique viewers), chat messages and chat per 1k viewer-minutes, unique chatters, recoveries, errors and uptime, per platform and in total; date-range totals; a stream page with viewers over time per platform + total, chat per minute, the per-platform table, destinations (canvas, Dual Format), titles, feeds and the event timeline. Charts are built in (SVG, no new dependency), keyboard-readable and have a table view.
- **Recording** from Relay's own events, never in the go-live path: titles with change times, test mode, destinations, live periods, recoveries, errors and blocked feeds, viewers every 30 s and on every change (unknown stays unknown, never 0), chat per platform per minute, feed codec/resolution/fps/bitrate/keyframe interval per minute and offline periods.
- **Audience** (on your self-hosted Relay): per person and stream, messages, joins, other chat events and first/last message time; never message text. Leaderboards per stream or date range, all platforms or one: Top chatters, Most loyal, Longest watch time, Newest regulars; a page per viewer. Watch time only where the platform says who is there: Twitch's chatters list, read every 5 minutes (new optional Twitch permission `moderator:read:chatters`; reconnect the account once). Elsewhere "attended" means chatted or joined. Instagram's "and N others joined" counts as N anonymous joins.
- **Privacy**: Reports → Recording and privacy (admin): turn recording or audience tracking off, keep reports for 90 or 365 days or everything, and **Forget this user** (audited without the name).
- **Export**: **Excel (.xlsx)** by default, written by Relay itself (no add-ons or macros): sheets Summary, Per platform, Viewers (30 s samples, a column per platform + Total, with a native line chart), Chat per minute, Events, Top chatters, Audience, Anonymous joins, Feeds; frozen headers, real dates, durations and numbers, column widths, times in your time zone. Also CSV (a .zip, one file per sheet) and JSON. Per stream or date range.
- **API**: scope `reports:read` ("Read stream reports" in Settings → API, shown as sensitive) and `GET /api/v1/reports/sessions`, `/reports/sessions/{id}`, `/reports/sessions/{id}/export?format=xlsx|csv|json`, `/reports/summary`, `/reports/export?from&to&format`, `/reports/audience`, `/reports/audience/users/{id}` (docs/API.md §16).

### Changed (Senior check)
- Recording does no database work while chat and status events are passed on: writes are queued and written together right after, chat counts and people every 30 s with the viewer sample. Settings are read once per sample, not per chat line.
- **Forget this user** also forgets what the recorder holds in memory during a live, overwrites the deleted rows and empties the write-ahead log, so the name is not left in `app.db` or `app.db-wal` (backups and snapshots keep theirs). Turning audience tracking off during a live drops what was added up since the last write.
- Retention deletes 20 streams per transaction and pauses every 50 ms.
- The Reports list and date ranges read one stream at a time and keep the numbers of streams that have ended (worked out in the background after start-up), instead of reading every viewer sample on every look.
- Exports: a name or detail cut in the middle of an emoji no longer makes an invalid .xlsx; event details never keep a URL's path or query or a key.
- `scripts/report-sample.ts` writes a sample report (.xlsx, CSV, JSON) from a simulated stream with synthetic names.

### Notes
- Defaults: recording **on**, audience tracking **on** (names, counts and times per stream, never message text; the leaderboards of who chats, joins and watches the most), reports kept for **365 days**. All three are in Reports → Recording and privacy (admin), with **Forget this user** on each viewer's page.
- Past streams are not backfilled: Relay kept no viewer or chat counts before this version.
- Reconnect Twitch accounts once for watch time (new optional permission `moderator:read:chatters`); without it Twitch reports chatters and joins only, like the other platforms.

## 0.2.40 (2026-11-20)

Feeds in HEVC/AV1 are blocked with a clear message instead of retrying forever, and Instagram comments get the fixes from the first live run on 0.2.30. API revision **1.12** (additive). Database schema stays at **v4** (no migration). Runbook: [docs/RELEASE-v0.2.40.md](docs/RELEASE-v0.2.40.md).

### Fixed (Instagram comments)
- **No comments were read on Instagram's current page.** The comment box sits in a 76 px footer, four parents down from the box that holds the tabs, the comment rows and that footer. The reader climbed four parents, stopped at the footer and found no rows ("no Instagram comment rows found yet" in the log). The built-in pack, now **`builtin-3`**, climbs up to 10 parents and stops at one at least 320 px tall (`container.climbLevels`, `climbMinHeight`): the values of the override that fixed it during the live.
- **A small change around the comment box no longer empties the chat.** When the box the climb stops at holds no comment rows but a parent a little further up does (within the climb, in the same column, at least two rows with an avatar), that parent is the container. Pack setting `container.climbPreferRows`, on by default; `false` switches it off.
- **No burst of old comments.** When a changed pack made the panel readable during a live, everything on screen was delivered in the same second (25 comments at once). Comments already on screen when the reader first gets to read them are now history: remembered, never delivered later, not delivered now. This also covers a reader that starts during a live and a panel that opens or renders late. A live younger than 60 seconds has no history, so what is on screen then is delivered, also at the reader's very first read (0.2.30 skipped those). A panel the reader saw empty for 5 seconds has no backlog either. Pack settings `timing.backlogAsHistory` (on by default; off = 0.2.30's behaviour) and `timing.liveStartGraceMs` (60000). The log counts the rows taken as history, and the debug capture has `reader.backlog`.

### Added
- **What Instagram shows when it ends a live.** The `Instagram ended the live` log line now carries every notice and heading on the page (up to 600 characters, with its buttons), which rule fired, how long the live ran, the viewer count, and whether the page was visible, focused and online and its preview still playing. It is read before the notice is closed. A notice the watcher acts on (live ended, removed, interrupted, a warning) is Instagram's own wording and is logged in full; any other text keeps only its interface words and its length, every other word becomes `#` marks, so a name never reaches the log. Never comments, addresses or cookies.
- **Unknown dialogs during a live** are logged once per wording, with their buttons (`Instagram shows a dialog the health watcher does not know (not answered)`): interface words and the length only, as above. Nothing is clicked. A dialog that holds a field, an avatar or a link is never logged.
- The reader says in the log when a stored selector pack override only repeats built-in values and can be deleted.
- **Joins with others.** Instagram's aggregated presence lines ("<name> and 3 others joined", "… and 1 other joined", "… and 12 more joined the live video") are join events (`join: true`) by the named user with a new field **`othersCount`** (`3`) in `chat.message` (API 1.12, docs/API.md). The built-in `classify.join` pattern captures the number in group 1; an override's pattern may do the same. A presence line with no avatar or link to take the name from ("<name> joined the live") is now a join by its first word instead of a comment by "Instagram".

### Changed
- A selector pack override stored on 0.2.30 keeps working and is put on top of `builtin-3`. The override `live-1-climb` from the live run sets values `builtin-3` now has: **delete it after updating** (Settings → Advanced → Revert to built-in). See docs/PLATFORMS.md → Instagram → "After an update".
- docs/PLATFORMS.md → Instagram → "When Instagram ends the live by itself": what is known about Instagram ending Live Producer broadcasts (third-party help pages say about one hour), and what the app logs.

### Fixed (feeds Relay cannot send)
- **A feed in HEVC or AV1 no longer leaves every destination retrying with errors nobody can act on.** Relay passes each feed on unchanged over classic RTMP, which carries H.264 video and AAC audio only. With an HEVC feed, FFmpeg found no video to send and every destination looped in *Retrying* with "Error opening output files: Invalid argument" (YouTube, Kick…) or "Error binding filtergraph inputs/outputs: Invalid argument" (Twitch Dual Format), so the stream reached no one. Now Relay reads each feed's codec from the ingest server's track list and, for a feed it can't send, prepares no live, starts no relay and retries nothing. The destination is **blocked** with what to change: "Landscape feed is HEVC. YouTube gets the stream unchanged and needs H.264. In CTD OBS: Relay dock → Send stream (switches to H.264), or Settings → Output → Video encoder: H.264. It starts by itself once the feed is H.264." And it does: when OBS switches to H.264 the blocked destinations go live without anyone touching Relay. Destinations on the other feed are not affected.
- The same check when a feed's tracks change mid-stream: a live that was running is paused like a lost feed (grace period, then a new live when the feed is H.264 again).
- **Twitch Dual Format through Relay** is also blocked when the landscape feed has no AAC audio, which made FFmpeg fail the same way.
- If a relay does start on such a feed, FFmpeg's two "Invalid argument" errors are shown as the same clear message.

### Added (codec guard)
- **Where you see it:** the dashboard's feed card (`HEVC ⚠` and the fix) and destination cards (`Blocked: HEVC feed`); the Relay dock in CTD OBS (`Landscape: HEVC ⚠`, destinations DOWN with the message, one notice per feed); and the API: `feeds[].problem`, `destinations[].blocked` (phase stays `waiting-for-feed`, `down` is true) and `system.notice` with `kind: "feed.codec"`. `feeds[].video.codec` was already there. See docs/API.md §4, §5.
- A feed whose audio isn't AAC (for example Opus) is sent without sound; Relay now says so on the feed card and in a notice.
- `npm run smoke` publishes an HEVC feed to the real MediaMTX and checks both facts.

### Docs (codec guard)
- docs/PLATFORMS.md: "What every platform receives: H.264 video, AAC audio". docs/OBS-SETUP.md: troubleshooting row.

### Not in this release
- Sending HEVC or AV1 on to platforms that accept it (Enhanced RTMP) and converting a feed on Relay (docs/TRANSCODING.md).

## 0.2.30 (2026-11-19)

API revision **1.11**. Database schema stays at **v4** (no migration; the selector pack override is one row in the settings table). Runbook: [docs/RELEASE-v0.2.30.md](docs/RELEASE-v0.2.30.md).

### Added
- **Instagram chat reader: live-tunable selector pack.** Everything the comments reader knows about Instagram's page (CSS selectors, attribute names, text patterns, timings) is now a JSON "selector pack". The built-in pack is the default. An operator can store an override through the API (`GET` / `PUT` / `DELETE /api/v1/platforms/instagram/chat/selector-pack`); the running reader uses it on its next poll and it is kept across restarts. A pack is data only: it is schema-checked, capped at 16 KB, takes plain CSS selectors and attribute names, and refuses patterns that are slow on long input. See docs/PLATFORMS.md → Instagram → "Tuning the chat reader live" and docs/API.md §15.
- **Instagram chat debug capture.** `POST /api/v1/platforms/instagram/chat/debug` returns, during a live, the structure of the comments panel with every text replaced by its length (class names, roles and attribute names kept; no user names, comment text, addresses or cookies), how many elements each pack selector matches, and the last parse decisions (kept or dropped, and why).
- **`system:admin` API scope** ("Operator tools") for those routes. Only for a token an admin creates in Settings → API for every profile. Pairing never grants it. Every pack change, revert and capture is audited.
- **Settings → Advanced**, a new tab with an "Instagram chat reader" card: the active pack's version, whether it is the built-in one or an operator override, who changed it, and **Revert to built-in**.

### Fixed (Instagram comments)
- **Duplicates.** A re-rendered or re-mounted comment list, switching away from the Comments tab and back, a long list dropping and re-creating rows, a page reload, and a restart of the chat source no longer deliver the comments on screen again. Repeats of the same words are still delivered when they are new comments.
- **Comments tab not selected.** The reader now knows whether the comments panel is showing instead of guessing from "no rows yet", reopens the tab when a re-render moved the producer to another tab, and delivers what was written before the tab opened. A Comments control that does not say whether it is selected is no longer clicked again and again (it could close the panel).
- **Wrong container.** A container guessed from a "Comments" heading before the panel opened is replaced by the real panel when it opens. A list wrapper that looked like a comment row while it held one comment is no longer kept as a row.
- **Pinned comments and notices.** A pinned copy of a comment is not delivered a second time, and the "Pinned" label no longer ends up in comment text. Instagram's own notices in the list are dropped. "… and 3 others joined" is a join event.
- **Text.** Emoji shown as images are read. A mention followed by punctuation keeps its spacing ("@name, hi"). A comment that reads like a label ("now", "like", "pinned") is no longer swallowed. A "more" link is not appended to long comments.
- **Privacy of the log.** When no comments were found, the reader logged short texts from the page, which could include viewers' names and comment text. It now logs counts and names of its own state only.
- **Timing.** While the page cannot be read (reloading), the reader slows its retries (up to 10 s apart) and says so once, instead of retrying every second without a word. A chat source started with an already-cancelled signal now stops at once.

### Changed
- Built-in pack `builtin-2` holds the reader's earlier selectors and patterns, plus: join lines with "and N others", patterns for pinned copies and Instagram notices, "see original" and "more" as labels.

## 0.2.20 (2026-11-18)

API revision **1.10**. Database schema stays at **v4** (no migration). Runbook: [docs/RELEASE-v0.2.20.md](docs/RELEASE-v0.2.20.md).

### Added
- **Overlay scenes (#23).** An overlay resource can list its scenes in `meta.scenes` (`[{ "id", "name", "url" }]`), so the CTD Relay dock in CTD OBS can add a single scene as its own browser source. Relay checks them: `http(s)` URLs of at most 2048 characters, at most 50 scenes, unique ids, 16 KB of JSON in all, and that budget is separate from the 4 KB limit on the rest of `meta`. A malformed `scenes` refuses the registration with `400 invalid` and names the field. `meta` is stored and returned exactly as sent (`GET /apps`, `GET /profiles/{id}/overlays`, `apps.changed`). See docs/API.md §9.2.
- **Transcoding capability check (#20, TC-1).** Once at startup, in the background, Relay asks its FFmpeg which hardware acceleration methods, encoders and decoders it has. Then it runs one short test encode per candidate encoder: 30 synthetic 720p frames to FFmpeg's null output, at low CPU priority, each capped at 15 s. The result is kept in memory and shown in **Settings → About → Transcoding**, and also at `GET /api/system/transcode-capabilities` (signed-in users) and `GET /api/v1/system/transcode-capabilities` (`status:read`). It is read-only: Relay still sends every destination the stream as OBS sends it, and nothing is transcoded.

### Docs
- **Transcoding design (#19):** [docs/TRANSCODING.md](docs/TRANSCODING.md), per-destination transcoding (opt-in, hardware-gated). Only §4, capability detection, is built so far.

## 0.2.10 (2026-11-17)

Bug fix. Schema v4, API 1.9. Runbook: [docs/RELEASE-v0.2.10.md](docs/RELEASE-v0.2.10.md).

- **Pairing again (#21):** an app that pairs again and registers its same id replaces its old connection instead of piling up `-xxxxxx` entries. Stale entries are cleaned up, and the superseded token is revoked 3 minutes later unless it is still in use.
- Dashboard: the vertical feed hint reads "Start the vertical stream in CTD OBS."

## 0.2.0 (2026-11-09)

Show profiles. Schema v4 (migration v3 → v4), API 1.9. Runbook: [docs/RELEASE-v1.9.md](docs/RELEASE-v1.9.md).

- Show profiles (OBS set-ups saved as revisions), content-addressed blobs, asset library and the **Assets** page.
- The ingest host given to OBS follows the public host when the app reached Relay through one (#15).
- "Waiting for <feed>" status instead of idle; fixed destination count (#16).
