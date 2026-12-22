// Relay Max: what the CTD OBS on this server gets on the endpoints a PAIRED CTD OBS uses
// (docs/relay-pro/MAX-INTEGRATION.md → "For Lucia: the built-in connection as built"). The plugin
// inside the child is the same plugin as on a desktop: it asks GET /profiles/{id}/ingest for where
// to send, and reads its input feeds from GET /profiles/{id}/guest-feeds and GET /status. For
// requests that arrive ON THE INTERNAL LINK WITH THE BUILT-IN TOKEN, and for those only, the
// answers carry loopback addresses:
//
//   GET /profiles/{id}/ingest       feeds[].srtUrl: loopback SRT into the profile's own input with
//                                   the server OBS's own publish key, or null (not marked, SRT off).
//                                   Never an RTMP address, never the profile's own OBS key.
//   GET /profiles/{id}/guest-feeds  guestFeeds[].rtspReadUrl: loopback RTSP, that feed's reader
//   GET /status                     feeds[].rtspReadUrl:      credentials. Absent when the RTSP
//                                   listener is off. Never on an input of the profile it runs.
//   GET /profiles/{id}/overlays     items[].url (and its scenes' URLs): at the loopback address the
//                                   Studio marked as the built-in engine's (meta.addresses.builtin),
//                                   where it shared one. The engine's browser draws nothing at
//                                   the server's LAN or public address from inside the container.
//
// Every other client (a paired desktop plugin, a phone, the web UI, the Studio's built-in token)
// gets byte for byte what it got before: this file is not on their path at all (isObsBuiltinRequest
// is false for them, and the routes then run the code they always ran).
//
// The addresses themselves are written in one place, api/obs-local-media.ts (obsLocalReadUrl,
// obsLocalOutput), where the host is the constant 127.0.0.1.

import type { FastifyRequest } from 'fastify';
import type { GuestFeed, GuestFeedList } from '../../../shared/guest-feeds.js';
import { DEFAULT_PROFILE_ID, FEEDS, type ApiTokenInfo, type Feed } from '../../../shared/types.js';
import { obsLocalOf, type ObsLocal } from '../media/obs-local.js';
import { feedPath, guestPath } from '../media/paths.js';
import { srtlaStatusOf, srtStatusOf } from '../media/srt-status.js';
import type { AppServices } from '../services.js';
import { isInternalLinkRequest } from '../studio/internal-link.js';
import { isLocalObsToken, isLoopbackHost } from './obs-local.js';
import { obsLocalMayReadInput, obsLocalOutput, obsLocalReadUrl, OUTPUT_SERVER_MODE_OFF } from './obs-local-media.js';
import type { ApiFeed, ApiIngest, ApiOverlay, ApiStatus } from './types.js';

/** The built-in token of the CTD OBS on this server (by its id; false while none is issued). */
export function isObsBuiltinToken(services: Pick<AppServices, 'repos'>, token: Pick<ApiTokenInfo, 'id'>): boolean {
  return isLocalObsToken(services.repos.settings, token.id);
}

/**
 * The CTD OBS on this server asking: its built-in token, on the loopback internal link. Both, or
 * it is an ordinary request (and v1.ts has already refused the built-in token anywhere else).
 */
export function isObsBuiltinRequest(services: Pick<AppServices, 'repos'>, req: FastifyRequest, token: Pick<ApiTokenInfo, 'id'>): boolean {
  return isInternalLinkRequest(req.raw) && isObsBuiltinToken(services, token);
}

/** The MediaMTX slug of a profile (null = the default profile), or undefined for an unknown one. */
function slugOf(services: AppServices, profileId: string): string | null | undefined {
  if (profileId === DEFAULT_PROFILE_ID) return null;
  const row = services.repos.profiles.get(profileId);
  return row ? row.slug : undefined;
}

/** One output of GET /profiles/{id}/ingest as the built-in token gets it. */
export type ObsBuiltinIngestFeed = ApiIngest['feeds'][number] & {
  /** Why `srtUrl` is null, in plain words to show (not marked, SRT off, CTD OBS off); null when it has an address. */
  srtUrlReason: string | null;
};

export type ObsBuiltinIngest = Omit<ApiIngest, 'feeds'> & { feeds: ObsBuiltinIngestFeed[] };

/**
 * GET /profiles/{id}/ingest for the built-in token: the shape a paired CTD OBS gets (ApiIngest),
 * with `srtUrl` the loopback SRT address into the profile's own input and the server OBS's own
 * publish key, or null with `srtUrlReason`. The RTMP fields (`serverUrl`, `streamKey`, `fullUrl`)
 * are empty strings and `srtla` is null: this OBS never sends RTMP, never gets the profile's own
 * OBS key and never an address off this machine. Holds secrets: never log it.
 */
export async function buildObsBuiltinIngest(services: AppServices, profileId: string): Promise<ObsBuiltinIngest> {
  const obsLocal = obsLocalOf(services);
  await obsLocal?.load();
  const slug = slugOf(services, profileId);
  const feeds: ObsBuiltinIngestFeed[] = FEEDS.map((feed: Feed) => {
    const out = obsLocal && slug !== undefined ? obsLocalOutput(services, obsLocal, profileId, feed, slug) : { url: null, reason: OUTPUT_SERVER_MODE_OFF };
    return { feed, streamKey: '', fullUrl: '', srtUrl: out.url, srtla: null, srtUrlReason: out.reason };
  });
  return { profileId, serverUrl: '', feeds, srt: srtStatusOf(services.media), srtlaStatus: srtlaStatusOf(services.media) };
}

/** A feed object with its loopback RTSP read address, when it has one (the key is absent otherwise, never null). */
function withReadUrl<T extends object>(item: T, url: string | null): T & { rtspReadUrl?: string } {
  return url ? { ...item, rtspReadUrl: url } : item;
}

/** GET /profiles/{id}/guest-feeds for the built-in token: each guest feed with `rtspReadUrl` while the RTSP listener is on. */
export async function obsBuiltinGuestFeeds(services: AppServices, list: GuestFeedList): Promise<GuestFeedList> {
  const obsLocal = obsLocalOf(services);
  if (!obsLocal) return list;
  await obsLocal.load();
  return { ...list, guestFeeds: list.guestFeeds.map((g: GuestFeed) => withReadUrl(g, obsLocalReadUrl(obsLocal, guestPath(g.slot)))) };
}

/**
 * Whether a profile input is an INPUT FEED for the CTD OBS on this server: never one of the profile
 * it runs (those two are its outputs, marked or not), never one marked as fed by it. The auth hook
 * refuses the same reads (mediamtx.ts), so this is what is offered, not the lock.
 */
export function obsBuiltinMayRead(obsLocal: ObsLocal, profileId: string, feed: Feed): boolean {
  return obsLocalMayReadInput(obsLocal, profileId, feed);
}

/**
 * GET /status for the built-in token: `feeds[]` with `rtspReadUrl` on the inputs it may read (a
 * profile it does not run, an input not marked), while the RTSP listener is on. The inputs of the
 * profile it runs are in the list as ever (they are how it sees its own outputs online) and never
 * carry a read address.
 */
export async function obsBuiltinStatus<T extends Pick<ApiStatus, 'feeds'>>(services: AppServices, profileId: string, status: T): Promise<T> {
  const obsLocal = obsLocalOf(services);
  const slug = slugOf(services, profileId);
  if (!obsLocal || slug === undefined) return status;
  await obsLocal.load();
  const feeds: ApiFeed[] = status.feeds.map((f) => (obsBuiltinMayRead(obsLocal, profileId, f.feed) ? withReadUrl(f, obsLocalReadUrl(obsLocal, feedPath(f.feed, slug))) : f));
  return { ...status, feeds };
}

/** `value` when it is exactly an http(s) origin on loopback (what the Studio shares as `builtin`), else null. */
function loopbackOrigin(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const u = new URL(value);
    return /^https?:$/.test(u.protocol) && u.origin === value && isLoopbackHost(u.hostname.replace(/^\[|\]$/g, '')) ? value : null;
  } catch {
    return null;
  }
}

/**
 * GET /profiles/{id}/overlays for the built-in token: each overlay at the address the Studio marked
 * as the built-in engine's (`meta.addresses.builtin`, loopback: overlay/src/app.js shareBase), its
 * scenes' URLs too. The engine reads that address as its local one. An overlay shared without such
 * an address, or whose URL is not at the address it names as its default, is left exactly as it is.
 */
export function obsBuiltinOverlays(items: ApiOverlay[]): ApiOverlay[] {
  return items.map((item) => {
    const addresses = item.meta?.addresses;
    if (!addresses || typeof addresses !== 'object' || Array.isArray(addresses) || typeof item.url !== 'string') return item;
    const a = addresses as Record<string, unknown>;
    const builtin = loopbackOrigin(a.builtin);
    const from = typeof a.default === 'string' && ['local', 'public', 'builtin'].includes(a.default) ? a[a.default] : null;
    if (!builtin || typeof from !== 'string' || !from || !item.url.startsWith(`${from}/`)) return item;
    const at = (url: unknown): unknown => (typeof url === 'string' && url.startsWith(`${from}/`) ? `${builtin}${url.slice(from.length)}` : url);
    const scenes = item.meta?.scenes;
    return {
      ...item,
      url: at(item.url) as string,
      meta: {
        ...item.meta,
        addresses: { ...a, local: builtin, default: 'local' },
        ...(Array.isArray(scenes) ? { scenes: scenes.map((s: unknown) => (s && typeof s === 'object' ? { ...s, url: at((s as { url?: unknown }).url) } : s)) } : {}),
      },
    };
  });
}
