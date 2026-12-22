// Relay Pro §3 (docs/PLAN.md at the repository root): one connection for CTD OBS and the phone.
// When this Overlay runs inside Relay Pro, Relay's supervisor starts it with
// SKP_RELAY_INTERNAL_URL (Relay's API on loopback, http://127.0.0.1:<port>/api/v1) and
// SKP_RELAY_INTERNAL_TOKEN_FILE (the file Relay writes this Overlay's token to, mode 0600). Then,
// with no pairing:
//
// - At startup one CTD Relay connection, "Relay Pro (built in)", is made (or brought up to date):
//   the ctd-multistream connector with that address and the token from the file, following every
//   profile (no Profile setting, no certificate pin: it is loopback). Its record's source is
//   "relay-pro"; there is only ever one. It then registers the overlays, scenes, addresses and
//   summary in Relay's hub like a paired connection, so CTD OBS reads them from Relay.
// - Built in (host.protect): it can't be deleted or paired; its address, token, certificate pin
//   and profile are Relay Pro's to set. Its name, on/off and the rest of its settings (chat,
//   alerts, joins, other apps making overlays) are the operator's. (A name this file gave it is
//   not: it is "<product> (built in)" for the product Relay says this is (product.js: "Relay Max
//   (built in)" in Relay Max), and one made under another name of ours, "CTD Relay (built in)" or
//   the other product's, becomes today's at the next start. Nothing finds the connection by its
//   name. A name someone gave it, or the one a moved-over connection had, stays.)
// - The token file is read again when Relay refuses the token (the connection goes needs-reauth)
//   and every CHECK_MS anyway: a new token there (Relay made a new one) is saved into the
//   connection, which reconnects. The token never reaches a log.
// - Without the two variables nothing here runs, and a built-in connection left from before is an
//   ordinary one (it can be deleted).
import { readFileSync } from 'node:fs';
import { ConnectorError } from './errors.js';
import { productName, relayName } from '../product.js';

export const BUILTIN_SOURCE = 'relay-pro';
/** What it is named without a product name from Relay (product.js), and was named before Relay Max. */
export const BUILTIN_NAME = 'Relay Pro (built in)';
/** Its name when made now: the product's own, "Relay Max (built in)" in Relay Max. */
export const builtinName = () => `${productName()} (built in)`;
/** What it was named when made before Relay Pro had one product name (docs/PLAN.md §9). */
export const FORMER_BUILTIN_NAME = 'CTD Relay (built in)';
/** Every name this file has given it: one of these follows the product; any other is a person's and stays. */
const GIVEN_NAMES = Object.freeze([FORMER_BUILTIN_NAME, BUILTIN_NAME, 'Relay Max (built in)']);
export const BUILTIN_CONNECTOR = 'ctd-multistream';
/** The connection settings Relay Pro owns (the token is a secret: every secret is locked). */
export const BUILTIN_LOCKED = Object.freeze(['baseUrl', 'tlsFingerprint256', 'profile']);
export const CHECK_MS = 30000;
const TOKEN = /^ctd_pat_[A-Za-z0-9_-]{16,200}$/;
const who = () => ({ label: productName() });

export function readTokenFile(file) {
  const text = readFileSync(file, 'utf8').trim();
  return TOKEN.test(text) ? text : undefined;
}

// host: the connector host (connectors/host.js); link: config.relayInternal ({ url, tokenFile });
// bus: for the connection's health (system.connection).
export function createBuiltinRelay({ host, link, bus, log, timers = { setInterval, clearInterval }, readToken = readTokenFile, checkMs = CHECK_MS }) {
  host.protect(BUILTIN_SOURCE, { locked: BUILTIN_LOCKED });
  let interval = null;
  let unsubscribe = null;
  let busy = null;
  let again = false;

  const find = () => [...host.records.all()].find((d) => d.data.source === BUILTIN_SOURCE && d.data.connector === BUILTIN_CONNECTOR);

  function token() {
    try {
      const t = readToken(link.tokenFile);
      if (!t) log.warn(`the built-in ${relayName()} token file holds no token`, { file: link.tokenFile });
      return t;
    } catch (err) {
      log.warn(`the built-in ${relayName()} token file could not be read`, { file: link.tokenFile, err: err.code || err.message });
      return undefined;
    }
  }

  // The connection made, or its address and token brought up to date. Returns its id.
  async function ensure() {
    const t = token();
    const doc = find();
    if (!doc) {
      const made = host.create({ connector: BUILTIN_CONNECTOR, name: builtinName(), enabled: true, config: { baseUrl: link.url }, secrets: t ? { token: t } : {} }, { who: who(), source: BUILTIN_SOURCE });
      log.info(`the built-in ${relayName()} connection was made`, { connection: made.id, url: link.url });
      return made.id;
    }
    const config = { ...(doc.data.config || {}) };
    let moved = false;
    if (config.baseUrl !== link.url) { config.baseUrl = link.url; moved = true; }
    for (const k of ['tlsFingerprint256', 'profile']) if (k in config) { delete config[k]; moved = true; }
    let current;
    try { current = host.records.secretsOf(doc).token; } catch { current = undefined; }
    // A name this file gave it follows the product: on a server that is Relay Max it was made as
    // "Relay Pro (built in)" before Relay said which product this is. Nothing finds it by its name.
    const renamed = doc.data.name !== builtinName() && GIVEN_NAMES.includes(doc.data.name);
    const changes = { ...(renamed ? { name: builtinName() } : {}), ...(moved ? { config } : {}), ...(t && t !== current ? { secrets: { token: t } } : {}) };
    if (Object.keys(changes).length) {
      await host.update(doc.id, changes, { who: who(), internal: true });
      log.info(`the built-in ${relayName()} connection was brought up to date`, { connection: doc.id, address: moved, token: Boolean(changes.secrets), name: renamed });
    }
    return doc.id;
  }

  // Read the file again (one at a time; a call meanwhile runs once more after).
  function refresh() {
    if (busy) { again = true; return busy; }
    busy = ensure().catch((err) => {
      if (!(err instanceof ConnectorError)) log.warn(`the built-in ${relayName()} connection could not be updated`, { err: err.message });
    }).finally(() => {
      busy = null;
      if (again) { again = false; refresh(); }
    });
    return busy;
  }

  return {
    ensure,
    refresh,
    // After host.start(): re-read the token when Relay refuses it, and every checkMs.
    watch() {
      unsubscribe = bus.subscribeAll((env) => {
        if (env.type !== 'system.connection' || env.data?.status !== 'needs-reauth') return;
        if (env.data.connection !== find()?.id) return;
        refresh();
      });
      interval = timers.setInterval(() => { refresh(); }, checkMs);
      interval?.unref?.();
    },
    stop() {
      unsubscribe?.();
      unsubscribe = null;
      if (interval) timers.clearInterval(interval);
      interval = null;
    },
  };
}
