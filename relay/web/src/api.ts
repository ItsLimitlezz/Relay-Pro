// Typed client for the server API (see shared/api.ts for the contract).
//
// Profile-scoped calls take an optional `profileId` and send it as `?profile=` (the server's
// default profile when omitted); creates carry it in the body (`profileId`).

import { FIRST_START_PATH, type FirstStartFinishRequest, type FirstStartFinishResponse, type FirstStartResponse, type FirstStartTemplatesResponse } from '@shared/first-start';
import type { CreateGuestFeedResponse, GuestFeed, GuestFeedList, GuestIngestInfo } from '@shared/guest-feeds';
import type { IssueHistoryResponse, OpenIssuesResponse } from '@shared/issues';
import type { ObsWebhookInfo, ObsWebhookList } from '@shared/obs-webhook'; // Relay Pro §3
import type { PullLinkInfo, ProfilePullLinks } from '@shared/pull-links';
import type { CreateGuestRouteRequest, GuestRoute, GuestRouteList, GuestRouteSettings, ProfileGuestRoutes, UpdateGuestRouteRequest } from '@shared/guest-routes';
import type { RemoteAccessResponse } from '@shared/tunnel'; // Relay Pro §5
import type { ShellResponse } from '@shared/shell'; // Relay Pro §9
import type { StudioStatusResponse } from '@shared/studio-status'; // Relay Pro: the Studio's state
import type { RecordAction, RecordResponse, ServerObsStatus, SystemLogsResponse } from '@shared/server-obs'; // Relay Max
import type { RecordingsResponse } from '@shared/recordings'; // Relay Max
import { DESK_PATH, type DeskAdd, type DeskAdded, type DeskLevels, type DeskSceneAdded, type DeskSources, type DeskState } from '@shared/desk'; // Relay Max
import {
  VIDEO_OVERLAYS_PATH,
  type VideoOverlayAddResponse,
  type VideoOverlayCreateRequest,
  type VideoOverlayCreateResponse,
  type VideoOverlayHideResponse,
  type VideoOverlayShowResponse,
  type VideoOverlaysResponse,
  type VideoOverlayTemplatesResponse,
} from '@shared/video-overlays'; // Relay Max
import type { VideoSettings, VideoSettingsChange, VideoSettingsSaved } from '@shared/video-settings'; // Relay Max
import type { NdiChange, NdiState } from '@shared/ndi-settings'; // Relay Max
import type { SrtEncryptionResponse, SrtEncryptionUpdate, SrtPassphraseRegenerate } from '@shared/srt';
import type {
  ApiError,
  ApiTokensResponse,
  AssetItem,
  AssetKind,
  AssetsResponse,
  AppSettings,
  ApprovePairingRequest,
  ApproveScopeUpgradeResponse,
  AuditResponse,
  ChangePasswordRequest,
  ConnectCompleteRequest,
  ConnectOfferResponse,
  ConnectOfferStatus,
  ConnectPoll,
  ConnectStart,
  CreateAccountRequest,
  CreateApiTokenRequest,
  CreateApiTokenResponse,
  CreateConnectOfferRequest,
  CreateDestinationRequest,
  CreateProfileRequest,
  CreateUserRequest,
  IngestInfo,
  InstagramChatPackStatus,
  LoginRequest,
  MeResponse,
  ObsRelayStatus,
  ObsRelayTestResult,
  OverlayInfo,
  PlatformAppStatus,
  ProfilesResponse,
  RotateIngestKeyRequest,
  SettingsResponse,
  SetupRequest,
  SetupStatusResponse,
  SongRequestSettings,
  SpotifyConnectStart,
  SpotifyStatus,
  TitleResponse,
  UpdateAssetRequest,
  TotpSetupResponse,
  TranscodeCapabilities,
  TranscodeSettings,
  TranscodeSettingsResponse,
  UpdateAccountRequest,
  UpdateDestinationRequest,
  UpdateObsRelayRequest,
  UpdateProfileRequest,
  UpdateUserRequest,
  VersionResponse,
} from '@shared/api';
import { CSRF_HEADER } from '@shared/api';
import type {
  AudienceUserDetail,
  Leaderboard,
  ReportExportFormat,
  ReportQuery,
  ReportRangeSummary,
  ReportSessionDetailResponse,
  ReportSessionsResponse,
  ReportSettings,
  ReportSettingsResponse,
} from '@shared/reports';
import type {
  Account,
  ChatMessage,
  ConnectedApp,
  Destination,
  Feed,
  PairingRequest,
  ScopeUpgradeRequest,
  PlatformId,
  PlatformInfo,
  Profile,
  SessionState,
  User,
} from '@shared/types';
import { withProfileQuery } from './state/profiles';

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

let csrfToken: string | null = null;
let onUnauthorized: (() => void) | null = null;

export function setCsrfToken(token: string | null): void {
  csrfToken = token;
}

/** Called when any request returns 401 (session expired) — the app shows the login page. */
export function setUnauthorizedHandler(fn: (() => void) | null): void {
  onUnauthorized = fn;
}

/** Title updates and connect flows touch every platform, so allow a generous timeout. */
const REQUEST_TIMEOUT_MS = 90_000;

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET' && csrfToken) headers[CSRF_HEADER] = csrfToken;
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers,
      credentials: 'same-origin',
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    if (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      throw new ApiRequestError(0, 'The server took too long to respond', 'timeout');
    }
    throw new ApiRequestError(0, 'Could not reach the server', 'network');
  }
  if (!res.ok) {
    let err: ApiError = { error: res.statusText || `HTTP ${res.status}` };
    try {
      err = (await res.json()) as ApiError;
    } catch {
      /* non-JSON error */
    }
    if (res.status === 401 && err.code === 'unauthenticated') {
      setCsrfToken(null);
      onUnauthorized?.();
    }
    throw new ApiRequestError(res.status, err.error, err.code);
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

const get = <T>(url: string) => request<T>('GET', url);
const post = <T>(url: string, body: unknown = {}) => request<T>('POST', url, body);
const put = <T>(url: string, body: unknown) => request<T>('PUT', url, body);
const patch = <T>(url: string, body: unknown) => request<T>('PATCH', url, body);
const del = <T>(url: string) => request<T>('DELETE', url);

async function withCsrf(p: Promise<MeResponse>): Promise<MeResponse> {
  const me = await p;
  setCsrfToken(me.csrfToken);
  return me;
}

/** Lowercase hex SHA-256 of a file (the server checks the upload against it). */
async function sha256Hex(file: Blob): Promise<string> {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    throw new ApiRequestError(0, 'Uploading needs a secure connection (https or localhost) to hash the file', 'insecure_context');
  }
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export interface AssetUploadMeta {
  name: string;
  kind: AssetKind;
  /** null = every profile. */
  profileId: string | null;
}

/** PUT /api/assets with upload progress (fetch can't report it), so this uses XMLHttpRequest. */
async function uploadAsset(file: File, meta: AssetUploadMeta, onProgress?: (fraction: number) => void): Promise<AssetItem> {
  const sha = await sha256Hex(file);
  const qs = new URLSearchParams({ name: meta.name, kind: meta.kind, profile: meta.profileId ?? '' });
  return new Promise<AssetItem>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', `/api/assets?${qs.toString()}`);
    xhr.responseType = 'text';
    xhr.withCredentials = true;
    xhr.setRequestHeader('content-type', 'application/octet-stream');
    xhr.setRequestHeader('x-content-sha256', sha);
    if (csrfToken) xhr.setRequestHeader(CSRF_HEADER, csrfToken);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) onProgress?.(e.loaded / e.total);
    };
    xhr.onerror = () => reject(new ApiRequestError(0, 'Could not reach the server', 'network'));
    xhr.ontimeout = () => reject(new ApiRequestError(0, 'The server took too long to respond', 'timeout'));
    xhr.onabort = () => reject(new ApiRequestError(0, 'Upload cancelled', 'aborted'));
    xhr.onload = () => {
      let parsed: unknown;
      try {
        parsed = xhr.responseText ? JSON.parse(xhr.responseText) : undefined;
      } catch {
        /* non-JSON body */
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(1);
        resolve(parsed as AssetItem);
        return;
      }
      const err = (parsed ?? {}) as Partial<ApiError>;
      if (xhr.status === 401 && err.code === 'unauthenticated') {
        setCsrfToken(null);
        onUnauthorized?.();
      }
      reject(new ApiRequestError(xhr.status, err.error ?? (xhr.statusText || `HTTP ${xhr.status}`), err.code));
    };
    xhr.send(file);
  });
}

/** "?a=1&b=2" for a report query (empty values dropped). */
export function reportSearch(q: ReportQuery & { format?: ReportExportFormat }): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  const s = sp.toString();
  return s ? `?${s}` : '';
}

export const api = {
  // setup + auth
  setupStatus: () => get<SetupStatusResponse>('/api/setup/status'),
  setup: (body: SetupRequest) => withCsrf(post<MeResponse>('/api/setup', body)),
  login: (body: LoginRequest) => withCsrf(post<MeResponse>('/api/auth/login', body)),
  me: () => withCsrf(get<MeResponse>('/api/auth/me')),
  logout: async () => {
    await post<object>('/api/auth/logout');
    setCsrfToken(null);
  },
  /** Relay Pro §9: the menu for this person and whether the Studio is on (shared/shell.ts). */
  shell: () => get<ShellResponse>('/api/pro/shell'),
  changePassword: (body: ChangePasswordRequest) => post<object>('/api/auth/password', body),
  totpSetup: () => post<TotpSetupResponse>('/api/auth/totp/setup'),
  totpEnable: (code: string) => post<object>('/api/auth/totp/enable', { code }),
  totpDisable: (password: string) => post<object>('/api/auth/totp/disable', { password }),

  // users
  users: () => get<User[]>('/api/users'),
  createUser: (body: CreateUserRequest) => post<User>('/api/users', body),
  updateUser: (id: string, body: UpdateUserRequest) => patch<User>(`/api/users/${encodeURIComponent(id)}`, body),
  deleteUser: (id: string) => del<object>(`/api/users/${encodeURIComponent(id)}`),

  // platforms + developer apps
  platforms: () => get<PlatformInfo[]>('/api/platforms'),
  platformApps: () => get<PlatformAppStatus[]>('/api/platform-apps'),
  putPlatformApp: (platform: PlatformId, values: Record<string, string>) =>
    put<PlatformAppStatus>(`/api/platform-apps/${platform}`, { values }),

  // profiles
  profiles: () => get<ProfilesResponse>('/api/profiles'),
  createProfile: (body: CreateProfileRequest) => post<Profile>('/api/profiles', body),
  updateProfile: (id: string, body: UpdateProfileRequest) => patch<Profile>(`/api/profiles/${encodeURIComponent(id)}`, body),
  /** 400 'default_profile' for the default profile, 409 'session_live' while its session runs. */
  deleteProfile: (id: string) => del<object>(`/api/profiles/${encodeURIComponent(id)}`),
  // Guest feeds (docs/GUEST-FEEDS.md): list [user]; everything else [admin].
  guestFeeds: (profileId: string) => get<GuestFeedList>(guestBase(profileId)),
  addGuestFeed: (profileId: string, name: string) => post<CreateGuestFeedResponse>(guestBase(profileId), { name }),
  renameGuestFeed: (profileId: string, slot: string, name: string) => patch<GuestFeed>(`${guestBase(profileId)}/${slot}`, { name }),
  removeGuestFeed: (profileId: string, slot: string) => del<object>(`${guestBase(profileId)}/${slot}`),
  guestIngest: (profileId: string, slot: string) => get<GuestIngestInfo>(`${guestBase(profileId)}/${slot}/ingest`),
  rotateGuestKey: (profileId: string, slot: string) => post<GuestIngestInfo>(`${guestBase(profileId)}/${slot}/rotate`),
  revokeGuestKey: (profileId: string, slot: string) => post<GuestFeed>(`${guestBase(profileId)}/${slot}/revoke`),
  // Guest feed routing (docs/GUEST-FEEDS.md → Routing): reading [user]; everything else [admin].
  profileGuestRoutes: (profileId: string) => get<ProfileGuestRoutes>(`/api/profiles/${encodeURIComponent(profileId)}/guest-routes`),

  // Issues (docs/API.md §17): a profile's open issues, and the last 7 days (`profile`: an id or '*').
  profileIssues: (profileId: string) => get<OpenIssuesResponse>(`/api/profiles/${encodeURIComponent(profileId)}/issues`),
  issueHistory: (profile: string, limit?: number) =>
    get<IssueHistoryResponse>(`/api/issues/history?profile=${encodeURIComponent(profile)}${limit ? `&limit=${limit}` : ''}`),
  guestRoutes: (profileId: string, slot: string) => get<GuestRouteList>(`${guestBase(profileId)}/${slot}/routes`),
  addGuestRoute: (profileId: string, slot: string, body: CreateGuestRouteRequest) => post<GuestRoute>(`${guestBase(profileId)}/${slot}/routes`, body),
  updateGuestRoute: (profileId: string, slot: string, route: string, body: UpdateGuestRouteRequest) =>
    patch<GuestRoute>(`${guestBase(profileId)}/${slot}/routes/${route}`, body),
  removeGuestRoute: (profileId: string, slot: string, route: string) => del<object>(`${guestBase(profileId)}/${slot}/routes/${route}`),
  startGuestRoute: (profileId: string, slot: string, route: string) => post<GuestRoute>(`${guestBase(profileId)}/${slot}/routes/${route}/start`),
  stopGuestRoute: (profileId: string, slot: string, route: string) => post<GuestRoute>(`${guestBase(profileId)}/${slot}/routes/${route}/stop`),
  guestRouteSettings: () => get<GuestRouteSettings>('/api/guest-routes/settings'),
  // Pull links (docs/GUEST-FEEDS.md → Pull link): state [user]; the link and managing it [admin].
  pullLinks: (profileId: string) => get<ProfilePullLinks>(`/api/profiles/${encodeURIComponent(profileId)}/pull-links`),
  pullLink: (profileId: string, target: PullLinkTarget) => get<PullLinkInfo>(pullBase(profileId, target)),
  setPullLink: (profileId: string, target: PullLinkTarget, enabled: boolean) => put<PullLinkInfo>(pullBase(profileId, target), { enabled }),
  rotatePullLink: (profileId: string, target: PullLinkTarget) => post<PullLinkInfo>(`${pullBase(profileId, target)}/rotate`),
  setGuestRouteSettings: (body: GuestRouteSettings) => put<GuestRouteSettings>('/api/guest-routes/settings', body),

  // accounts (list per profile; create carries body.profileId)
  accounts: (profileId?: string) => get<Account[]>(withProfileQuery('/api/accounts', profileId)),
  createAccount: (body: CreateAccountRequest) => post<Account>('/api/accounts', body),
  updateAccount: (id: string, body: UpdateAccountRequest) => patch<Account>(`/api/accounts/${encodeURIComponent(id)}`, body),
  deleteAccount: (id: string) => del<object>(`/api/accounts/${encodeURIComponent(id)}`),
  connectAccount: (id: string) => post<ConnectStart>(`/api/accounts/${encodeURIComponent(id)}/connect`),
  pollConnect: (id: string) => post<ConnectPoll>(`/api/accounts/${encodeURIComponent(id)}/connect/poll`),
  completeConnect: (id: string, body: ConnectCompleteRequest) =>
    post<ConnectPoll>(`/api/accounts/${encodeURIComponent(id)}/connect/complete`, body),
  checkAccount: (id: string) => post<Account>(`/api/accounts/${encodeURIComponent(id)}/check`),

  // destinations (list per profile; create carries body.profileId)
  destinations: (profileId?: string) => get<Destination[]>(withProfileQuery('/api/destinations', profileId)),
  createDestination: (body: CreateDestinationRequest) => post<Destination>('/api/destinations', body),
  updateDestination: (id: string, body: UpdateDestinationRequest) =>
    patch<Destination>(`/api/destinations/${encodeURIComponent(id)}`, body),
  deleteDestination: (id: string) => del<object>(`/api/destinations/${encodeURIComponent(id)}`),
  setDestinationEnabled: (id: string, enabled: boolean) =>
    put<Destination>(`/api/destinations/${encodeURIComponent(id)}/enabled`, { enabled }),
  retryDestination: (id: string) => post<object>(`/api/destinations/${encodeURIComponent(id)}/retry`),

  // session (per profile)
  session: (profileId?: string) => get<SessionState>(withProfileQuery('/api/session', profileId)),
  startSession: (profileId?: string) => post<SessionState>(withProfileQuery('/api/session/start', profileId)),
  stopSession: (profileId?: string) => post<SessionState>(withProfileQuery('/api/session/stop', profileId)),
  setTitle: (title: string, profileId?: string) => put<TitleResponse>(withProfileQuery('/api/session/title', profileId), { title }),
  // `confirm` (Relay Max): needed to turn it on for the profile CTD OBS on this server feeds,
  // sent only after the person was asked (409 'confirm_required' without it; shared/server-obs.ts).
  setAutoGoLive: (autoGoLive: boolean, profileId?: string, confirm = false) =>
    put<SessionState>(withProfileQuery('/api/session/auto', profileId), confirm ? { autoGoLive, confirm: true } : { autoGoLive }),
  /**
   * Relay Max, admin: link an input to CTD OBS on this server or unlink it (PUT /api/obs-local/:profileId).
   * Linking is refused with 409 while the profile is live.
   */
  setServerObsLink: (profileId: string, feed: 'landscape' | 'vertical', linked: boolean) =>
    put<unknown>(`/api/obs-local/${encodeURIComponent(profileId)}`, { [feed]: linked }),
  /** 409 code 'session_live' while a session runs (test mode only changes while offline). */
  setTestMode: (testMode: boolean, profileId?: string) =>
    put<SessionState>(withProfileQuery('/api/session/test-mode', profileId), { testMode }),

  // ingest (per profile: each profile has its own OBS stream keys)
  ingest: (profileId?: string) => get<IngestInfo>(withProfileQuery('/api/ingest', profileId)),
  rotateIngestKey: (feed: Feed, profileId?: string) => {
    // The profile goes in the query (shared convention) and the body (accepted by the route).
    const body: RotateIngestKeyRequest & { profileId?: string } = profileId ? { feed, profileId } : { feed };
    return post<IngestInfo>(withProfileQuery('/api/ingest/rotate', profileId), body);
  },

  // chat (per profile)
  recentChat: (limit = 200, profileId?: string) => get<ChatMessage[]>(withProfileQuery(`/api/chat/recent?limit=${limit}`, profileId)),
  overlay: (profileId?: string) => get<OverlayInfo>(withProfileQuery('/api/chat/overlay', profileId)),
  rotateOverlay: (profileId?: string) => post<OverlayInfo>(withProfileQuery('/api/chat/overlay/rotate', profileId)),

  // settings + audit
  settings: () => get<SettingsResponse>('/api/settings'),
  version: () => get<VersionResponse>('/api/version'),
  /** What this machine's FFmpeg can encode (read-only; state 'probing' right after startup). */
  transcodeCapabilities: () => get<TranscodeCapabilities>('/api/system/transcode-capabilities'),
  /** Run the encoder check again [admin]; answers when it finished (can take a while). */
  recheckTranscodeCapabilities: () => post<TranscodeCapabilities>('/api/system/transcode-capabilities/refresh'),
  /** The server-wide transcoding switch plus the capabilities (one request for forms). */
  transcodeSettings: () => get<TranscodeSettingsResponse>('/api/system/transcode'),
  putTranscodeSettings: (body: Partial<TranscodeSettings>) => put<TranscodeSettingsResponse>('/api/system/transcode', body),
  putSettings: (body: Partial<AppSettings>) => put<SettingsResponse>('/api/settings', body),

  // Relay Pro §5: Settings → Remote access (Cloudflare tunnel). The token is write-only.
  remoteAccess: () => get<RemoteAccessResponse>('/api/remote-access'),
  putRemoteAccess: (publicAddress: string) => put<RemoteAccessResponse>('/api/remote-access', { publicAddress }),
  putTunnelToken: (token: string) => put<RemoteAccessResponse>('/api/remote-access/token', { token }),
  deleteTunnelToken: () => del<RemoteAccessResponse>('/api/remote-access/token'),
  // Relay Max: CTD OBS on this server (docs/relay-pro/OBS.md). 404 when this server has none.
  // Reading: any signed-in user; the switch and restart: admin.
  /** Relay Pro's Studio (overlays and shows): whether it runs (Settings › About). */
  studioStatus: () => get<StudioStatusResponse>('/api/system/studio'),
  serverObs: () => get<ServerObsStatus>('/api/system/obs'),
  // the first-start guide (shared/first-start.ts)
  firstStart: () => get<FirstStartResponse>(FIRST_START_PATH),
  setFirstStart: (state: 'done' | 'skipped') => put<FirstStartResponse>(FIRST_START_PATH, { state }),
  firstStartTemplates: () => get<FirstStartTemplatesResponse>(`${FIRST_START_PATH}/templates`),
  finishFirstStart: (body: FirstStartFinishRequest) => post<FirstStartFinishResponse>(`${FIRST_START_PATH}/finish`, body),
  restartServerObs: () => post<ServerObsStatus>('/api/system/obs/restart'),
  // Relay Max, Settings › Health and logs: Relay's log and the video engine's, masked. Admin only.
  // Relay Max, Record on the dashboard: start, stop, pause or resume the engine's recording (admins and operators).
  record: (action: RecordAction) => post<RecordResponse>('/api/system/record', { action }),
  // Relay Max, the Studio's right column: the overlays and where each is on air (admins and operators).
  videoOverlays: () => get<VideoOverlaysResponse>(VIDEO_OVERLAYS_PATH),
  showVideoOverlay: (id: string) => post<VideoOverlayShowResponse>(`${VIDEO_OVERLAYS_PATH}/${encodeURIComponent(id)}/show`),
  hideVideoOverlay: (id: string) => post<VideoOverlayHideResponse>(`${VIDEO_OVERLAYS_PATH}/${encodeURIComponent(id)}/hide`),
  videoOverlayTemplates: () => get<VideoOverlayTemplatesResponse>(`${VIDEO_OVERLAYS_PATH}/templates`),
  createVideoOverlay: (body: VideoOverlayCreateRequest) => post<VideoOverlayCreateResponse>(VIDEO_OVERLAYS_PATH, body),
  // Relay Max, the Recordings page: what the engine has recorded. A download is a plain link (pages/RecordingsPage.tsx).
  recordings: () => get<RecordingsResponse>('/api/system/recordings'),
  deleteRecording: (name: string) => del<{ deleted: true }>(`/api/system/recordings/${encodeURIComponent(name)}`),
  // Relay Max, the Studio: scenes, what is in them, the two screens and the sound (shared/desk.ts).
  desk: {
    state: () => get<DeskState>(DESK_PATH),
    levels: () => get<DeskLevels>(`${DESK_PATH}/levels`),
    sources: () => get<DeskSources>(`${DESK_PATH}/sources`),
    overlays: () => get<VideoOverlaysResponse>(VIDEO_OVERLAYS_PATH),
    addScene: (name: string) => post<DeskSceneAdded>(`${DESK_PATH}/scenes`, { name }),
    changeScene: (id: string, change: { name?: string; to?: number }) => patch<DeskState>(`${DESK_PATH}/scenes/${id}`, change),
    removeScene: (id: string) => del<DeskState>(`${DESK_PATH}/scenes/${id}`),
    preview: (scene: string) => post<DeskState>(`${DESK_PATH}/preview`, { scene }),
    take: (scene: string, transition: string) => post<DeskState>(`${DESK_PATH}/take`, { scene, transition }),
    add: (scene: string, what: DeskAdd) => post<DeskAdded>(`${DESK_PATH}/scenes/${scene}/items`, what),
    /** An overlay goes in by the scene's name (the Studio's own route). */
    addOverlay: (sceneName: string, overlay: string) => post<VideoOverlayAddResponse>(`${VIDEO_OVERLAYS_PATH}/${encodeURIComponent(overlay)}/add`, { scene: sceneName }),
    changeItem: (scene: string, item: number, change: { shown?: boolean; to?: number }) => patch<DeskState>(`${DESK_PATH}/scenes/${scene}/items/${item}`, change),
    removeItem: (scene: string, item: number) => del<DeskState>(`${DESK_PATH}/scenes/${scene}/items/${item}`),
    sound: (id: string, change: { levelDb?: number; muted?: boolean }) => patch<DeskState>(`${DESK_PATH}/sound/${id}`, change),
  },
  // Relay Max, Settings › Video: the engine's own settings, through Relay (admins).
  videoSettings: () => get<VideoSettings>('/api/system/video'),
  putVideoSettings: (change: VideoSettingsChange) => put<VideoSettingsSaved>('/api/system/video', change),
  // Relay Max, Settings › Video › NDI: the engine's NDI, through Relay (admins).
  ndi: () => get<NdiState>('/api/system/ndi'),
  putNdi: (change: NdiChange) => put<NdiState>('/api/system/ndi', change),
  systemLogs: (tail?: number) => get<SystemLogsResponse>(`/api/system/logs${tail ? `?tail=${tail}` : ''}`),
  // Settings → OBS setup → SRT encryption (docs/SRT.md). Holds the passphrase: admin only.
  srtEncryption: () => get<SrtEncryptionResponse>('/api/srt/encryption'),
  putSrtEncryption: (body: SrtEncryptionUpdate) => put<SrtEncryptionResponse>('/api/srt/encryption', body),
  regenerateSrtPassphrase: (body: SrtPassphraseRegenerate = {}) => post<SrtEncryptionResponse>('/api/srt/encryption/regenerate', body),
  dismissSrtEncryptionNotice: () => del<SrtEncryptionResponse>('/api/srt/encryption/notice'),
  /** Settings → Advanced: the Instagram chat reader's selector pack (admin). */
  instagramChatPack: () => get<InstagramChatPackStatus>('/api/platforms/instagram/chat/selector-pack'),
  revertInstagramChatPack: () => del<InstagramChatPackStatus>('/api/platforms/instagram/chat/selector-pack'),
  audit: (limit = 100, before?: number) =>
    get<AuditResponse>(`/api/audit?limit=${limit}${before !== undefined ? `&before=${before}` : ''}`),

  // external API tokens (Settings → API)
  apiTokens: () => get<ApiTokensResponse>('/api/tokens'),
  /** The response carries the secret: show it once, never store or log it. */
  createApiToken: (body: CreateApiTokenRequest) => post<CreateApiTokenResponse>('/api/tokens', body),
  /** Also removes the apps that token registered. */
  deleteApiToken: (id: string) => del<object>(`/api/tokens/${encodeURIComponent(id)}`),
  // Relay Pro §3: the OBS webhook (Settings → OBS), one per profile
  obsWebhooks: () => get<ObsWebhookList>('/api/obs-webhooks'),
  createObsWebhook: (profileId: string) => post<ObsWebhookInfo>('/api/obs-webhooks', { profileId }),
  revokeObsWebhook: (profileId: string) => del<object>(`/api/obs-webhooks/${encodeURIComponent(profileId)}`),
  createConnectOffer: (body: CreateConnectOfferRequest) => post<ConnectOfferResponse>('/api/connect-offers', body),
  connectOfferStatus: (id: string) => get<ConnectOfferStatus>(`/api/connect-offers/${encodeURIComponent(id)}`),
  cancelConnectOffer: (id: string) => del<object>(`/api/connect-offers/${encodeURIComponent(id)}`),
  obsRelay: () => get<ObsRelayStatus>('/api/obs-relay'),
  updateObsRelay: (body: UpdateObsRelayRequest) => put<ObsRelayStatus>('/api/obs-relay', body),
  testObsRelay: () => post<ObsRelayTestResult>('/api/obs-relay/test', {}),

  // Spotify: now playing + chat song requests (per profile; the developer app is shared)
  music: (profileId?: string) => get<SpotifyStatus>(withProfileQuery('/api/music', profileId)),
  setSpotifyApp: (clientId: string, profileId?: string) => put<SpotifyStatus>(withProfileQuery('/api/music/app', profileId), { clientId }),
  startSpotifyConnect: (profileId?: string) => post<SpotifyConnectStart>(withProfileQuery('/api/music/connect/start', profileId)),
  completeSpotifyConnect: (pastedUrl: string, profileId?: string) =>
    post<SpotifyStatus>(withProfileQuery('/api/music/connect/complete', profileId), { pastedUrl }),
  disconnectSpotify: (profileId?: string) => del<SpotifyStatus>(withProfileQuery('/api/music/connection', profileId)),
  updateSongRequests: (patch: Partial<SongRequestSettings>, profileId?: string) =>
    put<SpotifyStatus>(withProfileQuery('/api/music/requests', profileId), patch),

  // app pairing + connected apps (Settings → API)
  /** Pending "connect this app" requests, newest first. */
  pairings: () => get<PairingRequest[]>('/api/pairings'),
  /** Creates the app's token; the app picks it up itself (the secret is not in the response for the UI to show). */
  approvePairing: (id: string, body: ApprovePairingRequest) =>
    post<CreateApiTokenResponse>(`/api/pairings/${encodeURIComponent(id)}/approve`, body),
  denyPairing: (id: string) => post<object>(`/api/pairings/${encodeURIComponent(id)}/deny`),
  /** Apps asking for more scopes for the token they hold, newest first. */
  scopeUpgrades: () => get<ScopeUpgradeRequest[]>('/api/scope-upgrades'),
  /** Adds exactly the requested scopes to that token (same secret, same profile). */
  approveScopeUpgrade: (id: string) => post<ApproveScopeUpgradeResponse>(`/api/scope-upgrades/${encodeURIComponent(id)}/approve`),
  denyScopeUpgrade: (id: string) => post<object>(`/api/scope-upgrades/${encodeURIComponent(id)}/deny`),
  apps: () => get<ConnectedApp[]>('/api/apps'),
  removeApp: (id: string) => del<object>(`/api/apps/${encodeURIComponent(id)}`),

  // assets: the show-profile asset library (LUTs first). Upload, rename and delete are admin-only.
  assets: {
    list: () => get<AssetsResponse>('/api/assets'),
    upload: uploadAsset,
    update: (id: string, body: UpdateAssetRequest) => patch<AssetItem>(`/api/assets/${encodeURIComponent(id)}`, body),
    /** 409 code 'asset_in_use' while a show profile's current revision uses it. */
    remove: (id: string) => del<object>(`/api/assets/${encodeURIComponent(id)}`),
  },

  // stream reports (docs/REPORTS.md). Reading: any signed-in user; settings and forget: admin.
  reports: {
    sessions: (q: ReportQuery) => get<ReportSessionsResponse>(`/api/reports/sessions${reportSearch(q)}`),
    session: (id: string, q: ReportQuery = {}) => get<ReportSessionDetailResponse>(`/api/reports/sessions/${encodeURIComponent(id)}${reportSearch(q)}`),
    summary: (q: ReportQuery) => get<ReportRangeSummary>(`/api/reports/summary${reportSearch(q)}`),
    audience: (q: ReportQuery) => get<Leaderboard>(`/api/reports/audience${reportSearch(q)}`),
    user: (id: string, q: ReportQuery = {}) => get<AudienceUserDetail>(`/api/reports/audience/users/${encodeURIComponent(id)}${reportSearch(q)}`),
    forgetUser: (id: string) => del<void>(`/api/reports/audience/users/${encodeURIComponent(id)}`),
    settings: () => get<ReportSettingsResponse>('/api/reports/settings'),
    saveSettings: (body: ReportSettings) => put<ReportSettingsResponse>('/api/reports/settings', body),
    /** Download links (a plain GET with the session cookie). */
    sessionExportUrl: (id: string, format: ReportExportFormat, q: ReportQuery = {}) =>
      `/api/reports/sessions/${encodeURIComponent(id)}/export${reportSearch({ ...q, format })}`,
    rangeExportUrl: (format: ReportExportFormat, q: ReportQuery) => `/api/reports/export${reportSearch({ ...q, format })}`,
  },

  // browser login viewer
  browserOpen: (accountId: string, url?: string) =>
    post<object>(`/api/browser/${encodeURIComponent(accountId)}/open`, url ? { url } : {}),
  browserClose: (accountId: string, save: boolean) =>
    post<object>(`/api/browser/${encodeURIComponent(accountId)}/close`, { save }),
};

/**
 * Same-origin URLs of a feed's previews (docs/PREVIEW.md). The browser sends the session cookie with
 * them, so no credential is ever part of the URL. Thumbnail: one JPEG (refresh it every few seconds).
 * Live: the LL-HLS playlist for hls.js or a native HLS <video>.
 */
export function feedPreviewUrl(profileId: string, feed: Feed): string {
  return `/api/profiles/${encodeURIComponent(profileId)}/feeds/${feed}/preview.jpg`;
}
export function feedLiveUrl(profileId: string, feed: Feed): string {
  return `/api/profiles/${encodeURIComponent(profileId)}/feeds/${feed}/live.m3u8`;
}

/** Relay Max: a scene's picture as it is now (JPEG). */
export function deskStillUrl(scene: string): string {
  return `${DESK_PATH}/scenes/${encodeURIComponent(scene)}/still.jpg`;
}

/** A pull link's feed: a guest slot, or one of the profile's own feeds. */
export type PullLinkTarget = { slot: string } | { feed: Feed };
function pullBase(profileId: string, target: PullLinkTarget): string {
  const p = `/api/profiles/${encodeURIComponent(profileId)}`;
  return 'slot' in target ? `${p}/guest-feeds/${encodeURIComponent(target.slot)}/pull` : `${p}/feeds/${target.feed}/pull`;
}

function guestBase(profileId: string): string {
  return `/api/profiles/${encodeURIComponent(profileId)}/guest-feeds`;
}
/** A guest feed's thumbnail and live playlist (same-origin, session cookie; docs/API.md §18). */
export function guestPreviewUrl(profileId: string, slot: string): string {
  return `${guestBase(profileId)}/${encodeURIComponent(slot)}/preview.jpg`;
}
export function guestLiveUrl(profileId: string, slot: string): string {
  return `${guestBase(profileId)}/${encodeURIComponent(slot)}/live.m3u8`;
}

/** Build a ws:// or wss:// URL for a same-origin path. */
export function wsUrl(path: string): string {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}${path}`;
}
