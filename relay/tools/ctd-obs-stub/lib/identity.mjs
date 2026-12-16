// Checks the x-relaypro-identity header Relay Pro's proxy adds (relay/server/src/studio/identity.ts):
//   v1.<base64url JSON claims>.<base64url HMAC-SHA256(secret, "v1." + payload)>
//   claims: { v: 1, uid, name, role: 'admin' | 'operator', owner, sid, iat, exp, jti, m, p }
// The secret: 64 hex characters in CTD_OBS_IDENTITY_FILE (the OBS child's own key, never Overlay's).
//
// The same checks, in the same order and with the same reasons, as Overlay's
// (overlay/src/auth/relay-identity.js, docs/relay-pro/SIGN-IN.md), since supervised CTD OBS takes
// the header by the same scheme. A header is good only when all of these hold:
// - it came over loopback from a proxy (a forwarding header is there): Relay's, never a client;
// - its MAC is right (constant time), with the secret read again at most every 5 s on a mismatch;
// - its claims are well formed (owner only with role admin), with aud 'ctd-obs' (a header Relay signed
//   for Overlay has none: refused, even with this very secret);
// - it is in time: issued no later than now (5 s of skew), not expired, valid for at most 60 s;
// - it names this request: the method and the path with its query AS THE STUB RECEIVED THEM, which
//   is after Relay stripped the /obs prefix;
// - its jti has not been seen before (kept until it expires).

import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';

export const IDENTITY_HEADER = 'x-relaypro-identity';
const SKEW_MS = 5_000;
const MAX_TTL_MS = 60_000;
const REREAD_MS = 5_000;
const UID = /^[A-Za-z0-9_-]{1,128}$/;
const JTI = /^[A-Za-z0-9_-]{16,64}$/;
const SID = /^[A-Za-z0-9_-]{16,128}$/;
const ROLES = new Set(['admin', 'operator']);
/** Relay signs CTD OBS's headers for this audience (aud claim); Overlay's carry none and are refused here. */
export const AUDIENCE = 'ctd-obs';
// What a proxy adds (Overlay's net.js FORWARDING): a request with none of them came straight from a client.
const FORWARDING = ['x-forwarded-for', 'x-forwarded-proto', 'x-forwarded-host', 'forwarded', 'x-real-ip', 'via'];

export class IdentitySecretError extends Error {}

/** The secret in the file Relay wrote: 64 hex characters. Throws IdentitySecretError. */
export function readIdentitySecret(file) {
  if (!file) throw new IdentitySecretError('CTD_OBS_IDENTITY_FILE is not set');
  let text;
  try {
    text = fs.readFileSync(file, 'utf8').trim();
  } catch (err) {
    throw new IdentitySecretError(`can't read the identity secret ${file} (${err.code || err.message}): Relay Pro writes it before it starts CTD OBS`);
  }
  if (!/^[0-9a-f]{64}$/.test(text)) throw new IdentitySecretError(`the identity secret ${file} isn't 64 hexadecimal characters`);
  return Buffer.from(text, 'hex');
}

export const isLoopback = (addr) => {
  const a = String(addr || '').replace(/^::ffff:/i, '');
  return a === '::1' || (net.isIP(a) === 4 && a.startsWith('127.'));
};

/** True when a proxy forwarded this request (it carries a forwarding header). */
export const isForwarded = (req) => FORWARDING.some((h) => req.headers[h] !== undefined);

/**
 * { of(req) } for requests on the web port. of(req) →
 *   { present: false }                                     no header: nobody is signed in
 *   { present: true, verified: false, reason }             a header that must be refused
 *   { present: true, verified: true, reason: null, claims, user: { uid, name, role, owner } }
 * reason: 'malformed' | 'not-from-relay' | 'no-secret' | 'signature' | 'audience' | 'bad-time' | 'expired' |
 * 'another-request' | 'replayed'. The result is kept per request, as Overlay keeps it.
 */
export function createIdentityVerifier({ file, now = Date.now, read = readIdentitySecret, log } = {}) {
  let secret = null;
  let readAt = now();
  try {
    secret = read(file);
  } catch (err) {
    log?.(`warning: ${err.message}; every identity header is refused until it can be read`);
  }
  const seen = new Map(); // jti → until (ms)
  const results = new WeakMap();

  const sameMac = (body, given) => {
    if (!secret) return false;
    const want = crypto.createHmac('sha256', secret).update(body).digest();
    const got = Buffer.from(String(given), 'base64url');
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  };
  // Relay made a new secret (its file deleted, then a restart): read it again, at most every 5 s.
  const fresh = () => {
    if (now() - readAt < REREAD_MS) return false;
    readAt = now();
    try {
      const next = read(file);
      const changed = !secret || !next.equals(secret);
      secret = next;
      return changed;
    } catch {
      return false;
    }
  };

  function check(req) {
    const raw = req.headers[IDENTITY_HEADER];
    if (raw === undefined) return { present: false };
    const fail = (reason) => ({ present: true, verified: false, reason });
    if (typeof raw !== 'string' || raw.length > 4096) return fail('malformed');
    if (!isLoopback(req.socket?.remoteAddress) || !isForwarded(req)) return fail('not-from-relay');
    const parts = raw.split('.');
    if (parts.length !== 3 || parts[0] !== 'v1' || !parts[1] || !parts[2]) return fail('malformed');
    const body = `v1.${parts[1]}`;
    if (!sameMac(body, parts[2]) && !(fresh() && sameMac(body, parts[2]))) return fail(secret ? 'signature' : 'no-secret');
    let c;
    try {
      c = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    } catch {
      return fail('malformed');
    }
    if (!c || typeof c !== 'object' || c.v !== 1 || typeof c.uid !== 'string' || !UID.test(c.uid) || typeof c.name !== 'string' || !c.name || c.name.length > 64
      || !ROLES.has(c.role) || typeof c.owner !== 'boolean' || (c.owner && c.role !== 'admin') || typeof c.sid !== 'string' || !SID.test(c.sid)
      || !Number.isSafeInteger(c.iat) || !Number.isSafeInteger(c.exp) || typeof c.jti !== 'string' || !JTI.test(c.jti) || typeof c.m !== 'string' || typeof c.p !== 'string') {
      return fail('malformed');
    }
    if (c.aud !== AUDIENCE) return fail('audience');
    const t = now();
    if (c.iat > t + SKEW_MS || c.exp <= c.iat || c.exp - c.iat > MAX_TTL_MS) return fail('bad-time');
    if (c.exp < t) return fail('expired');
    if (c.m !== req.method || c.p !== req.url) return fail('another-request');
    if (seen.size > 1000) for (const [jti, until] of seen) if (until < t) seen.delete(jti);
    if (seen.has(c.jti)) return fail('replayed');
    seen.set(c.jti, c.exp + SKEW_MS);
    return { present: true, verified: true, reason: null, claims: c, user: { uid: c.uid, name: c.name, role: c.role, owner: c.owner } };
  }

  return {
    file,
    of(req) {
      if (results.has(req)) return results.get(req);
      const result = check(req);
      results.set(req, result);
      return result;
    },
  };
}

/** The claims a header carries, NOT verified: for /echo, so a proxy test can see what was signed. */
export function unverifiedClaims(header) {
  if (typeof header !== 'string') return null;
  const parts = header.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return null;
  try {
    const c = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return c && typeof c === 'object' ? c : null;
  } catch {
    return null;
  }
}

/** Sign claims the way Relay does for CTD OBS, with aud 'ctd-obs' unless the claims set one (for tests and for poking the stub by hand). */
export function signIdentity(secret, claims) {
  const body = `v1.${Buffer.from(JSON.stringify({ aud: AUDIENCE, ...claims })).toString('base64url')}`;
  return `${body}.${crypto.createHmac('sha256', secret).update(body).digest('base64url')}`;
}
