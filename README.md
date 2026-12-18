<p align="center">
  <img src="docs/images/icons/relay-pro.png" alt="Relay Pro icon" width="112" height="112">
</p>

<h1 align="center">Relay Pro</h1>

CTD Relay and CTD Overlay as one product: stream to every platform, merge the chat, and run the
show's graphics, from one server, with one sign-in and one connection for CTD OBS and the phone
app. Self-hosted (TrueNAS or any Docker host), run privately by its owner. AGPL-3.0-only.

**Status: built and audited, not released yet.** Sections 1–6 of
[`docs/PLAN.md`](docs/PLAN.md) are merged, with the OBS uplink, SRT encryption and the audit's
fixes; what still needs the owner or other repositories (the CTD OBS plugin's uplink side, the
first release of the image, a real TrueNAS move) is listed there. Until Relay Pro has run real shows, CTD Relay
and CTD Overlay are the products to use.

## What it is

- **One server.** Relay (`relay/`, TypeScript) is the front door: streaming, platforms, chat, the
  API CTD OBS and CTD Live connect to. It runs Overlay (`overlay/`, plain JavaScript) as a child
  process, **the Studio**, served under `/studio/` on Relay's own address; overlay pages at `/o/`
  there and, for OBS on the LAN, on Overlay's own port 4848 (overlay URLs are permanent).
- **One sign-in.** You sign in to Relay; the Studio takes you as the same person.
- **One connection for CTD OBS and the phone.** The Studio is linked to Relay with no pairing, so
  CTD OBS gets the overlays, scenes and show from Relay. An OBS webhook takes recording and
  streaming from anything else. The OBS computer never has a port opened: the CTD OBS plugin
  connects out to Relay (the OBS uplink; the plugin side is pending in the CTD OBS repository).
- **Shows find their stream**: when a profile goes live, the show it belongs to starts by itself.

## Relay, Relay Pro and Relay Max

| | What it is | State |
| --- | --- | --- |
| <img src="docs/images/icons/relay.png" alt="CTD Relay icon" width="56" height="56"><br>**[CTD Relay](https://github.com/ItsLimitlezz/ctd-relay)** | Multistreaming, one title everywhere, combined chat and the API hub. OBS runs on your own computer. | **Available now** (early). Use it today, with [CTD Overlay](https://github.com/ItsLimitlezz/ctd-overlay) for graphics. |
| <img src="docs/images/icons/relay-pro.png" alt="Relay Pro icon" width="56" height="56"><br>**Relay Pro** (this repo) | Relay and Overlay as one server, as described above. | Built, not released yet |
| <img src="docs/images/icons/relay-max.png" alt="Relay Max icon" width="56" height="56"><br>**Relay Max** | Relay, Overlay and CTD OBS as **one app** on the server. You run the whole show from Relay in a browser: OBS is built in, not a second app, so the show doesn't need an OBS computer. Built from this repository's [`max`](https://github.com/ItsLimitlezz/relay-pro/tree/max) branch. | In testing, not released yet |

Relay Max works best on a server with a graphics card. Without one, it streams landscape at
720p 30 fps, and Relay makes the vertical by cropping the landscape. A 720p camera is the supported
setup on those servers. Relay Pro and Relay Max ship side by side: Relay Pro stays the lighter choice for anyone who runs
OBS on their own computer.

## Run it

- **Docker Compose** (any Docker host): [`docker-compose.yml`](docker-compose.yml) builds the root
  [`Dockerfile`](Dockerfile) (Relay's image with Overlay copied in) and maps every port below:
  `docker compose up -d --build`, then the setup code from `docker compose logs`.
- **The image:** `ghcr.io/itslimitlezz/relay-pro` (amd64 and arm64), published by
  [`.github/workflows/docker.yml`](.github/workflows/docker.yml): a `vX.Y.Z` tag gives `:X.Y.Z`,
  `:X.Y` and `:latest`; a run by hand gives a test build, `:sha-<commit>`.
- **Relay Max** is this server with OBS inside it as well, run from the browser, for shows with
  no OBS computer. Its image, `ghcr.io/itslimitlezz/relay-max`, is built in
  ctd-live-server-pro from the `max` branch here: see
  [docs/relay-pro/MAX-INTEGRATION.md](docs/relay-pro/MAX-INTEGRATION.md) and
  [docs/relay-pro/OBS.md](docs/relay-pro/OBS.md).
- **TrueNAS**: [`deploy/truenas/relay-pro.yaml`](deploy/truenas/relay-pro.yaml) (Install via YAML;
  it keeps the old apps' host ports: 30443, 30080, 1935, 8890/udp, 5000/udp, 4848).
- **Moving over** from CTD Relay and CTD Overlay: `relay-pro import --relay <dir> --overlay <dir>
  --overlay-config <dir> [--dry-run]` with everything stopped. Users, platform accounts and keys,
  API tokens, overlays with their URLs and keys, templates and shows carry over; the old folders are
  only read. Steps and rollback: [`docs/relay-pro/MOVING-OVER.md`](docs/relay-pro/MOVING-OVER.md).

## Ports

| Container port | Host (Compose / TrueNAS) | On the router |
| --- | --- | --- |
| 8443 HTTPS: web UI, API, the Studio, `/o/` | 443 / 30443 | **Forward TCP 443** to it: Relay's own HTTPS with a Let's Encrypt certificate for your public IP (no domain needed) |
| 8080 HTTP: Let's Encrypt, redirect, LAN plain HTTP | 80 / 30080 | **Forward TCP 80** to it (for the certificate) |
| 8890/udp SRT | 8890 | Forward only for OBS or a sender outside your network; encrypted with Relay's SRT passphrase |
| 5000/udp SRTLA | 5000 | Forward only for SRTLA bonding (BELABOX, Moblin) |
| 1935 RTMP | 1935 | **Never** |
| 4848 Overlay's own port | 4848 | **Never** (LAN only, for OBS) |

The Cloudflare tunnel is an **optional alternative** to forwarding 443/80, off unless a tunnel
token is set. With a token set Relay doesn't ask Let's Encrypt for a certificate, so use one or the
other: [`docs/relay-pro/REMOTE-ACCESS.md`](docs/relay-pro/REMOTE-ACCESS.md).

## Documents

| | |
| --- | --- |
| [`docs/PLAN.md`](docs/PLAN.md) | The plan, its sections, their state, and what is left |
| [`docs/relay-pro/STUDIO.md`](docs/relay-pro/STUDIO.md) | The Studio: how Relay runs Overlay, its addresses and settings |
| [`docs/relay-pro/SIGN-IN.md`](docs/relay-pro/SIGN-IN.md) | One sign-in: the identity header, roles, break-glass |
| [`docs/relay-pro/REMOTE-ACCESS.md`](docs/relay-pro/REMOTE-ACCESS.md) | Reaching it from outside: 443/80, remote OBS video over SRT, the optional tunnel |
| [`docs/relay-pro/MOVING-OVER.md`](docs/relay-pro/MOVING-OVER.md) | `relay-pro import`, the TrueNAS move, rollback |
| [`docs/relay-pro/PLATFORM-KEYS.md`](docs/relay-pro/PLATFORM-KEYS.md) | Design: CTD's own platform keys (later) |
| [`relay/README.md`](relay/README.md), [`relay/docs/`](relay/docs/README.md) | CTD Relay: API, OBS setup, SRT, security, platforms |
| [`overlay/README.md`](overlay/README.md), [`overlay/docs/`](overlay/docs/GUIDE.md) | CTD Overlay: the guide, running it, the `skp/1` standard, templates |

## Develop

Each half builds and tests on its own (Node 24): `cd relay && npm ci && npm run typecheck && npm
test`; `cd overlay && npm test`. `cd relay && npm run dev` (with `TLS_MODE=off`) runs Relay with
the Studio from `../overlay`. Rules for working here: [`AGENTS.md`](AGENTS.md).
