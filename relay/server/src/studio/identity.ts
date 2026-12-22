// Who is asking, for Overlay: Relay Pro's one sign-in (docs/PLAN.md §2, docs/relay-pro/SIGN-IN.md).
// People sign in to Relay; the proxy (proxy.ts) passes who they are to Overlay in a signed header on
// every /studio/ request it forwards over loopback, and Overlay (its managed mode,
// overlay/src/auth/relay-identity.js) takes them as that user: no second sign-in.
//
// The header: `x-relaypro-identity: v1.<payload>.<mac>`
// - payload: base64url of JSON { v: 1, uid, name, role: 'admin' | 'operator', owner, sid, iat, exp,
//   jti, m, p }: Relay's user id, username and role; owner: this user is the one who set Relay Pro up
//   (the earliest admin); sid: a hash of the Relay session (Overlay derives its CSRF token from it);
//   iat/exp: issued and expires, in ms (IDENTITY_TTL_MS apart); jti: 16 random bytes, once only;
//   m and p: the method and the path (with its query) Overlay is asked for, so a header seen once
//   can't be used for another request.
// - mac: base64url of HMAC-SHA256(secret, "v1." + payload).
// - The secret: 32 random bytes (hex) in DATA_DIR/overlay-config/relay-identity.key (0600), made
//   when the Studio first starts and kept; Overlay gets its path in SKP_RELAY_IDENTITY_FILE. Rotate:
//   delete the file and restart Relay Pro.
//
// A Relay API token on the Studio's API (/api/v1/studio/…, api/v1-studio.ts) gets a header too, with
// one more claim, tok: 'read' | 'write' | 'admin' (how far the token goes there). uid and name are
// then the token's, not a person's, owner is false, and Overlay makes no account for it and gives
// it that level's permissions, never accounts, tokens or the system.
//
// The proxy strips every incoming x-relaypro-* header (and Relay's session cookie) before it adds
// this one, so a client can never send it itself; Overlay takes it only from a trusted proxy on
// loopback, with a good MAC, in time, once, for the request it names.
//
// A second audience, CTD OBS Web (/obs/, obs-proxy.ts), gets the same header in the same v1 format
// (docs/relay-pro/MAX-INTEGRATION.md) with the audience bound twice: its own secret file
// (CTD_OBS_IDENTITY_FILE, never Overlay's), and `aud: 'ctd-obs'` in the signed payload, which CTD
// OBS requires and Overlay refuses (Overlay's headers carry no aud). See IdentityAudience below.
//
// Relay's users, all of them (people.ts): Relay itself tells Overlay who its users are, straight to
// Overlay's port, in a request signed with the same secret under another prefix:
// `x-relaypro-people: p1.<payload>.<mac>`, payload { v: 1, iat, exp, jti, m, p, bh, run, seq } with
// bh the SHA-256 of the body and mac HMAC-SHA256(secret, "p1." + payload). An identity header is
// never a people header, nor the other way round (signPeople below).

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyRequest } from 'fastify';
import type { User } from '../../../shared/types.js';
import { writeSecretFile } from './internal-link.js';

export const IDENTITY_HEADER = 'x-relaypro-identity';
/** The secret's file name in Overlay's config directory (DATA_DIR/overlay-config). */
export const IDENTITY_SECRET_FILE = 'relay-identity.key';
/** The child's variable that names the secret's file: its presence turns on Overlay's managed mode. */
export const IDENTITY_FILE_ENV = 'SKP_RELAY_IDENTITY_FILE';
/** How long a signed header is good for: one request over loopback, so a few seconds is plenty. */
export const IDENTITY_TTL_MS = 30_000;

/** Relay's own request to Overlay with its users (people.ts; overlay/src/auth/relay-identity.js). */
export const PEOPLE_HEADER = 'x-relaypro-people';
export const PEOPLE_METHOD = 'PUT';
export const PEOPLE_PATH = '/api/v1/relay/people';

/** What Relay signs for a list of its users: this request, this body, once, in this order. */
export interface PeopleClaims {
  v: 1;
  iat: number;
  exp: number;
  jti: string;
  m: string;
  p: string;
  /** base64url SHA-256 of the body's bytes. */
  bh: string;
  /** This start of Relay, and the list's number in it: Overlay never takes an older list after a newer. */
  run: string;
  seq: number;
}

/** `p1.<payload>.<mac>`: the same secret as the identity header's, another prefix under the MAC. */
export function signPeople(secret: Buffer, claims: PeopleClaims): string {
  const body = `p1.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`;
  return `${body}.${crypto.createHmac('sha256', secret).update(body).digest('base64url')}`;
}

/**
 * Who a signed header is for. Each audience has its own secret file, its own session hash, and its
 * own `aud` claim rule, so a header signed for one is refused by the other even if both were given
 * the same secret: an Overlay header can't be replayed to CTD OBS, nor the other way round.
 * - 'ctd-overlay': the Studio (/studio/). Its claims carry no `aud` (Overlay's contract unchanged),
 *   and Overlay refuses any header that has one (overlay/src/auth/relay-identity.js).
 * - 'ctd-obs': CTD OBS Web (/obs/). Its claims carry `aud: 'ctd-obs'`, which CTD OBS requires.
 * The MAC is the same for both: HMAC-SHA256(secret, "v1." + payload).
 */
export type IdentityAudience = 'ctd-overlay' | 'ctd-obs';
export const OVERLAY_AUDIENCE: IdentityAudience = 'ctd-overlay';
export const OBS_AUDIENCE: IdentityAudience = 'ctd-obs';

/** What a Relay API token may do in the Studio's API: its highest studio: scope. */
export type StudioTokenLevel = 'read' | 'write' | 'admin';

/** A Relay API token asking for something in the Studio's API. */
export interface StudioTokenCaller {
  id: string;
  name: string;
  level: StudioTokenLevel;
}

export interface IdentityClaims {
  v: 1;
  /** Only on audiences other than Overlay's: who the header is for. */
  aud?: IdentityAudience;
  uid: string;
  name: string;
  role: 'admin' | 'operator';
  owner: boolean;
  /** Only for a Relay API token: how far it goes in the Studio's API. */
  tok?: StudioTokenLevel;
  sid: string;
  iat: number;
  exp: number;
  jti: string;
  m: string;
  p: string;
}

const b64url = (b: Buffer | string): string => Buffer.from(b).toString('base64url');

/** `v1.<payload>.<mac>` for these claims, for `audience` (Overlay's when not given: no `aud` claim). */
export function signIdentity(secret: Buffer, claims: IdentityClaims, audience: IdentityAudience = OVERLAY_AUDIENCE): string {
  const body = `v1.${b64url(JSON.stringify(audience === OVERLAY_AUDIENCE ? claims : { ...claims, aud: audience }))}`;
  return `${body}.${b64url(crypto.createHmac('sha256', secret).update(body).digest())}`;
}

export type IdentityRefusal = 'malformed' | 'signature' | 'audience' | 'bad-time' | 'expired' | 'another-request' | 'replayed';

/**
 * The receiving side's check, as Overlay does it (relay-identity.js) and as CTD OBS must: the MAC
 * (constant time), the audience claim (none for Overlay, 'ctd-obs' for CTD OBS), the time (5 s skew, at most 60 s valid), the
 * request it names, and once only (`seen`: jti → until). Relay never calls it on a live request: it
 * is the reference for CTD OBS and the stand-ins in tests.
 */
export function verifyIdentity(
  header: unknown,
  opts: { secret: Buffer; audience: IdentityAudience; method: string; path: string; now?: number; seen?: Map<string, number> },
): { claims: IdentityClaims } | { refused: IdentityRefusal } {
  const t = opts.now ?? Date.now();
  if (typeof header !== 'string' || header.length > 4096) return { refused: 'malformed' };
  const parts = header.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1' || !parts[1] || !parts[2]) return { refused: 'malformed' };
  const want = crypto.createHmac('sha256', opts.secret).update(`v1.${parts[1]}`).digest();
  const got = Buffer.from(parts[2], 'base64url');
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return { refused: 'signature' };
  let c: IdentityClaims;
  try {
    c = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as IdentityClaims;
  } catch {
    return { refused: 'malformed' };
  }
  if (!c || typeof c !== 'object' || c.v !== 1 || typeof c.jti !== 'string' || !Number.isSafeInteger(c.iat) || !Number.isSafeInteger(c.exp)) return { refused: 'malformed' };
  if ((opts.audience === OVERLAY_AUDIENCE ? c.aud !== undefined : c.aud !== opts.audience)) return { refused: 'audience' };
  if (c.role !== 'admin' && c.role !== 'operator') return { refused: 'malformed' };
  if (c.iat > t + 5_000 || c.exp <= c.iat || c.exp - c.iat > 60_000) return { refused: 'bad-time' };
  if (c.exp < t) return { refused: 'expired' };
  if (c.m !== opts.method || c.p !== opts.path) return { refused: 'another-request' };
  if (opts.seen) {
    if (opts.seen.has(c.jti)) return { refused: 'replayed' };
    opts.seen.set(c.jti, c.exp + 5_000);
  }
  return { claims: c };
}

/** The earliest admin: the person who set Relay Pro up (setup makes the first user, an admin). */
export function ownerIdOf(users: readonly Pick<User, 'id' | 'role' | 'createdAt'>[]): string | null {
  // users.list() is in creation order already (created_at, rowid); a stable sort keeps that order.
  const admins = users.filter((u) => u.role === 'admin');
  return admins.length ? [...admins].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))[0]!.id : null;
}

export function identitySecretFile(configDir: string): string {
  return path.join(configDir, IDENTITY_SECRET_FILE);
}

/** The secret in `file` (64 hex characters), or a new one written there (0600). */
export function ensureIdentitySecret(file: string): Buffer {
  try {
    const text = fs.readFileSync(file, 'utf8').trim();
    if (/^[0-9a-f]{64}$/.test(text)) {
      try {
        fs.chmodSync(file, 0o600);
      } catch {
        /* best effort (Windows) */
      }
      return Buffer.from(text, 'hex');
    }
  } catch {
    /* missing: made below */
  }
  const secret = crypto.randomBytes(32);
  writeSecretFile(file, `${secret.toString('hex')}\n`);
  return secret;
}

export interface StudioIdentity {
  /** The secret's file (SKP_RELAY_IDENTITY_FILE for Overlay, CTD_OBS_IDENTITY_FILE for CTD OBS). */
  readonly file: string;
  /** Who its headers are for (Overlay's when absent). */
  readonly audience?: IdentityAudience;
  /** Read (or make) the secret; called before each start of the child. */
  ensure(): void;
  /** The identity header for a signed-in user's request at `upstreamPath`, or {} when there is none to give. */
  headersFor(req: Pick<FastifyRequest, 'user' | 'authSession' | 'method'>, upstreamPath: string): Record<string, string>;
  /** The identity header for a Relay API token's request at `upstreamPath` (Overlay's audience only), or {}. */
  headersForToken?(token: StudioTokenCaller, method: string, upstreamPath: string): Record<string, string>;
  /** The header for Relay's own list of its users with this body (Overlay's audience only; people.ts), or {}. */
  headersForPeople?(body: Buffer, order: { run: string; seq: number }): Record<string, string>;
}

/** Overlay: an admin is its admin, anyone else signed in to Relay its operator. */
export function overlayRoleOf(user: Pick<User, 'role'>): IdentityClaims['role'] {
  return user.role === 'admin' ? 'admin' : 'operator';
}

/**
 * CTD OBS: admin → admin, operator → operator, and any other role (a viewer, if Relay ever has
 * one) → none: CTD OBS drives the live output, so it is never given to a read-only role by default.
 */
export function obsRoleOf(user: Pick<User, 'role'>): IdentityClaims['role'] | null {
  const role = user.role as string;
  return role === 'admin' ? 'admin' : role === 'operator' ? 'operator' : null;
}

export interface IdentitySignerOptions {
  file: string;
  users: () => readonly Pick<User, 'id' | 'role' | 'createdAt'>[];
  /** Overlay's when not given. */
  audience?: IdentityAudience;
  /**
   * Sign a person's header from `users()` as it is at that moment, not from the request's user as
   * the session check found them a moment earlier: the role they have now, and no header for
   * someone no longer among them. For Overlay with Relay's real users (createStudio sets it): a
   * header then never says more than Relay's users did at its `iat`, which is how Overlay puts it
   * in order with a list of them (people.ts).
   */
  asNow?: boolean;
  now?: () => number;
}

/** A signer of identity headers for one audience (createStudioIdentity: Overlay's; createObsIdentity: CTD OBS's). */
export function createIdentitySigner(opts: IdentitySignerOptions): StudioIdentity {
  const now = opts.now ?? Date.now;
  const audience = opts.audience ?? OVERLAY_AUDIENCE;
  const roleOf = audience === OVERLAY_AUDIENCE ? overlayRoleOf : obsRoleOf;
  // Each audience its own session hash: what one child sees of a session is no use at the other.
  const sidDomain = audience === OVERLAY_AUDIENCE ? 'relay-pro-studio' : `relay-pro-${audience}`;
  let secret: Buffer | null = null;
  return {
    file: opts.file,
    audience,
    ensure() {
      secret = ensureIdentitySecret(opts.file);
    },
    headersFor(req, upstreamPath): Record<string, string> {
      const user = req.user;
      if (!secret || !user || !req.authSession) return {};
      const all = opts.users();
      // asNow: the user as they are at this moment; someone removed since the session check gets no header.
      const current = opts.asNow ? all.find((u) => u.id === user.id) : user;
      if (!current) return {};
      const role = roleOf(current);
      if (!role) return {};
      const iat = now();
      const claims: IdentityClaims = {
        v: 1,
        uid: user.id,
        name: user.username,
        role,
        owner: current.role === 'admin' && ownerIdOf(all) === user.id,
        // Not the session's own id (that is its cookie's hash): a hash of it, which the child can't use.
        sid: crypto.createHash('sha256').update(`${sidDomain}:${req.authSession.id}`).digest('base64url').slice(0, 32),
        iat,
        exp: iat + IDENTITY_TTL_MS,
        jti: crypto.randomBytes(16).toString('base64url'),
        m: req.method,
        p: upstreamPath,
      };
      return { [IDENTITY_HEADER]: signIdentity(secret, claims, audience) };
    },
    headersForToken(token, method, upstreamPath): Record<string, string> {
      if (!secret || audience !== OVERLAY_AUDIENCE) return {};
      const iat = now();
      const claims: IdentityClaims = {
        v: 1,
        uid: token.id,
        name: token.name.slice(0, 64),
        role: token.level === 'admin' ? 'admin' : 'operator',
        owner: false,
        tok: token.level,
        sid: crypto.createHash('sha256').update(`${sidDomain}:token:${token.id}`).digest('base64url').slice(0, 32),
        iat,
        exp: iat + IDENTITY_TTL_MS,
        jti: crypto.randomBytes(16).toString('base64url'),
        m: method,
        p: upstreamPath,
      };
      return { [IDENTITY_HEADER]: signIdentity(secret, claims, audience) };
    },
    headersForPeople(body, order): Record<string, string> {
      if (!secret || audience !== OVERLAY_AUDIENCE) return {};
      const iat = now();
      const claims: PeopleClaims = {
        v: 1,
        iat,
        exp: iat + IDENTITY_TTL_MS,
        jti: crypto.randomBytes(16).toString('base64url'),
        m: PEOPLE_METHOD,
        p: PEOPLE_PATH,
        bh: crypto.createHash('sha256').update(body).digest('base64url'),
        run: order.run,
        seq: order.seq,
      };
      return { [PEOPLE_HEADER]: signPeople(secret, claims) };
    },
  };
}

export function createStudioIdentity(opts: Omit<IdentitySignerOptions, 'audience'>): StudioIdentity {
  return createIdentitySigner({ ...opts, audience: OVERLAY_AUDIENCE });
}

/** CTD OBS Web's signer: its own secret file (CTD_OBS_IDENTITY_FILE), never Overlay's. */
export function createObsIdentity(opts: Omit<IdentitySignerOptions, 'audience'> & { overlayFile?: string }): StudioIdentity {
  if (opts.overlayFile && path.resolve(opts.overlayFile) === path.resolve(opts.file)) {
    throw new Error('CTD OBS must not share Overlay\'s identity secret file');
  }
  return createIdentitySigner({ ...opts, audience: OBS_AUDIENCE });
}

/** Headers Relay adds to a request it forwards to Overlay (after stripping the client's): the identity on /studio/, nothing elsewhere. */
export function studioRequestHeaders(identity: StudioIdentity | null, req: FastifyRequest, upstreamPath: string, prefix: string | null): Record<string, string> {
  return identity && prefix ? identity.headersFor(req, upstreamPath) : {};
}
