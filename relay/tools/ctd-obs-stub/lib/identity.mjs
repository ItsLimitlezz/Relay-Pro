// Checks the x-relaypro-identity header Relay Pro's proxy adds (relay/server/src/studio/identity.ts),
// for audience 'ctd-obs':
//   v1.<base64url JSON claims, with aud: "ctd-obs">.<base64url HMAC-SHA256(secret, "v1.ctd-obs." + payload)>
// (Overlay's headers are MACed over "v1." + payload: one signed for Overlay never verifies here.)
// The secret: 64 hex characters in CTD_OBS_IDENTITY_FILE. The stub only reports what it got (for
// proxy tests); it never refuses a request because of it, unlike the real CTD OBS.

import crypto from 'node:crypto';
import fs from 'node:fs';

export const IDENTITY_HEADER = 'x-relaypro-identity';
const SKEW_MS = 5_000;
const MAX_TTL_MS = 60_000;
export const AUDIENCE = 'ctd-obs';

export function readSecret(file) {
  if (!file) return { secret: null, error: 'CTD_OBS_IDENTITY_FILE is not set' };
  try {
    const text = fs.readFileSync(file, 'utf8').trim();
    if (!/^[0-9a-f]{64}$/.test(text)) return { secret: null, error: 'identity secret is not 64 hex characters' };
    return { secret: Buffer.from(text, 'hex'), error: null };
  } catch (err) {
    return { secret: null, error: `identity secret unreadable (${err.code || err.message})` };
  }
}

/**
 * What the header says, and whether it holds for this request.
 * → { present: false } | { present: true, verified: boolean, reason: string|null, claims: object|null }
 */
export function inspectIdentity(header, { file, method, path, now = Date.now(), seen }) {
  if (header === undefined || header === null || header === '') return { present: false };
  const value = Array.isArray(header) ? header[0] : String(header);
  const parts = value.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return { present: true, verified: false, reason: 'malformed', claims: null };
  let claims = null;
  try {
    claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    return { present: true, verified: false, reason: 'payload is not JSON', claims: null };
  }
  const { secret, error } = readSecret(file);
  if (!secret) return { present: true, verified: false, reason: error, claims };
  const want = crypto.createHmac('sha256', secret).update(`v1.${AUDIENCE}.${parts[1]}`).digest();
  const got = Buffer.from(parts[2], 'base64url');
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return { present: true, verified: false, reason: 'bad mac', claims };
  if (!claims || claims.v !== 1) return { present: true, verified: false, reason: 'unknown version', claims };
  if (claims.aud !== AUDIENCE) return { present: true, verified: false, reason: 'wrong audience', claims };
  if (typeof claims.iat !== 'number' || typeof claims.exp !== 'number') return { present: true, verified: false, reason: 'no times', claims };
  if (claims.iat > now + SKEW_MS) return { present: true, verified: false, reason: 'issued in the future', claims };
  if (claims.exp < now) return { present: true, verified: false, reason: 'expired', claims };
  if (claims.exp - claims.iat > MAX_TTL_MS) return { present: true, verified: false, reason: 'valid for too long', claims };
  if (claims.m !== method || claims.p !== path) return { present: true, verified: false, reason: 'names another request', claims };
  if (seen) {
    if (seen.has(claims.jti)) return { present: true, verified: false, reason: 'replayed', claims };
    seen.set(claims.jti, claims.exp);
    for (const [jti, until] of seen) if (until < now) seen.delete(jti);
  }
  return { present: true, verified: true, reason: null, claims };
}

/** Sign claims the way Relay does for CTD OBS (for tests and for poking the stub by hand). */
export function signIdentity(secret, claims) {
  const payload = Buffer.from(JSON.stringify({ ...claims, aud: AUDIENCE })).toString('base64url');
  return `v1.${payload}.${crypto.createHmac('sha256', secret).update(`v1.${AUDIENCE}.${payload}`).digest('base64url')}`;
}
