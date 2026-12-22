// Relay Pro §2, one sign-in: Overlay's managed mode (docs/relay-pro/SIGN-IN.md in Relay Pro).
// Relay Pro signs people in and passes who they are to Overlay on each request its proxy forwards
// to /studio/, in a signed header:
//
//   x-relaypro-identity: v1.<payload>.<mac>
//   payload: base64url of JSON { v: 1, uid, name, role: 'admin' | 'operator', owner, sid, iat, exp, jti, m, p }
//   mac:     base64url of HMAC-SHA256(secret, "v1." + payload)
//
// The secret is 32 random bytes (hex) in a file Relay writes (0600) under its data directory and
// names in SKP_RELAY_IDENTITY_FILE; that variable is what turns managed mode on (config.js).
//
// With one more claim, tok ('read' | 'write' | 'admin'), the one asking is a Relay API token on
// Relay's /api/v1/studio, not a person: uid and name are the token's, and there is no account.
//
// A header is taken only when all of these hold, else the request is refused (401), never taken as
// signed out: a request that carries one claims to be from Relay.
// - it came from a trusted proxy (SKP_TRUST_PROXY, net.js clientOf: req.client.proxied) that is
//   this machine (a loopback peer): Relay's proxy, never a client on the network;
// - its MAC is right (compared in constant time);
// - it is in time: issued no later than now (5 s of skew allowed), not expired, valid for at most
//   60 s (Relay gives 30 s);
// - it names this request: its method and path (with the query) as Overlay got them;
// - it carries no `aud` (a header with one, such as CTD OBS's 'ctd-obs', is for another audience);
// - it hasn't been seen before (its jti, kept until it expires).
// The result is kept per request: an event stream checked again at each heartbeat is the same
// request, still the person who opened it (Relay ends the stream when they sign out).
//
// Relay Pro's users, all of them (people, below): Relay itself, not a person, says who its users
// are now, so an account whose user Relay removed is turned off and a role Relay changed follows
// at once (auth/index.js reconcile). One request, PUT /api/v1/relay/people, with
//
//   x-relaypro-people: p1.<payload>.<mac>
//   payload: base64url of JSON { v: 1, iat, exp, jti, m, p, bh, run, seq }
//   mac:     base64url of HMAC-SHA256(secret, "p1." + payload)
//   body:    { "users": [{ "id", "name", "role": "admin" | "operator", "owner": true | false }, …] }
//
// The same secret, another prefix under the MAC: an identity header ("v1.") is never a people
// header, nor the other way round. bh is the base64url SHA-256 of the body's bytes, so the list
// is the one Relay signed; m and p name this request; jti makes it good once; run (one per start of
// Relay) and seq (counting up in it) put lists in order, so an older one never follows a newer.
// It is taken only from this machine and never through a proxy (a request with any forwarding
// header is refused, Relay's own proxy's included): Relay sends it itself, straight to this port.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { FORWARDING, isLoopback } from '../net.js';
import { productName } from '../product.js';

export const IDENTITY_HEADER = 'x-relaypro-identity';
export const PEOPLE_HEADER = 'x-relaypro-people';
export const PEOPLE_METHOD = 'PUT';
export const PEOPLE_PATH = '/api/v1/relay/people';
// The list's size: about 100 bytes a user.
export const PEOPLE_BYTES = 1024 * 1024;
const PEOPLE_MAX = 10_000;
const TOKEN_LEVELS = new Set(['read', 'write', 'admin']);
const SKEW_MS = 5_000;
const MAX_TTL_MS = 60_000;
const REREAD_MS = 5_000;
const UID = /^[A-Za-z0-9_-]{1,128}$/;
const JTI = /^[A-Za-z0-9_-]{16,64}$/;
const SID = /^[A-Za-z0-9_-]{16,128}$/;
const ROLES = new Set(['admin', 'operator']);
const HASH = /^[A-Za-z0-9_-]{43}$/;
const RUN = /^[A-Za-z0-9_-]{8,64}$/;

export class PeopleError extends Error {}

// Relay's users from the body it signed: [{ id, name, role, owner }], or a PeopleError saying what
// is wrong with it. Never an empty list, and always with its one owner (Relay Pro has had an admin
// since its setup, and the earliest is the owner): a list without one would leave nobody here.
export function parsePeople(bytes) {
  let body;
  try { body = JSON.parse(Buffer.from(bytes).toString('utf8')); } catch { throw new PeopleError('the body is not JSON'); }
  const list = body && typeof body === 'object' && !Array.isArray(body) ? body.users : undefined;
  if (!Array.isArray(list)) throw new PeopleError('"users" is a list');
  if (!list.length) throw new PeopleError('"users" is empty');
  if (list.length > PEOPLE_MAX) throw new PeopleError(`"users" has more than ${PEOPLE_MAX} entries`);
  const ids = new Set();
  const users = list.map((u, i) => {
    if (!u || typeof u !== 'object' || Array.isArray(u) || typeof u.id !== 'string' || !UID.test(u.id) || typeof u.name !== 'string' || !u.name || u.name.length > 64
      || !ROLES.has(u.role) || typeof u.owner !== 'boolean' || (u.owner && u.role !== 'admin')) {
      throw new PeopleError(`user ${i + 1} is not { id, name, role: admin | operator, owner }`);
    }
    if (ids.has(u.id)) throw new PeopleError(`user ${i + 1} is in the list twice`);
    ids.add(u.id);
    return { id: u.id, name: u.name, role: u.role, owner: u.owner };
  });
  if (users.filter((u) => u.owner).length !== 1) throw new PeopleError('the list names exactly one owner');
  return users;
}

export class IdentitySecretError extends Error {}

// The secret in the file Relay wrote: 64 hex characters.
export function readIdentitySecret(file) {
  let text;
  try { text = readFileSync(file, 'utf8').trim(); } catch (err) {
    throw new IdentitySecretError(`Can't read ${productName()}'s identity secret ${file} (${err.code || err.message}): ${productName()} writes it before it starts Overlay.`);
  }
  if (!/^[0-9a-f]{64}$/.test(text)) throw new IdentitySecretError(`${productName()}'s identity secret ${file} isn't 64 hexadecimal characters: delete it and restart ${productName()}, which makes a new one.`);
  return Buffer.from(text, 'hex');
}

const DETAIL = () => `This request's ${productName()} identity isn't valid: sign in to ${productName()} again, and open the Studio through ${productName()}'s own address.`;
const PEOPLE_DETAIL = () => `Only ${productName()} itself tells the Studio who its users are, in a request it signs.`;

// { of(req) → { identity } | { error, reason } | {}, csrfFor(sid) }. file: SKP_RELAY_IDENTITY_FILE.
export function createRelayIdentity({ file, now = Date.now, log, read = readIdentitySecret }) {
  let secret = read(file);
  let readAt = now();
  const seen = new Map(); // jti → until (ms)
  const results = new WeakMap(); // req → its result
  const warned = new Set();

  const mac = (body, key = secret) => createHmac('sha256', key).update(body).digest();
  const sameMac = (body, given) => {
    const want = mac(body);
    const got = Buffer.from(String(given), 'base64url');
    return got.length === want.length && timingSafeEqual(got, want);
  };
  // Relay made a new secret (its file deleted, then a restart): read it again, at most every 5 s.
  const fresh = () => {
    if (now() - readAt < REREAD_MS) return false;
    readAt = now();
    try {
      const next = read(file);
      const changed = !next.equals(secret);
      secret = next;
      return changed;
    } catch (err) {
      log?.warn(`${productName()}'s identity secret could not be read again`, { err: err.message });
      return false;
    }
  };
  const prune = () => {
    const t = now();
    for (const [jti, until] of seen) if (until < t) seen.delete(jti);
  };

  function check(req) {
    const raw = req.headers[IDENTITY_HEADER];
    if (raw === undefined) return {};
    const fail = (reason) => {
      // Each kind of refusal once in the log, so a misrouted proxy shows; never the header itself.
      if (!warned.has(reason)) {
        warned.add(reason);
        log?.warn(`refused a request with a ${productName()} identity header`, { reason, ip: req.client?.ip });
      }
      return { error: DETAIL(), reason };
    };
    if (typeof raw !== 'string' || raw.length > 4096) return fail('malformed');
    // Relay's proxy only: a trusted proxy, and this machine.
    if (!req.client?.proxied || !isLoopback(req.socket?.remoteAddress)) return fail('not-from-relay');
    const parts = raw.split('.');
    if (parts.length !== 3 || parts[0] !== 'v1' || !parts[1] || !parts[2]) return fail('malformed');
    const body = `v1.${parts[1]}`;
    if (!sameMac(body, parts[2]) && !(fresh() && sameMac(body, parts[2]))) return fail('signature');
    let c;
    try { c = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { return fail('malformed'); }
    if (!c || typeof c !== 'object' || c.v !== 1 || typeof c.uid !== 'string' || !UID.test(c.uid) || typeof c.name !== 'string' || !c.name || c.name.length > 64
      || !ROLES.has(c.role) || typeof c.owner !== 'boolean' || (c.owner && c.role !== 'admin') || typeof c.sid !== 'string' || !SID.test(c.sid)
      || !Number.isSafeInteger(c.iat) || !Number.isSafeInteger(c.exp) || typeof c.jti !== 'string' || !JTI.test(c.jti) || typeof c.m !== 'string' || typeof c.p !== 'string') {
      return fail('malformed');
    }
    // A token's level: one of the three, never the owner's, and the role that goes with it.
    if (c.tok !== undefined && (!TOKEN_LEVELS.has(c.tok) || c.owner || (c.role === 'admin') !== (c.tok === 'admin'))) return fail('malformed');
    // Overlay's headers carry no audience; one that names any (CTD OBS's 'ctd-obs') isn't for Overlay.
    if (c.aud !== undefined) return fail('audience');
    const t = now();
    if (c.iat > t + SKEW_MS || c.exp <= c.iat || c.exp - c.iat > MAX_TTL_MS) return fail('bad-time');
    if (c.exp < t) return fail('expired');
    if (c.m !== req.method || c.p !== req.url) return fail('another-request');
    if (seen.size > 1000) prune();
    if (seen.has(c.jti)) return fail('replayed');
    seen.set(c.jti, c.exp + SKEW_MS);
    return { identity: { uid: c.uid, name: c.name, role: c.role, owner: c.owner, sid: c.sid, iat: c.iat, ...(c.tok ? { token: c.tok } : {}) } };
  }

  // ---- Relay Pro's users, all of them ------------------------------------------------------
  let lastPeople; // { run, seq } of the last list taken
  const refusedPeople = (req, reason, status = 401) => {
    if (!warned.has(`people:${reason}`)) {
      warned.add(`people:${reason}`);
      log?.warn(`refused a list of ${productName()}'s users`, { reason, ip: req.client?.ip });
    }
    return { error: PEOPLE_DETAIL(), reason, status };
  };

  // The header, before any of the body is read: { claims }, or { error, reason, status }.
  function admitPeople(req) {
    const raw = req.headers[PEOPLE_HEADER];
    if (raw === undefined) return refusedPeople(req, 'unsigned');
    if (typeof raw !== 'string' || raw.length > 4096) return refusedPeople(req, 'malformed');
    // Relay itself: this machine, and not through a proxy, which forwards somebody else's request.
    if (!isLoopback(req.socket?.remoteAddress) || req.client?.proxied || FORWARDING.some((h) => req.headers[h] !== undefined)) return refusedPeople(req, 'not-from-relay');
    const parts = raw.split('.');
    if (parts.length !== 3 || parts[0] !== 'p1' || !parts[1] || !parts[2]) return refusedPeople(req, 'malformed');
    const body = `p1.${parts[1]}`;
    if (!sameMac(body, parts[2]) && !(fresh() && sameMac(body, parts[2]))) return refusedPeople(req, 'signature');
    let c;
    try { c = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { return refusedPeople(req, 'malformed'); }
    if (!c || typeof c !== 'object' || c.v !== 1 || !Number.isSafeInteger(c.iat) || !Number.isSafeInteger(c.exp) || typeof c.jti !== 'string' || !JTI.test(c.jti)
      || typeof c.m !== 'string' || typeof c.p !== 'string' || typeof c.bh !== 'string' || !HASH.test(c.bh) || typeof c.run !== 'string' || !RUN.test(c.run)
      || !Number.isSafeInteger(c.seq) || c.seq < 1) {
      return refusedPeople(req, 'malformed');
    }
    const t = now();
    if (c.iat > t + SKEW_MS || c.exp <= c.iat || c.exp - c.iat > MAX_TTL_MS) return refusedPeople(req, 'bad-time');
    if (c.exp < t) return refusedPeople(req, 'expired');
    if (c.m !== PEOPLE_METHOD || c.m !== req.method || c.p !== PEOPLE_PATH || c.p !== req.url) return refusedPeople(req, 'another-request');
    return { claims: c };
  }

  // The body that came with it: { people: { at, users } } for the list Relay signed, good once and
  // never older than the last one taken; else { error, reason, status }.
  function takePeople(req, claims, bytes) {
    const hash = createHash('sha256').update(bytes).digest();
    const signed = Buffer.from(claims.bh, 'base64url');
    if (signed.length !== hash.length || !timingSafeEqual(signed, hash)) return refusedPeople(req, 'another-body');
    if (seen.size > 1000) prune();
    if (seen.has(claims.jti)) return refusedPeople(req, 'replayed');
    seen.set(claims.jti, claims.exp + SKEW_MS);
    if (lastPeople && lastPeople.run === claims.run && claims.seq <= lastPeople.seq) return refusedPeople(req, 'stale', 409);
    let users;
    try { users = parsePeople(bytes); } catch (err) {
      if (!(err instanceof PeopleError)) throw err;
      log?.warn(`${productName()}'s list of its users is not one: nothing was changed`, { problem: err.message });
      return { error: `${productName()}'s list of its users can't be taken (${err.message}): nothing was changed.`, reason: 'bad-list', status: 422 };
    }
    lastPeople = { run: claims.run, seq: claims.seq };
    return { people: { at: claims.iat, users } };
  }

  return {
    file,
    of(req) {
      if (results.has(req)) return results.get(req);
      const result = check(req);
      results.set(req, result);
      return result;
    },
    // Overlay's CSRF token for a Relay session (sid): what GET /auth/session gives the admin UI, and
    // what its changes must send in X-SKP-CSRF.
    csrfFor: (sid) => mac(`csrf:${sid}`).toString('base64url'),
    // Relay Pro's list of its users: admit(req) before the body is read, take(req, claims, bytes) with it.
    people: { admit: admitPeople, take: takePeople },
  };
}
