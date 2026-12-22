# One sign-in: Relay signs people in, Overlay takes them

In Relay Pro people sign in once, to Relay. Relay passes who they are to Overlay (the Studio) in a
signed header on every request its proxy forwards to `/studio/`, and Overlay takes them as that
user: no second sign-in, no second setup code. Plan: [docs/PLAN.md](../PLAN.md) section 2. Code:
`relay/server/src/studio/identity.ts`, `routes.ts`, `proxy.ts`, `people.ts`;
`overlay/src/auth/relay-identity.js`, `overlay/src/auth/index.js` (managed mode). CTD OBS Web
(`/obs/`) takes the same sign-in with its own audience:
[below](#ctd-obs-the-second-audience-relay-max).

## What people see

- `/studio/` on Relay's port needs a Relay sign-in. Opening it signed out goes to Relay's sign-in
  page (`/login?next=/studio/…`) and back to the Studio after it, on the page that was asked for
  (the browser keeps `#/overlays` over the redirect; the sign-in page puts it back). An API call
  signed out gets Relay's `401 { "code": "unauthenticated" }`.
- Signed in, the Studio opens as that person: Relay's admins are Overlay admins, operators are
  operators, and the person who set Relay Pro up (Relay's earliest admin) is Overlay's owner.
- Overlay prints no setup code of its own; Relay's is the only one. Overlay's setup
  (`POST /api/v1/setup`) answers `409 managed`.
- Every page of both halves has the same header ([STUDIO.md](STUDIO.md) → One interface), with
  the signed-in person's menu at its right: their name and role, **Profile & security** (Relay's
  `/profile`: password, two-factor) and **Log out**.
- **Log out**, on a Relay page or a Studio page, signs out of Relay and lands on Relay's sign-in
  page (`/login`). The Studio is signed out with it: Relay signs nothing for a request without a
  session (a Studio API call gets Relay's `401`), and an open event stream ends within 30 s. From a Studio page it is the same request Relay's web UI
  makes (`GET /api/auth/me` for the session's CSRF token, then `POST /api/auth/logout` with it in
  `x-csrf-token`), as `GET /api/pro/shell` describes it in `logout`.
- Settings → Account in the Studio says the account is Relay Pro's: its password, two-factor,
  sessions and sign-out are in Relay.
- People are added, removed and given a role in Relay (its Users page), and the Studio follows at
  once ([Removed users and changed roles](#removed-users-and-changed-roles)): someone removed
  loses the Studio and every API token they made there, someone made an operator is an operator
  there too. The Studio's own Users page adds nobody (`POST /api/v1/users` answers `409 managed`).
- Overlay pages (`/o/`, `/sdk/`, `/media/`) are not touched: they need no sign-in and carry their
  own keys, on Relay's port and on Overlay's own (4848). Overlay URLs are permanent.

## The header

`x-relaypro-identity: v1.<payload>.<mac>`

| Part | What |
| --- | --- |
| `payload` | base64url of JSON `{ v: 1, uid, name, role, owner, sid, iat, exp, jti, m, p }` |
| `uid`, `name` | Relay's user id and username |
| `role` | `admin` or `operator` (Relay's role) |
| `owner` | the earliest admin: the one who set Relay Pro up |
| `sid` | a hash of the Relay session (not its id or cookie); Overlay derives its CSRF token from it |
| `iat`, `exp` | issued and expires, in ms; 30 s apart |
| `jti` | 16 random bytes: each header is good once |
| `m`, `p` | the method and the path with its query that Overlay is asked for |
| `mac` | base64url of HMAC-SHA256(secret, `"v1." + payload`) |

Relay signs a header only for a request it forwards to `/studio/` from a signed-in person (its
session cookie). Before adding it, the proxy strips every incoming `x-relaypro-*` header, every
`x-skp-*` but Overlay's own two client headers, and Relay's session cookie, so a client can never
send one itself. A client's `Connection` header may name hop-by-hop headers for the proxy to drop,
but never an end-to-end one (`Authorization`, `Cookie`, `Host`, `Origin`, `Content-*`, `If-*`,
`x-skp-*`, `x-relaypro-*`, `X-Forwarded-*`, `Sec-*` and a few more: `connectionMayDrop` in
`proxy.ts`), so Overlay always gets the request Relay's sign-in check decided on (a
`Connection: authorization` can't turn a token request into a cookie one after the check).

Overlay takes a header only when all of these hold; a request with a header that fails any of them
is refused (`401`), never treated as signed out:

- it came from a trusted proxy (`SKP_TRUST_PROXY`, so `req.client.proxied`) **and** the peer is
  loopback (`isLoopback`, IPv4-mapped addresses too): Relay's proxy, not a client on the network;
- its MAC is right (constant-time compare);
- it is in time: issued no later than now (5 s skew), not expired, valid for at most 60 s;
- it names this request: `m` and `p` are the method and the URL Overlay got;
- its `jti` has not been seen before (kept until it expires);
- its claims are well formed (`owner` only with `role: admin`).

The result is kept for the request: an open event stream checked again at each heartbeat stays the
person who opened it. Relay ends such a stream when that person's Relay session ends (sign-out,
expiry, removed user), checked every 30 s.

## The secret

32 random bytes, hex, in `$DATA_DIR/overlay-config/relay-identity.key`, mode 0600 (the directory is
0700). Relay makes it before Overlay's first start and keeps it; Overlay gets its path in
`SKP_RELAY_IDENTITY_FILE` and reads it at startup (a missing or malformed file stops Overlay with
an error on the Studio's status). Overlay reads it again, at most every 5 s, when a MAC doesn't
match. Rotate: delete the file and restart Relay Pro.

## Overlay's managed mode

On when `SKP_RELAY_IDENTITY_FILE` is set (Relay Pro sets it; it requires a loopback address in
`SKP_TRUST_PROXY`, which Relay Pro also sets).

- **Users.** Each Relay user is an Overlay user, found by Relay's user id (`relayId`), never by
  name. It is made the first time Relay sends it (no password), and its role and name follow
  Relay's each time (a name another account has gets `-2`, `-3` …), and whenever Relay's users
  change, visited or not ([Removed users and changed roles](#removed-users-and-changed-roles)).
  No account is made in Overlay itself: `POST /api/v1/users` answers `409 managed` (such an account
  could never sign in). Overlay's owner from before
  Relay Pro (its own setup, or moved over from regular Overlay) becomes the Relay owner's account.
  If Relay's owner changes (the first admin removed or made an operator), the old owner becomes an
  admin when the new one is first seen, and the one who is no longer Relay's owner gets the role
  Relay gives them: there is never more than one owner, and it is Relay's.
- **Own sign-in off.** `POST /api/v1/auth/login` answers `403 managed`, except **break-glass**: the
  owner, with their Overlay password, from the local network (a private address), for when Relay
  is down. Their session works only from the local network. The owner's break-glass password is
  set on the machine (`relay-pro skp user password <owner>` in the image), or is the one they had before Relay Pro.
  Sessions of anyone else are refused.
- **API tokens** keep working: Overlay's (`skp_pat_…`) straight on port 4848 and through Relay at
  `/studio/api/` (Relay passes them on without a sign-in, Overlay checks them; LAN-only as before),
  and the command line's local token on the machine. A token is its user's: it never does more
  than that user's role allows at the moment it is used, and it is refused once Relay has removed
  the user. Relay checks only that the header looks like
  one, so it passes a token request on only to routes that need a token: never to Overlay's setup
  (`/api/v1/setup`), its sign-in, session and account routes (`/api/v1/auth/…`) or its OpenAPI
  document, which Overlay serves to anyone. Those need a Relay sign-in (signed out: Relay's `401`);
  the path is matched as Overlay's router reads it (dot segments resolved, segments
  percent-decoded: `tokenMayReach` in `routes.ts`). A Relay user can make Overlay tokens in the
  Studio (they are that user's). Relay's own tokens work on
  Relay's `/api/v1`, and with a `studio:` scope on the Studio's API too, at `/api/v1/studio/…`
  (`relay/server/src/api/v1-studio.ts`, API.md §22): Relay checks the token and sends Overlay a
  signed identity with one more claim, `tok: 'read' | 'write' | 'admin'`, `uid` and `name` being the
  token's. Overlay gives it that level's permissions, asks for no `X-SKP-CSRF` (no browser sends a
  token by itself), makes no account for it, and never lets it at accounts or tokens. The token's
  secret stays in Relay.
- **The LAN-only rule** (`SKP_EXPOSURE=lan`, Overlay's 403): a request with a valid identity is
  served wherever its client is, since Relay has signed the person in (through the Cloudflare
  tunnel too, section 5). Everything else keeps the rule, requests straight to port 4848 included.
  "The local network" for a client is RFC 1918, loopback, link-local, carrier-grade NAT (100.64/10)
  and IPv6 unique-local only (`isLanClient` in `overlay/src/net.js`), for this rule, setup and the
  break-glass sign-in alike. `0.0.0.0/8`, TEST-NET, `198.18.0.0/15`, multicast, `240.0.0.0/4` and
  NAT64 (`64:ff9b::/96`) are nobody's LAN, though downloads still never go to them
  (`isPrivateAddress`, unchanged).

## Removed users and changed roles

Overlay makes and updates an account when its user visits, which says nothing of a user who never
comes back. So Relay tells Overlay who its users are, all of them, and Overlay makes its accounts
follow the list (`relay/server/src/studio/people.ts`; `reconcile` in `overlay/src/auth/index.js`).

**What happens**

| In Relay | In Overlay, without anyone visiting |
| --- | --- |
| A user is removed | Their account is **turned off** (`disabledAt`; `disabled: true` in `GET /api/v1/users`): its API tokens are refused (`401`), its sessions end, an event stream open on one of its tokens ends at its next check, and a header Relay signed for them earlier is refused. Nothing is deleted: the account, its tokens on file (the owner can still see and revoke them), what the person made and the audit log's entries stay. Audit: `user.disable` by `relay-pro` |
| A role is changed | The account's role is changed at once (audit: `user.role`), and with it what each of its tokens may do (a token's scopes are cut to the role's each time it is used) |
| The owner changes (the first admin removed or made an operator) | The new earliest admin is the owner here at once (their account is made if they never opened the Studio); the old one is an admin, then whatever the list says of them: their role, or turned off |
| A removed user is added again | Relay gives them a new id, so they get a **new** account the first time they open the Studio (named `alex-2` while the old `alex` is still listed; the owner can delete the old one in the Studio's Users page). The old account stays off and its tokens stay refused |
| The same user id is on the list again (Relay's database put back from a backup) | The account is turned on again, its tokens with it (audit: `user.enable`). Only a list does this, never a visit |

Never touched: an account that is not a Relay user's (no `relayId`: Overlay's own from before
Relay Pro, whose tokens keep working), and **the owner's account**. A list always names exactly one
owner (Relay has had an admin since its setup, and never lets the last one go), and a list without
one is refused whole, so no list can leave Overlay without its owner or lock out the break-glass
sign-in. When Relay's owner changes, the break-glass sign-in is the new owner's: their password for
it is set on the machine (`skp user password <owner>`), as on a new install; the one who is no
longer Relay's owner can't use theirs any more.

**When Relay sends it.** Each time the Studio becomes ready (every start and restart, so also
after either half was down when a user changed), whenever Relay's users change (`POST`, `PATCH`
and `DELETE /api/users`), and every 30 s whatever happened (a send that failed is made up for, and
so is a change made past the routes, such as Relay's first setup). The whole list every time: a
list is right whatever was missed before it. One at a time, in order. A send that fails is logged
(one warning, then quietly until it works again) and tried again; it never fails or delays the
request that changed the user.

**The request.** Straight from Relay to Overlay's port over loopback, never through the proxy:

```
PUT /api/v1/relay/people
x-relaypro-people: p1.<payload>.<mac>
{ "users": [{ "id": "…", "name": "juan", "role": "admin", "owner": true }, …] }
```

| Part | What |
| --- | --- |
| `payload` | base64url of JSON `{ v: 1, iat, exp, jti, m, p, bh, run, seq }` |
| `iat`, `exp`, `jti` | as in the identity header: 30 s, once |
| `m`, `p` | `PUT` and `/api/v1/relay/people` |
| `bh` | base64url of the SHA-256 of the body's bytes: the list is the one Relay signed |
| `run`, `seq` | this start of Relay, and the list's number in it: an older list is never taken after a newer one |
| `mac` | base64url of HMAC-SHA256(secret, `"p1." + payload`): the identity secret, another prefix, so an identity header is never a list and a list never an identity |
| each user | Relay's id and username, `admin` or `operator`, and `owner` for the earliest admin: what the identity header says of them when they visit |

Overlay takes it only when all of these hold (the header is checked before any of the body is
read), and changes nothing otherwise:

- the route exists in managed mode only;
- the peer is loopback and the request was **not forwarded**: any `X-Forwarded-*`, `Forwarded`,
  `X-Real-IP` or `Via` header refuses it, so nothing that came through a proxy is ever a list,
  Relay's own proxy included (which also strips a client's `x-relaypro-*` headers, and answers
  `404` itself for `/studio/api/v1/relay/…` and `/api/v1/studio/relay/…`, for a signed-in person,
  an Overlay token and a Relay API token alike: `isRelayOnlyPath` in `people.ts`);
- the MAC is right (constant time), it is in time, and `m` and `p` are this request;
- the body's hash is `bh`; the `jti` is new; `run`/`seq` are later than the last list taken;
- the list is one: not empty, each user `{ id, name, role, owner }` once, exactly one owner (an
  admin). A list that isn't one is refused whole (`422`), the others `401` (`409` when stale).

No sign-in gives this: not the owner's (signed in through Relay, or break-glass), not an API token
of either half, not the command line's local token.

**The later word wins.** A request Relay signed and a list can pass each other on the way, and an
event stream is checked again at each heartbeat with the header that opened it. Both carry Relay's
clock (`iat`), and Relay signs a person's header with their role as it is at that moment (someone
removed in between gets none), so Overlay can order them: an identity header no newer than the
last list is read as the list has it (not on it: refused; another role: the list's), and a list
changes nothing of a user whom a newer header named (the next list, read later, will). An account
that is off stays off whatever a header says.

## Tunnel visitors

Through the Cloudflare tunnel (off by default, section 5) cloudflared reaches Relay over loopback,
on a listener of its own. For the Studio that means:

- **Who the client is.** Relay passes Overlay the visitor's address from Cloudflare's
  `Cf-Connecting-Ip` (`tunnel/trust.ts`) in `X-Forwarded-For`. A missing or unusable header, or
  one that names a LAN or loopback address, becomes **`192.0.2.1`** (RFC 5737 TEST-NET-1;
  `UNKNOWN_TUNNEL_CLIENT`), which Overlay never counts as LAN: an unsigned request from the tunnel
  (an Overlay token, say) gets Overlay's LAN-only 403, and the break-glass sign-in is refused. It
  used to be `0.0.0.0`, which Overlay took for "this machine". Chosen over a separate "from the
  internet" header to Overlay because the address is what Overlay's rules, rate limits and audit
  log already read, and both halves test the joint (`tunnel/trust.test.ts` loads Overlay's
  `isLanClient`). Reserved addresses Cloudflare might pass on (`240.0.0.0/4`, `198.18.0.0/15`,
  NAT64) reach Overlay as they are, and are not LAN there either.
- **Its scheme.** The browser is on `https://<tunnel hostname>` while cloudflared speaks plain HTTP
  to Relay: for a tunnel request the proxy takes the client's scheme as `https`, both to match the
  `Origin` against Relay's own (so the Studio can save) and for `X-Forwarded-Proto` (so the overlay
  links Overlay builds say `https://`).

## CSRF: Overlay's `x-skp-csrf` kept

State-changing requests through Relay still need Overlay's `X-SKP-CSRF` header. For a Relay user its
value is HMAC(secret, `"csrf:" + sid`): `GET /studio/api/v1/auth/session` gives it to the admin UI as
before, and it changes with the Relay session. Kept rather than replaced by Relay's own CSRF check
because:

- Relay's CSRF check covers its own `/api/` only, and Overlay's admin UI already sends
  `X-SKP-CSRF` (and fetches a new one when it is refused): nothing changes in the UI;
- it is a second layer beside Relay's `SameSite=Strict` session cookie and Overlay's Origin check
  (the proxy passes a foreign `Origin` on, and Overlay refuses it), so a same-site page (another
  app on the same host name) still can't make changes;
- the identity header alone can't serve as one: Relay adds it to whatever the browser sends.

## CTD OBS: the second audience (RELAY MAX)

CTD OBS Web, under `/obs/` ([STUDIO.md](STUDIO.md) → CTD OBS Web), takes Relay's sign-in the same
way. It gets the same `x-relaypro-identity` header from the same code (`createObsIdentity` in
`identity.ts`), with the **audience bound**, so a header made for Overlay can never be replayed to
CTD OBS, and the other way round.

| | Overlay (`ctd-overlay`) | CTD OBS (`ctd-obs`) |
| --- | --- | --- |
| Where | `/studio/` (prefix stripped) | `/obs/` (prefix stripped: `/obs/x` arrives as `/x`) |
| Secret file | `SKP_RELAY_IDENTITY_FILE` = `$DATA_DIR/overlay-config/relay-identity.key` | `CTD_OBS_IDENTITY_FILE` = `$DATA_DIR/obs-config/relay-identity.key` (written by the supervisor, R1). `createObsIdentity` refuses Overlay's |
| `aud` in the payload | none (Overlay's contract is unchanged) | `"ctd-obs"` |
| MAC | HMAC-SHA256(secret, `"v1." + payload`) | the same (the v1 format, [MAX-INTEGRATION.md](MAX-INTEGRATION.md)) |
| `sid` | sha256 of `relay-pro-studio:<session>` | sha256 of `relay-pro-ctd-obs:<session>` |

The audience is bound twice. Each side has its own key, so a header signed for one fails the
other's MAC check. And the signed `aud` claim is checked on both sides: CTD OBS requires
`aud: "ctd-obs"`, and Overlay refuses any header that carries an `aud` (`relay-identity.js`, reason
`audience`). So even if both were given the same secret, a header can't cross over, and an `aud`
can't be added or removed without breaking the MAC. The tests check this against Overlay's own
verifier and the stub's.

Who gets what:

| Relay role | CTD OBS role |
| --- | --- |
| admin | `admin` (`owner: true` for the earliest admin, as for Overlay) |
| operator | `operator` |
| any other role (a viewer, if Relay ever adds one) | **no access**: 403, and no header is signed |
| signed out | page load: 302 to `/login?next=/obs/…` (and back to that page after signing in); anything else: 401 |

Default chosen: a viewer gets no access. CTD OBS drives what goes on air, and it has no read-only
role in the contract. Relay has only admin and operator today. The mapping is `obsRoleOf` in
`identity.ts`, and the proxy checks it again at every request.

**What CTD OBS must check** before it takes a header. `verifyIdentity()` in `identity.ts` is the
reference implementation; the stand-in in `obs-routes.test.ts` and the stub
(`relay/tools/ctd-obs-stub/lib/identity.mjs`) check the same.

- the peer is loopback, and the header is at most 4 KiB (Relay caps `/obs/` targets at 2 KiB);
- the MAC is HMAC-SHA256(secret, `"v1." + payload`) with its own key, compared in constant time;
- `aud === "ctd-obs"`;
- it is in time: `iat` no later than now + 5 s, `exp - iat` at most 60 s, not expired;
- it names this request: `m` and `p` are the method and the request target with its query as
  CTD OBS got it, **after** Relay stripped `/obs` (`/obs/scenes?x=1` is signed as `/scenes?x=1`);
- its `jti` has not been seen before (keep each one until `exp` + 5 s);
- it trusts **no other** source of identity. Relay never forwards `Authorization`, Relay's session
  cookie, or a client's `x-relaypro-*` or `x-ctd-*` headers. Relay forwards nothing without the
  header, and nothing at all while its supervisor says CTD OBS is not running.

On a WebSocket the header is checked once, at the upgrade (`m` is `GET`). Relay closes the socket,
like an event stream, within 30 s of the person signing out, being removed, or getting another role.
A change (not GET/HEAD/OPTIONS) and every WebSocket must come from Relay's own page (`Origin`),
else 403. CTD OBS can add a CSRF token derived from `sid`, as Overlay does.

## Tests

- Relay (Vitest): `studio/identity.test.ts` (secret file, owner, claims), `studio/routes.test.ts`
  (sign-in asked for, redirect, 401, Overlay tokens and the routes they never reach, a client's
  `x-relaypro-*` stripped, `Connection` never naming end-to-end headers, the tunnel's https, the
  signed header and its role mapping, streams ended at sign-out), `studio/studio.e2e.test.ts` (the
  real Overlay: no setup code, the owner with no second sign-in, roles, CSRF, a forged header; through
  the tunnel listener: a change saves, a token meets the LAN-only rule, no sign-in route for a
  made-up token), `tunnel/trust.test.ts` (what Relay passes on is never LAN to Overlay),
  `web/src/router.test.ts` (back to the Studio or to CTD OBS Web after sign-in),
  `http/routes/shell.test.ts` (the sign-out `GET /api/pro/shell` describes, done as a Studio page
  does it: refused without the CSRF token, the session gone with it),
  `studio/people.test.ts` (Relay's list of its users: what is sent and when, one at a time and
  in order, checked by Overlay's own verifier, a failure logged once and sent again),
  `studio/people.e2e.test.ts` (the real Overlay and Relay's real Users routes: a removed user's
  token stops and the account is turned off, a role follows with nobody visiting, added again is a
  new account, nobody but Relay sends the list, right after Overlay or Relay was down),
  `studio/obs-routes.test.ts` (CTD OBS: roles, header stripping, replay, audience mix-up both ways
  and against Overlay's verifier, path traversal, oversized and cross-site requests, SSE and
  WebSockets, the 503 and 502), `studio/obs-proxy.e2e.test.ts` (the real stand-in CTD OBS under
  its supervisor: the right person and role, a forged and a replayed header, the audience against
  Overlay's verifier and the child's, signed out with no connection made).
- Overlay (`node --test`): `test/relay-identity.test.js` (forged, expired, replayed, misdirected and
  non-loopback headers; role mapping and the owner; break-glass, refused from reserved addresses;
  tokens; CSRF; the LAN-only rule; Relay's list of its users: removed, demoted, added again, the
  owner and the break-glass sign-in, accounts that are not Relay's, every way a list is refused,
  a header and a list that passed each other; no account made in managed mode),
  `test/net-exposure.test.js` (which client addresses are LAN).

## Open

- A removed user's account stays in the Studio's Users page, turned off, and keeps its name:
  someone added again under the same name is `name-2` there until the owner deletes the old
  account. The Users page doesn't mark an account as turned off yet (the API does: `disabled`), and
  still offers to add one (the API answers `409 managed`).
- A Relay API token with a `studio:` scope is not a user's: removing the person who made it in
  Relay doesn't revoke it (Settings → API does).
- Relay's first setup tells Overlay within 30 s, not at once (nothing is there to turn off on a
  new install).
- The owner is worked out as Relay's earliest admin, not stored at setup: if that person is made an
  operator, the next earliest admin becomes Overlay's owner when next seen.
