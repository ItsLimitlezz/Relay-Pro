// Guest feeds in the web UI (docs/GUEST-FEEDS.md): pure helpers for the Guest feeds card.

import { SRT_LATENCY_DEFAULT_MS, SRT_LATENCY_LAN_MS, srtForApp, srtLatencyParam } from '@shared/srt';
import { codecLabel } from '@shared/feed-codec';
import { formatKbps, guestOrientation, type GuestFeed, type GuestFeedList, type GuestIngestInfo } from '@shared/guest-feeds';
import { IS_MAX, PRODUCT_NAME } from '../edition';
import type { FeedState } from '@shared/types';
import { guestLiveUrl, guestPreviewUrl } from '../api';
import type { StreamSource } from './feed-preview';

/** The guest feed as a FeedState, for the shared thumbnail and player (framed by its orientation). */
export function guestFeedState(g: GuestFeed, profileId: string): FeedState {
  return { profileId, feed: guestOrientation(g), online: g.online, since: g.since, video: g.video, audio: g.audio, bitrateKbps: g.bitrateKbps };
}

export function guestSource(profileId: string, g: GuestFeed): StreamSource {
  return {
    previewUrl: guestPreviewUrl(profileId, g.slot),
    liveUrl: guestLiveUrl(profileId, g.slot),
    label: `Extra feed "${g.name}"`,
    problem: g.problem,
    offlineText: "Nothing is being sent to this feed. The player starts when it is.",
    note: 'What is sent to this feed, unchanged (not re-encoded). Muted until you turn the sound on. Closing this stops it.',
  };
}

/** "1280×720 · H.264 · AAC · 3.5 Mbps", or null while offline. */
export function guestMediaLine(g: GuestFeed): string | null {
  if (!g.online) return null;
  const parts: string[] = [];
  if (g.video?.width && g.video.height) parts.push(`${g.video.width}×${g.video.height}`);
  if (g.video?.codec) parts.push(codecLabel(g.video.codec));
  if (g.audio?.codec) parts.push(codecLabel(g.audio.codec));
  const rate = formatKbps(g.bitrateKbps);
  if (rate) parts.push(rate);
  return parts.length > 0 ? parts.join(' · ') : null;
}

export type GuestStatus = { label: string; tone: 'success' | 'neutral' | 'warn' | 'danger' };

export function guestStatus(g: GuestFeed): GuestStatus {
  if (g.key === 'revoked') return { label: 'Key revoked', tone: 'danger' };
  if (g.online) return { label: 'Online', tone: 'success' };
  return { label: 'Offline', tone: 'neutral' };
}

/** The bitrate warning, or null. */
export function bitrateWarning(g: GuestFeed, list: Pick<GuestFeedList, 'warnAboveKbps' | 'maxKbps'>): string | null {
  if (g.limitedAt) {
    return `Relay disconnected this guest for sending more than ${formatKbps(list.maxKbps)}. Ask them to lower their bitrate.`;
  }
  if (!g.bitrateWarning) return null;
  return `Above ${formatKbps(list.warnAboveKbps)}: ask the guest to lower their bitrate (it costs your server's bandwidth).`;
}

/**
 * What to change in a new stream of Moblin. It starts with Moblin's own SRT, which has no encryption and
 * is refused as long as the server's is on; and with H.265 video, which OBS shows and a browser can't.
 */
export function moblinHint(encrypted: boolean): string {
  const codec = 'the video codec of this stream to H.264/AVC, so that it can be watched in the browser too';
  return encrypted
    ? `In Moblin, set SRT(LA) → Implementation to "Official": its other one can't use the passphrase. And set ${codec}.`
    : `In Moblin, set ${codec}.`;
}

/** What "Copy ingest details" puts on the clipboard (the key is in it: share it only with the guest). */
export function ingestText(name: string, info: GuestIngestInfo): string | null {
  if (!info.streamKey || !info.fullUrl) return null;
  const latencyMs = info.srt?.latencyMs ?? SRT_LATENCY_DEFAULT_MS;
  const lanLatencyMs = info.srt?.lanLatencyMs ?? SRT_LATENCY_LAN_MS;
  const lines: string[] = [];
  if (IS_MAX) {
    // Its RTMP port is never published (relay-max docs/GUIDE.md): an rtmp:// address would never connect.
    const srt = info.srtUrl ? srtForApp(info.srtUrl) : null;
    if (!srt) return null;
    lines.push(
      `${name}: how to send it to ${PRODUCT_NAME} (over SRT)`,
      `Address in one line, for an app with one field for it (Moblin): ${srt.url}`,
      moblinHint(srt.passphrase !== null),
      'For an app with a field for each part (Larix Broadcaster):',
      `Server: ${srt.server}`,
      `Stream ID: ${srt.streamId}`,
      ...(srt.passphrase ? [`Passphrase: ${srt.passphrase}`] : []),
      `Latency, in the app's settings: ${latencyMs} ms suits the internet and can go lower on a good link; on the same network ${lanLatencyMs} ms is enough.`,
      `A streaming program on a computer: Server = the address in one line with &${srtLatencyParam(latencyMs)} at its end (microseconds), Stream Key empty.`,
    );
  } else {
    lines.push(`${PRODUCT_NAME} guest feed: ${name}`, `Server: ${info.serverUrl}`, `Stream key: ${info.streamKey}`, `Full URL (Larix and other one-field apps): ${info.fullUrl}`);
    if (info.srtUrl) {
      lines.push(
        `Lower delay, SRT (OBS: Settings → Stream → Service "Custom…" → Server = this, Stream Key empty${info.srt?.encrypted ? '; it carries the SRT passphrase' : ''}): ${info.srtUrl}`,
        `(latency= is in microseconds: ${srtLatencyParam(latencyMs)} suits the internet and can go lower on a good link; on the same LAN as Relay ${srtLatencyParam(lanLatencyMs)} is enough.)`,
      );
    }
  }
  if (info.srtla) {
    lines.push(
      `Bonded cellular, SRTLA (Moblin: Settings → Streams → URL): ${info.srtla.url}`,
      `(BELABOX, manual relay server: SRTLA receiver address ${info.srtla.host}, port ${info.srtla.port} UDP, SRT streamid ${info.srtla.streamId}${info.srtla.passphrase ? `, SRT passphrase ${info.srtla.passphrase}` : ''})`,
    );
  }
  lines.push('Video: H.264, Audio: AAC, keyframe every 2 s, CBR.');
  return lines.join('\n');
}

/** Replace one slot in the list (a guest-feed socket message); unknown slots are ignored (a refetch adds them). */
export function applyGuestFeed(list: GuestFeedList | null, g: GuestFeed): GuestFeedList | null {
  if (!list || !list.guestFeeds.some((x) => x.slot === g.slot)) return list;
  return { ...list, guestFeeds: list.guestFeeds.map((x) => (x.slot === g.slot ? g : x)) };
}
