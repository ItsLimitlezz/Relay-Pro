// Pure helpers for the settings tabs (and a few shared with the accounts/destinations pages).

import type { ApiAccessInfo, AppSettings, PlatformAppStatus, TranscodeCapabilities, TranscodeEncoderResult, TranscodeVideoCodec } from '@shared/api';
import type { ApiScope, FieldSpec, TlsMode, TlsStatus } from '@shared/types';
import { ADMIN_ONLY_SCOPES, API_SCOPES } from '@shared/types';
import { cleanValues, type FormErrors, type FormValues } from '../../components/dynamic-form';
import type { Tone } from '../../components/utils';
import { IS_MAX, PRODUCT_NAME } from '../../edition';
import { SWITCHER, VIDEO_CAP } from '@shared/words';

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

export const SETTINGS_TABS = [
  { id: 'general', label: 'General' },
  { id: 'remote', label: 'Remote access' }, // Relay Pro §5
  { id: 'https', label: 'HTTPS' },
  { id: 'obs', label: 'OBS setup' }, // Relay Pro only (settingsTabs)
  { id: 'video', label: VIDEO_CAP }, // Relay Max only
  { id: 'health', label: 'Health and logs' }, // Relay Max only (settingsTabs)
  { id: 'apps', label: 'Developer apps' },
  { id: 'users', label: 'Users' },
  // "Basic": the plain combined chat. Designed chat overlays are the Studio's (Templates).
  { id: 'overlay', label: 'Basic chat overlay' },
  { id: 'spotify', label: 'Spotify' },
  { id: 'transcoding', label: 'Transcoding' },
  { id: 'api', label: 'API' },
  { id: 'audit', label: 'Audit log' },
  { id: 'advanced', label: 'Advanced' },
  { id: 'about', label: 'About' },
] as const;

export type SettingsTabId = (typeof SETTINGS_TABS)[number]['id'];

/** The tabs only Relay Max has: Relay Pro neither lists them nor opens them. */
const MAX_ONLY_TABS: ReadonlySet<string> = new Set(['video', 'health']);
/**
 * The tabs only Relay Pro has. OBS setup is what an OBS on a person's own computer is told (the
 * server address, the stream keys): Relay Max has no such OBS, its video is the server's own.
 */
const PRO_ONLY_TABS: ReadonlySet<string> = new Set(['obs']);

/** The tabs this product has, in order. */
export function settingsTabs(max: boolean = IS_MAX): readonly (typeof SETTINGS_TABS)[number][] {
  return SETTINGS_TABS.filter((t) => !(max ? PRO_ONLY_TABS : MAX_ONLY_TABS).has(t.id));
}

/** Tab id from `?tab=` (unknown, missing, or not a tab of this product -> 'general'). */
export function settingsTab(raw: string | null | undefined, max: boolean = IS_MAX): SettingsTabId {
  const found = settingsTabs(max).find((t) => t.id === raw);
  return found ? found.id : 'general';
}

/**
 * The browser tab's title on a settings tab: the tab is named, as the Studio names its own
 * ("Settings · Users · Relay Pro"). Around it, what every page's title has (App.tsx: DocumentTitle):
 * "LIVE" first while streaming, the profile's name when there are several.
 */
export function settingsDocumentTitle(tab: SettingsTabId, live = false, profileName: string | null = null, product: string = PRODUCT_NAME): string {
  const label = SETTINGS_TABS.find((t) => t.id === tab)?.label ?? '';
  return `${live ? 'LIVE · ' : ''}Settings${label ? ` · ${label}` : ''}${profileName ? ` · ${profileName}` : ''} · ${product}`;
}

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

const STEP_PREFIX = /^(?:step\s*\d+\s*[:.)-]\s*|\d+\s*[.)]\s+|[-*•]\s+)/i;

/** Split driver-provided instructions (one step per line) and drop any numbering already present. */
export function instructionLines(text: string | null | undefined): string[] {
  if (!text) return [];
  return text
    .split(/\r?\n/)
    .map((line) => line.trim().replace(STEP_PREFIX, '').trim())
    .filter((line) => line.length > 0);
}

const RELATIVE_UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['week', 7 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60],
  ['second', 1],
];

const relativeFormat = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

/** "in 5 days", "3 hours ago", "now" — or `fallback` when the timestamp is missing/invalid. */
export function relativeTime(iso: string | null | undefined, now: number, fallback = '—'): string {
  if (!iso) return fallback;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return fallback;
  const diffSec = (t - now) / 1000;
  const abs = Math.abs(diffSec);
  if (abs < 45) return 'now';
  for (const [unit, size] of RELATIVE_UNITS) {
    if (abs >= size || unit === 'second') {
      return relativeFormat.format(Math.round(diffSec / size), unit);
    }
  }
  return fallback;
}

// ---------------------------------------------------------------------------
// General settings
// ---------------------------------------------------------------------------

export interface GeneralDraft {
  publicBaseUrl: string;
  ingestHost: string;
  /** Raw text from the input (validated into a number). */
  disconnectGraceSec: string;
}

export const GRACE_MAX = 600;

export function generalDraft(s: AppSettings): GeneralDraft {
  return { publicBaseUrl: s.publicBaseUrl, ingestHost: s.ingestHost, disconnectGraceSec: String(s.disconnectGraceSec) };
}

export function validateGeneral(d: GeneralDraft): Partial<Record<keyof GeneralDraft, string>> {
  const errors: Partial<Record<keyof GeneralDraft, string>> = {};
  const base = d.publicBaseUrl.trim();
  if (base) {
    let u: URL | null = null;
    try {
      u = new URL(base);
    } catch {
      u = null;
    }
    if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:')) {
      errors.publicBaseUrl = 'Use a full address starting with https:// (or http://).';
    } else if (u.username || u.password || u.search || u.hash) {
      errors.publicBaseUrl = 'Use just the address, without a login, query string or #fragment.';
    }
  }
  const host = d.ingestHost.trim();
  if (host && (/\s/.test(host) || host.includes('://') || host.includes('/'))) {
    errors.ingestHost = `Enter only a hostname or IP address, e.g. ${EXAMPLE_LAN_HOST} (no rtmp://, no port).`;
  } else if (host && /^[^[\]:]+:\d+$/.test(host)) {
    errors.ingestHost = 'Leave out the port; the RTMP port is added automatically.';
  }
  const grace = d.disconnectGraceSec.trim();
  if (!/^\d+$/.test(grace) || Number(grace) > GRACE_MAX) {
    errors.disconnectGraceSec = `Enter a whole number of seconds from 0 to ${GRACE_MAX}.`;
  }
  return errors;
}

/** The changed settings only (empty object = nothing to save). Assumes the draft is valid. */
export function generalChanges(d: GeneralDraft, current: AppSettings): Partial<AppSettings> {
  const out: Partial<AppSettings> = {};
  const base = d.publicBaseUrl.trim();
  const host = d.ingestHost.trim();
  const grace = Number(d.disconnectGraceSec.trim());
  if (base !== current.publicBaseUrl) out.publicBaseUrl = base;
  if (host !== current.ingestHost) out.ingestHost = host;
  if (Number.isFinite(grace) && grace !== current.disconnectGraceSec) out.disconnectGraceSec = grace;
  return out;
}

// ---------------------------------------------------------------------------
// TLS
// ---------------------------------------------------------------------------

export const TLS_MODE_LABEL: Record<TlsMode, string> = {
  auto: 'Automatic',
  letsencrypt: "Let's Encrypt",
  'self-signed': 'Self-signed',
  manual: 'Your own certificate files',
  off: 'Off (plain HTTP)',
};

export const TLS_SOURCE_INFO: Record<TlsStatus['source'], { label: string; tone: Tone }> = {
  'letsencrypt-ip': { label: "Let's Encrypt (IP address)", tone: 'success' },
  'letsencrypt-domain': { label: "Let's Encrypt (domain)", tone: 'success' },
  'self-signed': { label: 'Self-signed', tone: 'warn' },
  manual: { label: 'Your own certificate', tone: 'info' },
  none: { label: 'No HTTPS', tone: 'danger' },
};

const DAY_MS = 24 * 3600 * 1000;

/** Badge tone for a certificate expiry: expired = danger, under 2 days = warn. */
export function expiryTone(notAfter: string | null, now: number): Tone {
  if (!notAfter) return 'neutral';
  const t = Date.parse(notAfter);
  if (Number.isNaN(t)) return 'neutral';
  if (t <= now) return 'danger';
  return t - now < 2 * DAY_MS ? 'warn' : 'success';
}

// ---------------------------------------------------------------------------
// Developer apps
// ---------------------------------------------------------------------------

/** Form values for a developer app: stored non-secret values, coerced to each field's type. */
export function appFormValues(fields: readonly FieldSpec[], status: Pick<PlatformAppStatus, 'values'>): FormValues {
  const out: FormValues = {};
  for (const f of fields) {
    if (f.type === 'secret') continue;
    const raw = status.values[f.key];
    if (raw === undefined || raw === '') {
      if (f.default !== undefined) out[f.key] = f.default;
      else if (f.type === 'boolean') out[f.key] = false;
      continue;
    }
    if (f.type === 'boolean') out[f.key] = raw === 'true' || raw === '1';
    else if (f.type === 'number') out[f.key] = Number.isFinite(Number(raw)) ? Number(raw) : raw;
    else out[f.key] = raw;
  }
  return out;
}

/**
 * Values to PUT: every non-secret field as a string ('' clears it), secrets only when the user
 * typed a new one (absent = keep the stored secret).
 */
export function appSubmitValues(fields: readonly FieldSpec[], values: FormValues): Record<string, string> {
  const clean = cleanValues(fields, values);
  const out: Record<string, string> = {};
  for (const f of fields) {
    const v = clean[f.key];
    if (f.type === 'secret') {
      if (typeof v === 'string' && v.trim()) out[f.key] = v.trim();
    } else {
      out[f.key] = v === undefined || v === null ? '' : String(v);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

/** Same rules as the server (security/passwords.ts). */
export const USERNAME_RE = /^[A-Za-z0-9_.-]{3,32}$/;
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 256;

export function validatePassword(password: string, confirm: string): { password?: string; confirm?: string } {
  const e: { password?: string; confirm?: string } = {};
  if (password.length < PASSWORD_MIN) e.password = `Use at least ${PASSWORD_MIN} characters.`;
  else if (password.length > PASSWORD_MAX) e.password = `Use at most ${PASSWORD_MAX} characters.`;
  if (confirm !== password) e.confirm = "Passwords don't match.";
  return e;
}

export function validateNewUser(v: { username: string; password: string; confirm: string }): {
  username?: string;
  password?: string;
  confirm?: string;
} {
  const e: { username?: string; password?: string; confirm?: string } = { ...validatePassword(v.password, v.confirm) };
  if (!USERNAME_RE.test(v.username.trim())) e.username = '3–32 characters: letters, digits, "_", "." or "-".';
  return e;
}

// ---------------------------------------------------------------------------
// Chat overlay
// ---------------------------------------------------------------------------

export const OVERLAY_DEFAULT_MAX = 15;
export const OVERLAY_MAX_LIMIT = 100;
export const OVERLAY_FADE_MAX = 3600;

/**
 * Overlay URL with the optional `fade` (seconds, 0 = never) and `max` (visible messages) options.
 * Out-of-range or default values are left out. Returns the input unchanged if it isn't a URL.
 */
export function overlayUrlWithParams(url: string, opts: { fade?: number | null; max?: number | null }): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  const { fade, max } = opts;
  if (fade !== undefined && fade !== null && Number.isFinite(fade) && fade > 0 && fade <= OVERLAY_FADE_MAX) {
    u.searchParams.set('fade', String(Math.round(fade)));
  } else {
    u.searchParams.delete('fade');
  }
  if (max !== undefined && max !== null && Number.isFinite(max) && max >= 1 && max <= OVERLAY_MAX_LIMIT && Math.round(max) !== OVERLAY_DEFAULT_MAX) {
    u.searchParams.set('max', String(Math.round(max)));
  } else {
    u.searchParams.delete('max');
  }
  return u.href;
}

/** Parse an optional whole number from an input ('' -> null, invalid -> NaN). */
export function parseWholeNumber(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  return /^\d+$/.test(s) ? Number(s) : Number.NaN;
}

// ---------------------------------------------------------------------------
// External API (Settings → API)
// ---------------------------------------------------------------------------

/**
 * An address of a home network to show as an example. Relay Max shows one made for documents
 * (RFC 5737), so that it is never somebody's own.
 */
export const EXAMPLE_LAN_HOST = IS_MAX ? '198.51.100.20' : '192.168.1.20';

/** Same limit as the server (http/routes/tokens.ts). */
export const TOKEN_NAME_MAX = 60;
export const DOCK_TOKEN_NAME = IS_MAX ? 'Live panel' : 'OBS dock';
export const DOCK_SCOPES: readonly ApiScope[] = ['status:read', 'chat:read'];

export const API_SCOPE_INFO: Readonly<Record<ApiScope, { label: string; help: string }>> = {
  'chat:read': { label: 'Read chat', help: 'Chat history and live chat: messages, alerts (subs, gifts, Super Chats…) and removed messages.' },
  'status:read': { label: 'Read status', help: 'Stream, feed and destination status, bitrates, viewers, notices, the list of profiles and a still frame of each feed.' },
  'ingest:read': {
    label: IS_MAX ? 'Read stream keys' : 'Read OBS stream keys',
    help: IS_MAX
      ? "The profile's server and stream keys, so a program can send its picture here. Stream keys are secrets: only for apps that send video."
      : "The profile's OBS server and stream keys, so an app (the CTD OBS plugin) can set up OBS. Stream keys are secrets: only for apps that configure OBS.",
  },
  'apps:read': {
    label: 'See connected apps',
    help: `The other connected apps and what they offer (e.g. the overlays ${IS_MAX ? 'made for' : 'CTD Overlay assigned to'} a profile), and messages sent to this app.`,
  },
  'apps:write': {
    label: 'Register and message apps',
    help: `Register this app and what it offers so other apps can find it, and send messages to other apps through ${PRODUCT_NAME}.`,
  },
  'obs:write': {
    label: IS_MAX ? 'Send video events' : 'Send OBS events',
    help: IS_MAX
      ? 'What a video program does — sources losing or regaining signal, outputs starting and stopping, scene changes — for apps like CTD Live mobile to show.'
      : "OBS's state — sources losing or regaining signal, outputs starting and stopping, scene changes — for apps like CTD Live mobile to show (the CTD OBS plugin).",
  },
  'obs:control': {
    label: IS_MAX ? `Control the ${SWITCHER}` : 'Control OBS',
    help: IS_MAX
      ? `Full control of the ${SWITCHER} through ${PRODUCT_NAME}, from anywhere: scenes, previews, start/stop stream and recording (CTD Live mobile).`
      : `Full control of OBS through ${PRODUCT_NAME}, from anywhere: scenes, previews, start/stop stream and recording (CTD Live mobile). OBS’s own password stays on this server.`,
  },
  'show:read': {
    label: 'Load show profiles',
    help: IS_MAX
      ? "The profile's saved scene set-ups (scenes, video settings, vertical canvas) and their assets such as LUTs."
      : "The profile's saved OBS set-ups (scenes, OBS settings, vertical canvas) and their assets such as LUTs, so CTD OBS can load them on this machine.",
  },
  'show:write': {
    label: 'Save show profiles',
    help: IS_MAX
      ? "Save new versions of the profile's scene set-up and upload its assets (LUTs, images, media)."
      : "Save new versions of the profile's OBS set-up and upload its assets (LUTs, images, media) from CTD OBS.",
  },
  'show:secrets': {
    label: 'Read show-profile secrets',
    help: `Keys and passwords found in saved ${IS_MAX ? "scenes (e.g. a key in a web page's address)" : 'OBS sources (e.g. a key in a browser-source URL)'}, held encrypted on this server. Only for machines you trust; without it they must be re-entered.`,
  },
  'system:admin': {
    label: 'Operator tools',
    help: 'Changes how this server works: replace or revert the Instagram chat reader’s selector pack and take its debug capture (page structure only, no names or comments). Only for an operator or a support agent you trust.',
  },
  'feeds:watch': {
    label: 'Watch the feeds live',
    help: `The landscape and vertical feeds as live video with sound, about 1–3 s behind (CTD Live Studio, CTD Live mobile${IS_MAX ? '' : ', the CTD OBS Producer'}). Each player uses the feed’s full bitrate, from your upload when watched from outside.`,
  },
  'studio:read': {
    label: 'Read overlays and shows',
    help: 'The overlays and shows part of the API (/api/v1/studio): overlays, templates, shows and their timeline, state and events. Includes the overlays’ addresses with their keys.',
  },
  'studio:write': {
    label: 'Run shows and overlays',
    help: 'Everything “Read overlays and shows” gives, and changes: overlays, shows, cues, events and state. What an operator can do with overlays and shows.',
  },
  'studio:admin': {
    label: 'Set up overlays and shows',
    help: 'Everything “Run shows and overlays” gives, and the set-up: templates, media and connections. Never accounts or tokens. Only for tools you trust.',
  },
  'reports:read': {
    label: 'Read stream reports',
    help: 'Past streams: viewers over time, chat counts, events, exports, and who chatted, joined or watched the most (names and counts, never message text). Only for apps you trust with your audience.',
  },
};

/** "Reading now" line of the Instagram chat reader card. */
export function chatPackReaders(readers: number): string {
  if (readers <= 0) return 'No Instagram live right now';
  return readers === 1 ? '1 Instagram live' : `${readers} Instagram lives`;
}

/** Permissions a new token starts with (read-only basics; the others are opt-in). */
export const DEFAULT_TOKEN_SCOPES: readonly ApiScope[] = ['chat:read', 'status:read'];

/**
 * The ticked permissions that work for the whole server only (ADMIN_ONLY_SCOPES: the Studio's and
 * Operator tools). The server refuses a token that has one and is limited to one profile, so the
 * form sets Profile to "Every profile" as soon as one is ticked, and keeps it there.
 */
export function wholeServerScopes(scopes: readonly ApiScope[]): ApiScope[] {
  return API_SCOPES.filter((s) => scopes.includes(s) && ADMIN_ONLY_SCOPES.includes(s));
}

/** Why Profile is "Every profile" and can't be changed, said beside the field. null: it is free. */
export function tokenProfileLockNote(scopes: readonly ApiScope[]): string | null {
  const locking = wholeServerScopes(scopes).map((s) => `“${API_SCOPE_INFO[s].label}”`);
  if (locking.length === 0) return null;
  const names = locking.length === 1 ? locking[0] : `${locking.slice(0, -1).join(', ')} and ${locking[locking.length - 1]}`;
  return `Set to “Every profile” because ${names} ${locking.length === 1 ? 'works' : 'work'} for the whole server, not for one profile. To limit this token to one profile, untick ${locking.length === 1 ? 'it' : 'them'} first.`;
}

/** Scopes in the standard order, unknown ones dropped. */
export function orderedScopes(scopes: readonly string[]): ApiScope[] {
  return API_SCOPES.filter((s) => scopes.includes(s));
}

// C0/C1 controls and bidi overrides (the server rejects them too).
const CONTROL_RE = /[\u0000-\u001F\u007F-\u009F‪-‮⁦-⁩]/;

export function validateTokenForm(name: string, scopes: readonly ApiScope[]): { name?: string; scopes?: string } {
  const e: { name?: string; scopes?: string } = {};
  const n = name.trim();
  if (!n) e.name = 'Give the token a name, e.g. the app that will use it.';
  else if (n.length > TOKEN_NAME_MAX) e.name = `Use at most ${TOKEN_NAME_MAX} characters.`;
  else if (CONTROL_RE.test(n)) e.name = 'Use plain text without control characters.';
  if (orderedScopes(scopes).length === 0) e.scopes = 'Pick at least one permission.';
  return e;
}

const API_SUFFIX = '/api/v1';

/** The site root of an API base URL ("https://h:30443/api/v1" -> "https://h:30443"), or null. */
export function apiSiteRoot(base: string | null | undefined): string | null {
  if (!base) return null;
  let u: URL;
  try {
    u = new URL(base);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  let path = u.pathname.replace(/\/+$/, '');
  if (path.endsWith(API_SUFFIX)) path = path.slice(0, -API_SUFFIX.length);
  return `${u.origin}${path.replace(/\/+$/, '')}`;
}

/** The OBS dock URL for a site root: the token goes in the fragment, which browsers never send. */
export function dockUrlFor(base: string | null | undefined, secret: string): string | null {
  const root = apiSiteRoot(base);
  return root ? `${root}/dock#${new URLSearchParams({ token: secret }).toString()}` : null;
}

/**
 * The OBS dock URL: on the LAN address when known (OBS runs on the same network; plain HTTP there
 * needs no certificate), else the HTTPS address.
 */
export function dockUrl(access: Pick<ApiAccessInfo, 'lanBaseUrl' | 'baseUrl'>, secret: string): { url: string; lan: boolean } | null {
  const lan = dockUrlFor(access.lanBaseUrl, secret);
  if (lan) return { url: lan, lan: true };
  const pub = dockUrlFor(access.baseUrl, secret);
  return pub ? { url: pub, lan: false } : null;
}

/** The New-token modal: the form, a create request in flight, then the secret (shown once). */
export interface TokenModalState<T> {
  open: boolean;
  /** A create request is in flight: the modal can't close, or the new secret would be lost. */
  busy: boolean;
  created: T | null;
}

export type TokenModalAction<T> = { type: 'open' } | { type: 'close' } | { type: 'busy'; busy: boolean } | { type: 'created'; result: T };

export function tokenModalInitial<T>(): TokenModalState<T> {
  return { open: false, busy: false, created: null };
}

export function tokenModalReducer<T>(state: TokenModalState<T>, action: TokenModalAction<T>): TokenModalState<T> {
  switch (action.type) {
    case 'open':
      // Always starts at the form, never at an earlier secret.
      return { open: true, busy: false, created: null };
    case 'close':
      return state.busy || !state.open ? state : tokenModalInitial<T>();
    case 'busy':
      return state.busy === action.busy ? state : { ...state, busy: action.busy };
    case 'created':
      return { open: true, busy: false, created: action.result };
  }
}

/** Escape and the backdrop don't close it while creating or while the secret is shown (only Done / ×). */
export function tokenModalDismissible(state: TokenModalState<unknown>): boolean {
  return !state.busy && state.created === null;
}

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------

export const AUDIT_PAGE_SIZE = 100;

// The paging and the merge of the two logs: audit-merge.ts.

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/**
 * Map a server validation message to the field it is about, by label prefix
 * ("Stream key is required" -> 'streamKey'). Longest label wins. Returns null when unknown.
 */
export function fieldForMessage(message: string, labels: Readonly<Record<string, string>>): string | null {
  const msg = message.trim().toLowerCase();
  let best: { key: string; len: number } | null = null;
  for (const [key, label] of Object.entries(labels)) {
    const l = label.trim().toLowerCase();
    if (l && msg.startsWith(l) && (!best || l.length > best.len)) best = { key, len: l.length };
  }
  return best?.key ?? null;
}

/** Errors object -> true when it has any message. */
export function hasErrors(errors: Readonly<Record<string, string | undefined>> | FormErrors): boolean {
  return Object.values(errors).some((v) => !!v);
}

// ---------------------------------------------------------------------------
// Transcoding capabilities (About → "Transcoding")
// ---------------------------------------------------------------------------

const CODEC_LABELS: Record<TranscodeVideoCodec, string> = { h264: 'H.264', hevc: 'HEVC', av1: 'AV1' };

const BACKEND_NAMES: Record<TranscodeEncoderResult['backend'], string> = {
  software: 'CPU',
  nvenc: 'NVIDIA GPU (NVENC)',
  qsv: 'Intel GPU (Quick Sync)',
  vaapi: 'GPU (VAAPI)',
  amf: 'AMD GPU (AMF)',
};

export interface EncoderRow {
  encoder: string;
  codec: string;
  runsOn: string;
  ok: boolean;
  /** "Works · 3.07× real time at 720p30" or the reason it failed. */
  result: string;
}

/** Every encoder this FFmpeg build has, with how its test went (Settings → Transcoding table). */
export function encoderRows(caps: TranscodeCapabilities): EncoderRow[] {
  return caps.encoders.map((e) => ({
    encoder: e.encoder,
    codec: CODEC_LABELS[e.codec] ?? e.codec,
    runsOn: BACKEND_NAMES[e.backend] ?? e.backend,
    ok: e.ok,
    result: e.ok ? (e.speed !== null ? `Works · ${e.speed}× real time at 720p30` : 'Works') : (e.error ?? 'Test encode failed'),
  }));
}

/** "H.264, HEVC and AV1" from what works; null when nothing does. */
export function workingCodecs(caps: TranscodeCapabilities): string | null {
  const names = (['h264', 'hevc', 'av1'] as const).filter((c) => caps.supported[c]).map((c) => CODEC_LABELS[c]);
  if (names.length === 0) return null;
  return names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** "h264_nvenc (GPU)" / "libx264 (CPU, 2.2×)" for one working encoder. */
function encoderLabel(e: TranscodeEncoderResult): string {
  if (e.backend !== 'software') return `${e.encoder} (GPU)`;
  return e.speed !== null ? `${e.encoder} (CPU, ${e.speed}×)` : `${e.encoder} (CPU)`;
}

/**
 * The "Transcoding: supported encoders" line: per codec, the encoders whose test encode worked,
 * e.g. "H.264: h264_vaapi (GPU), libx264 (CPU, 2.2×) · HEVC: none · AV1: none".
 */
export function transcodeSummary(caps: TranscodeCapabilities): string {
  if (caps.state === 'probing') return 'Checking which encoders work…';
  if (caps.state === 'unavailable') return `Unavailable${caps.error ? `: ${caps.error}` : ''}`;
  const order: TranscodeVideoCodec[] = ['h264', 'hevc', 'av1'];
  return order
    .map((codec) => {
      const ok = caps.encoders.filter((e) => e.codec === codec && e.ok);
      return `${CODEC_LABELS[codec]}: ${ok.length ? ok.map(encoderLabel).join(', ') : 'none'}`;
    })
    .join(' · ');
}
