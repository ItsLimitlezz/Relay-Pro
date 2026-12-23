// Relay Pro §6: `relay-pro import`. The old data directories are made by each half's own code (Relay's
// repos and migrations, Overlay's openData), imported, and the result opened again the same way,
// then run: Relay's internal link and the real Overlay started on it (the built-in link wins, an
// overlay URL with its key still answers).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestApi, silentLog, type TestApi } from '../api/test-helpers.js';
import { MIGRATIONS, openDatabase } from '../db/database.js';
import { createRepos } from '../db/repos.js';
import { importCommand } from '../import.js';
import { hashPassword, verifyPassword } from '../security/passwords.js';
import { createSecretBox, loadMasterKey } from '../security/secretbox.js';
import { internalLinkEnv, startInternalLink, INTERNAL_TOKEN_NAME } from '../studio/internal-link.js';
import { hashTree, walkTree } from './files.js';
import { HalfMovedError, ImportError, runImport } from './index.js';

const OVERLAY = path.resolve(import.meta.dirname, '../../../../overlay');
const hasOverlay = fs.existsSync(path.join(OVERLAY, 'src', 'app.js'));
const TEMPLATES = path.join(OVERLAY, 'test', 'fixtures', 'templates');

/* Overlay is plain JavaScript without type declarations: loaded by URL, used loosely. */
type Loose = any;
const load = (rel: string): Promise<Loose> => import(pathToFileURL(path.join(OVERLAY, rel)).href);
const quietOverlayLog = async (): Promise<Loose> => (await load('src/log.js')).createLogger({ level: 'error', write: () => {} });

const PASSWORD = 'correct horse battery staple';

interface OldRelay {
  dir: string;
  pairingSecret: string;
  obsSecret: string;
  accountId: string;
  destinationId: string;
}

/** Regular CTD Relay's /data, made by Relay's own code; one regular Overlay paired with it, and another Overlay elsewhere. */
async function makeOldRelay(dir: string): Promise<OldRelay> {
  fs.mkdirSync(dir, { recursive: true });
  const key = loadMasterKey({ masterKey: null, dataDir: dir });
  const db = openDatabase(path.join(dir, 'app.db'));
  const repos = createRepos(db, createSecretBox(key));
  repos.users.create({ username: 'juan', passwordHash: await hashPassword(PASSWORD), role: 'admin' });
  const account = repos.accounts.create({ profileId: 'default', platform: 'twitch', label: 'Main Twitch', options: {} });
  await repos.secrets.scoped(`account:${account.id}`).set('accessToken', 'test-access-token-1');
  const dest = repos.destinations.create({ profileId: 'default', platform: 'custom', accountId: null, name: 'Backup RTMP', feed: 'landscape', enabled: true, options: {}, ingestUrl: 'rtmp://192.0.2.20/live' });
  await repos.secrets.scoped(`destination:${dest.id}`).set('streamKey', 'test-stream-key-1');
  repos.profiles.create({ name: 'Miami', color: null });
  const obs = repos.apiTokens.create({ name: 'CTD OBS plugin', scopes: ['status:read'], createdBy: 'juan' });
  const pairing = repos.apiTokens.create({ name: 'CTD Overlay', scopes: ['status:read', 'chat:read', 'apps:read', 'apps:write'], createdBy: 'juan', profileId: null });
  repos.connectedApps.upsert({ id: 'ctd-overlay', name: 'CTD Overlay', kind: 'ctd-overlay', version: '0.25.0', baseUrl: 'http://192.0.2.10:4848', capabilities: [], resources: [], tokenId: pairing.token.id, profileId: null });
  const other = repos.apiTokens.create({ name: 'CTD Overlay (studio PC)', scopes: ['status:read', 'apps:write'], createdBy: 'juan', profileId: null });
  repos.connectedApps.upsert({ id: 'ctd-overlay-studio', name: 'CTD Overlay', kind: 'ctd-overlay', version: '0.25.0', baseUrl: null, capabilities: [], resources: [], tokenId: other.token.id, profileId: null });
  db.close();
  fs.mkdirSync(path.join(dir, 'tls'), { mode: 0o700 });
  fs.writeFileSync(path.join(dir, 'tls', 'self-signed.key'), 'test key material\n', { mode: 0o600 });
  fs.writeFileSync(path.join(dir, 'tls', 'self-signed.crt'), 'test certificate\n', { mode: 0o644 });
  fs.mkdirSync(path.join(dir, 'blobs', 'ab'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'blobs', 'ab', 'ab'.padEnd(64, '0')), 'a stored file');
  fs.mkdirSync(path.join(dir, 'blobs', 'tmp'));
  fs.writeFileSync(path.join(dir, 'blobs', 'tmp', 'half.part'), 'unfinished');
  return { dir, pairingSecret: pairing.secret, obsSecret: obs.secret, accountId: account.id, destinationId: dest.id };
}

interface OldOverlay {
  data: string;
  config: string;
  chatKey: string;
  pairedId: string;
  secondId: string;
}

/** Regular CTD Overlay's /data and /config, made by Overlay's own code: two overlays, a paired Relay connection and a second one. */
async function makeOldOverlay(root: string, pairingSecret: string): Promise<OldOverlay> {
  const data = path.join(root, 'data');
  const config = path.join(root, 'config');
  const { loadConfig } = await load('src/config.js');
  const { openData } = await load('src/app.js');
  const cfg = loadConfig({ argv: [], env: { SKP_DATA_DIR: data, SKP_CONFIG_DIR: config } });
  const d = openData(cfg, { log: await quietOverlayLog(), templateDirs: [TEMPLATES] });
  try {
    const paired = d.connectors.create({ connector: 'ctd-multistream', name: 'Relay', enabled: true, config: { baseUrl: 'http://192.0.2.10:8080/api/v1' }, secrets: { token: pairingSecret } }, { who: { label: 'juan' } });
    const second = d.connectors.create(
      { connector: 'ctd-multistream', name: 'Relay (old box)', enabled: true, config: { baseUrl: 'http://192.0.2.11:8080/api/v1', profile: 'default' }, secrets: { token: `ctd_pat_${'x'.repeat(43)}` } },
      { who: { label: 'juan' } },
    );
    d.overlays.create({ slug: 'chat', template: { id: 'dev.skp.testbed', version: '1.0.0' }, settings: {}, connections: 'all' });
    d.overlays.create({ slug: 'takeover', template: { id: 'dev.skp.testbed', version: '1.0.0' }, settings: {}, connections: [`${paired.id}/default`] });
    return { data, config, chatKey: d.overlays.key('chat'), pairedId: paired.id, secondId: second.id };
  } finally {
    d.close();
  }
}

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-pro-import-'));
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

const mode = (p: string) => fs.statSync(p).mode & 0o777;
const quiet = { out: () => {} };

/** Every file under `root` (SQLite's -wal and -shm included): its hash, size, mode and modification time. */
function statTree(root: string): Record<string, string> {
  const hashes = hashTree(root);
  const out: Record<string, string> = {};
  for (const [rel, hash] of Object.entries(hashes)) {
    const st = fs.statSync(path.join(root, ...rel.split('/')));
    out[rel] = `${hash} ${st.size} ${(st.mode & 0o777).toString(8)} ${st.mtimeMs}`;
  }
  return out;
}

/** statTree and every directory (empty ones too) with its mode: a data directory, byte for byte. */
function snapshot(root: string): Record<string, string> {
  const out = statTree(root);
  const visit = (dir: string, rel: string): void => {
    for (const name of fs.readdirSync(dir)) {
      const st = fs.lstatSync(path.join(dir, name));
      if (!st.isDirectory()) continue;
      out[`${rel}${name}/`] = `dir ${(st.mode & 0o7777).toString(8)}`;
      visit(path.join(dir, name), `${rel}${name}/`);
    }
  };
  visit(root, '');
  return out;
}

/** An error as node:fs throws it. */
function fsError(code: string, call: string, target: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: injected by the test, ${call} '${target}'`), { code, syscall: call, path: target });
}

/**
 * Leaves `file` as a Relay 0.2.120 leaves it when stopped (it never closed app.db) or killed: a write
 * only in its -wal, with the -shm beside it. The files are taken while the connection is open, and
 * put back after it closed (closing would have checkpointed and removed them).
 */
function leaveWal(file: string, sql: string): void {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0');
  db.exec(sql);
  const kept = ['', '-wal', '-shm'].map((s) => [s, fs.readFileSync(file + s)] as const);
  db.close();
  for (const [s, bytes] of kept) fs.writeFileSync(file + s, bytes);
}

describe.skipIf(!hasOverlay)('relay-pro import', () => {
  it('a dry run says what it would copy, with sizes and counts, and changes nothing', async () => {
    const relay = await makeOldRelay(path.join(root, 'old-relay'));
    const overlay = await makeOldOverlay(path.join(root, 'old-overlay'), relay.pairingSecret);
    const before = [hashTree(relay.dir), hashTree(overlay.data), hashTree(overlay.config)];
    const target = path.join(root, 'new');

    const r = await runImport({ dataDir: target, relay: relay.dir, overlay: overlay.data, overlayConfig: overlay.config, dryRun: true, env: {}, overlayDir: OVERLAY, ...quiet });
    expect(r.dryRun).toBe(true);
    expect(fs.existsSync(target)).toBe(false);
    expect([hashTree(relay.dir), hashTree(overlay.data), hashTree(overlay.config)]).toEqual(before);

    const text = r.lines.join('\n');
    expect(text).toContain('DRY RUN');
    expect(text).toMatch(/users 1, profiles 2, destinations 1, platform accounts 1, API tokens 3, secrets \(keys, tokens, cookies\) \d+, connected apps 2/);
    expect(text).toMatch(/master\.key: copied \(0600\); it decrypts (\d+) of \1 secrets/);
    expect(text).toContain('app.db');
    expect(text).toContain('(SQLite database: copied with VACUUM INTO)');
    expect(text).toMatch(/tls\/ {2}2 files, /);
    expect(text).toContain('left out: blobs/tmp (unfinished uploads)');
    expect(text).toMatch(/overlays 2/);
    expect(text).toMatch(/connections 2/);
    expect(text).toContain('it decrypts 2 of 2 overlay keys');
    expect(text).toContain(`"Relay" (${overlay.pairedId}) becomes the built-in CTD Relay connection`);
    expect(text).toContain(`"Relay (old box)" (${overlay.secondId}) is turned off`);
    expect(text).toContain('API token "CTD Overlay"');
    expect(text).toContain('hub app "ctd-overlay" it registered is removed');
    expect(text).toContain('hub app "ctd-overlay-studio" (CTD Overlay) is left');
    expect(text).toMatch(/Total: \d+ files, /);
    // No secret value ever reaches the report.
    for (const secret of [relay.pairingSecret, relay.obsSecret, overlay.chatKey, 'test-stream-key-1', 'test-access-token-1']) expect(text).not.toContain(secret);

    // The command line says the same, and exits 0.
    const lines: string[] = [];
    const code = await importCommand(['--dry-run', '--relay', relay.dir, '--overlay', overlay.data, '--overlay-config', overlay.config, '--data-dir', target], { OVERLAY_DIR: OVERLAY }, (l) => lines.push(l));
    expect(code).toBe(0);
    expect(lines.join('\n')).toContain('Dry run: nothing was changed.');
    expect(fs.existsSync(target)).toBe(false);
  });

  it('imports both halves: the old directories are untouched, the keys come along and every secret still decrypts', { timeout: 30_000 }, async () => {
    const relay = await makeOldRelay(path.join(root, 'old-relay'));
    const overlay = await makeOldOverlay(path.join(root, 'old-overlay'), relay.pairingSecret);
    const before = [hashTree(relay.dir), hashTree(overlay.data), hashTree(overlay.config)];
    const target = path.join(root, 'new');

    const r = await runImport({ dataDir: target, relay: relay.dir, overlay: overlay.data, overlayConfig: overlay.config, env: {}, overlayDir: OVERLAY, ...quiet });
    expect([hashTree(relay.dir), hashTree(overlay.data), hashTree(overlay.config)]).toEqual(before);
    expect(r.backup).toBeNull();

    // The layout, and the modes each half uses.
    expect(fs.readdirSync(target).sort()).toEqual(['app.db', 'blobs', 'master.key', 'overlay', 'overlay-config', 'tls']);
    expect(mode(path.join(target, 'master.key'))).toBe(0o600);
    expect(mode(path.join(target, 'tls', 'self-signed.key'))).toBe(0o600);
    expect(mode(path.join(target, 'overlay'))).toBe(0o700);
    expect(mode(path.join(target, 'overlay-config'))).toBe(0o700);
    expect(mode(path.join(target, 'overlay-config', 'master.key'))).toBe(0o600);
    expect(fs.existsSync(path.join(target, 'blobs', 'tmp'))).toBe(false);
    expect(fs.readFileSync(path.join(target, 'master.key'))).toEqual(fs.readFileSync(path.join(relay.dir, 'master.key')));
    expect(fs.existsSync(path.join(target, 'overlay', 'skp.lock'))).toBe(false);

    // Relay's database, opened as Relay Pro opens it: users, profiles, the keys decrypt.
    const db = openDatabase(path.join(target, 'app.db'));
    try {
      const repos = createRepos(db, createSecretBox(loadMasterKey({ masterKey: null, dataDir: target })));
      const juan = repos.users.getByUsername('juan')!;
      expect(await verifyPassword(PASSWORD, juan.passwordHash)).toBe(true);
      expect(repos.profiles.list().map((p) => p.name).sort()).toEqual(['Main', 'Miami']);
      expect(await repos.secrets.scoped(`account:${relay.accountId}`).get('accessToken')).toBe('test-access-token-1');
      expect(await repos.secrets.scoped(`destination:${relay.destinationId}`).get('streamKey')).toBe('test-stream-key-1');
      expect(repos.apiTokens.verify(relay.obsSecret)?.name).toBe('CTD OBS plugin');
      // The old link: regular Overlay's pairing revoked and its app gone; another Overlay's left.
      expect(repos.apiTokens.verify(relay.pairingSecret)).toBeNull();
      expect(repos.connectedApps.list().map((a) => a.id)).toEqual(['ctd-overlay-studio']);
      expect(repos.audit.list({ limit: 10 }).find((e) => e.action === 'api_token.revoke')).toMatchObject({ username: 'relay-pro import' });
    } finally {
      db.close();
    }

    // Overlay's store: the paired connection is the built-in one now, the other is off, overlays keep their keys.
    const { openStore } = await load('src/store/index.js');
    const { createSecrets, loadMasterKey: overlayKey } = await load('src/secrets.js');
    const store = openStore({ dataDir: path.join(target, 'overlay'), backend: 'sqlite', log: await quietOverlayLog() });
    try {
      const paired = store.get('connections', overlay.pairedId).data;
      expect(paired).toMatchObject({ source: 'relay-pro', name: 'Relay', enabled: true, secretFields: [] });
      expect(paired.secrets).toBeUndefined();
      expect(store.get('connections', overlay.secondId).data.enabled).toBe(false);
      const secrets = createSecrets(overlayKey({ configDir: path.join(target, 'overlay-config') }, { create: false }));
      const chat = store.list('overlays', { limit: 10 }).find((d: Loose) => d.data.slug === 'chat');
      expect(secrets.decrypt(chat.data.key, chat.id)).toBe(overlay.chatKey);
    } finally {
      store.close();
    }
  });

  it('refuses a data directory that holds data; --force keeps a timestamped backup of it', { timeout: 30_000 }, async () => {
    const relay = await makeOldRelay(path.join(root, 'old-relay'));
    const target = path.join(root, 'new');
    fs.mkdirSync(path.join(target, 'lost+found'), { recursive: true });
    fs.writeFileSync(path.join(target, 'app.db'), 'what Relay Pro had');
    fs.writeFileSync(path.join(target, 'notes.txt'), 'mine');

    await expect(runImport({ dataDir: target, relay: relay.dir, env: {}, ...quiet })).rejects.toThrow(/already holds data \(app\.db, notes\.txt\).*--force/);
    expect(fs.readFileSync(path.join(target, 'app.db'), 'utf8')).toBe('what Relay Pro had');
    expect(fs.readdirSync(target).sort()).toEqual(['app.db', 'lost+found', 'notes.txt']);

    // The command line: refused, exit 1, nothing changed.
    const lines: string[] = [];
    expect(await importCommand(['--relay', relay.dir], { DATA_DIR: target }, (l) => lines.push(l))).toBe(1);
    expect(lines.join('\n')).toMatch(/^Refused: .*already holds data/m);

    const r = await runImport({ dataDir: target, relay: relay.dir, force: true, env: {}, now: () => new Date('2026-12-10T21:30:00.000Z'), ...quiet });
    expect(r.backup).toBe(path.join(target, 'pre-import-2026-12-10T21-30-00Z'));
    expect(fs.readFileSync(path.join(r.backup!, 'app.db'), 'utf8')).toBe('what Relay Pro had');
    expect(fs.readFileSync(path.join(r.backup!, 'notes.txt'), 'utf8')).toBe('mine');
    expect(mode(r.backup!)).toBe(0o700);
    expect(fs.readdirSync(target).sort()).toEqual(['app.db', 'blobs', 'lost+found', 'master.key', 'pre-import-2026-12-10T21-30-00Z', 'tls']);
    const db = new DatabaseSync(path.join(target, 'app.db'), { readOnly: true });
    expect(db.prepare('SELECT COUNT(*) AS n FROM users').get()).toEqual({ n: 1 });
    db.close();
  });

  it('Overlay\'s directories too: lost+found at their top is left out, and a file it may not read is refused by name', { timeout: 30_000 }, async () => {
    const overlay = await makeOldOverlay(path.join(root, 'old-overlay'), `ctd_pat_${'z'.repeat(43)}`);
    for (const dir of [overlay.data, overlay.config]) {
      fs.mkdirSync(path.join(dir, 'lost+found'));
      fs.writeFileSync(path.join(dir, 'lost+found', '#9'), 'a recovered fragment');
    }
    const target = path.join(root, 'new');
    const r = await runImport({ dataDir: target, overlay: overlay.data, overlayConfig: overlay.config, env: {}, overlayDir: OVERLAY, ...quiet });
    expect(r.lines.filter((l) => l.includes('left out: lost+found (the filesystem\'s own folder, not app data)'))).toHaveLength(2);
    expect(fs.readdirSync(target).sort()).toEqual(['overlay', 'overlay-config']);
    expect(fs.existsSync(path.join(target, 'overlay', 'lost+found'))).toBe(false);
    expect(fs.existsSync(path.join(target, 'overlay-config', 'lost+found'))).toBe(false);

    const open = fs.openSync.bind(fs) as (...args: unknown[]) => number;
    for (const denied of [path.join(overlay.data, 'skp.db'), path.join(overlay.config, 'master.key')]) {
      vi.spyOn(fs, 'openSync').mockImplementation(((p: unknown, ...rest: unknown[]) => {
        if (String(p) === denied) throw fsError('EACCES', 'open', denied);
        return open(p, ...rest);
      }) as Loose);
      const other = path.join(root, 'other');
      await expect(runImport({ dataDir: other, overlay: overlay.data, overlayConfig: overlay.config, env: {}, overlayDir: OVERLAY, ...quiet })).rejects.toThrow(
        `The import can't read the file ${denied} (permission denied)`,
      );
      vi.restoreAllMocks();
      expect(fs.existsSync(other)).toBe(false);
    }
  });

  it('refuses a Relay or Overlay whose schema is newer than this build knows', { timeout: 30_000 }, async () => {
    const relay = await makeOldRelay(path.join(root, 'old-relay'));
    const db = new DatabaseSync(path.join(relay.dir, 'app.db'));
    db.exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`);
    db.close();
    await expect(runImport({ dataDir: path.join(root, 'new'), relay: relay.dir, dryRun: true, env: {}, ...quiet })).rejects.toThrow(
      new RegExp(`newer than this Relay Pro knows: its schema is at version ${MIGRATIONS.length + 1}, this build knows up to ${MIGRATIONS.length}`),
    );

    const overlay = await makeOldOverlay(path.join(root, 'old-overlay'), 'ctd_pat_' + 'y'.repeat(43));
    const { openStore } = await load('src/store/index.js');
    const { migrations } = await load('src/store/migrations.js');
    const store = openStore({ dataDir: overlay.data, backend: 'sqlite', log: await quietOverlayLog() });
    store.transaction((tx: Loose) => tx.setMeta('schemaVersion', migrations.length + 1));
    store.close();
    await expect(runImport({ dataDir: path.join(root, 'new'), overlay: overlay.data, overlayConfig: overlay.config, env: {}, overlayDir: OVERLAY, ...quiet })).rejects.toThrow(
      new RegExp(`schema version ${migrations.length + 1}; this Relay Pro's Overlay knows up to ${migrations.length}`),
    );
    expect(fs.existsSync(path.join(root, 'new'))).toBe(false);
  });

  it('a -wal left by a stopped Relay (0.2.120 and older): replayed in a copy; the dry run and the import change nothing in the old directories', { timeout: 30_000 }, async () => {
    const relay = await makeOldRelay(path.join(root, 'old-relay'));
    const overlay = await makeOldOverlay(path.join(root, 'old-overlay'), relay.pairingSecret);
    const dbFile = path.join(relay.dir, 'app.db');
    leaveWal(dbFile, "INSERT INTO settings (key, value) VALUES ('test.in-wal', '\"only in the WAL\"')");
    expect(fs.statSync(`${dbFile}-wal`).size).toBeGreaterThan(0);
    expect(fs.existsSync(`${dbFile}-shm`)).toBe(true);
    const dirs = [relay.dir, overlay.data, overlay.config];
    const before = dirs.map(statTree);
    const target = path.join(root, 'new');

    // The dry run: says what it found, reads the replayed copy (the counts), writes nothing anywhere.
    const dry = await runImport({ dataDir: target, relay: relay.dir, overlay: overlay.data, overlayConfig: overlay.config, dryRun: true, env: {}, overlayDir: OVERLAY, ...quiet });
    expect(dirs.map(statTree)).toEqual(before);
    expect(fs.existsSync(target)).toBe(false);
    const text = dry.lines.join('\n');
    expect(text).toContain('app.db: a -wal is beside it, left by an app that is stopped');
    expect(text).toContain('the old directory isn\'t touched');
    expect(text).toMatch(/users 1, profiles 2/);

    // The import: the same, and the copy holds what was only in the WAL.
    await runImport({ dataDir: target, relay: relay.dir, overlay: overlay.data, overlayConfig: overlay.config, env: {}, overlayDir: OVERLAY, ...quiet });
    expect(dirs.map(statTree)).toEqual(before);
    expect(fs.readdirSync(target).sort()).toEqual(['app.db', 'blobs', 'master.key', 'overlay', 'overlay-config', 'tls']);
    const copy = new DatabaseSync(path.join(target, 'app.db'), { readOnly: true });
    try {
      expect(copy.prepare("SELECT value FROM settings WHERE key = 'test.in-wal'").get()).toEqual({ value: '"only in the WAL"' });
      expect(copy.prepare('PRAGMA quick_check').get()).toEqual({ quick_check: 'ok' });
    } finally {
      copy.close();
    }
  });

  it('--live reads a running app\'s database through SQLite\'s locking; a wrong or missing key is refused', { timeout: 30_000 }, async () => {
    const relay = await makeOldRelay(path.join(root, 'old-relay'));
    const target = path.join(root, 'new');
    // Relay still running: its database open, with writes in the WAL.
    const running = new DatabaseSync(path.join(relay.dir, 'app.db'));
    running.exec("PRAGMA journal_mode = WAL; INSERT INTO settings (key, value) VALUES ('test.running', '1')");
    try {
      await runImport({ dataDir: target, relay: relay.dir, live: true, env: {}, ...quiet });
      const copy = new DatabaseSync(path.join(target, 'app.db'), { readOnly: true });
      expect(copy.prepare("SELECT value FROM settings WHERE key = 'test.running'").get()).toEqual({ value: '1' });
      copy.close();
    } finally {
      running.close();
    }

    // Another key: refused. No key: refused (the secrets would be lost).
    await expect(runImport({ dataDir: path.join(root, 'other'), relay: relay.dir, env: { MASTER_KEY: 'a'.repeat(64) }, ...quiet })).rejects.toThrow(/decrypts none of the/);
    fs.renameSync(path.join(relay.dir, 'master.key'), path.join(root, 'kept.key'));
    await expect(runImport({ dataDir: path.join(root, 'other'), relay: relay.dir, env: {}, ...quiet })).rejects.toThrow(ImportError);
    await expect(runImport({ dataDir: path.join(root, 'other'), relay: relay.dir, env: {}, ...quiet })).rejects.toThrow(/no master\.key in/);
    // The key from MASTER_KEY instead: accepted, and said.
    const hex = fs.readFileSync(path.join(root, 'kept.key')).toString('hex');
    const r = await runImport({ dataDir: path.join(root, 'other'), relay: relay.dir, env: { MASTER_KEY: hex }, ...quiet });
    expect(r.lines.join('\n')).toContain('keep the same MASTER_KEY set on Relay Pro');
  });

  it('then Relay Pro runs on it: the built-in link wins, and an overlay URL with its key still answers', { timeout: 60_000 }, async () => {
    const relay = await makeOldRelay(path.join(root, 'old-relay'));
    const overlay = await makeOldOverlay(path.join(root, 'old-overlay'), relay.pairingSecret);
    const target = path.join(root, 'new');
    await runImport({ dataDir: target, relay: relay.dir, overlay: overlay.data, overlayConfig: overlay.config, env: {}, overlayDir: OVERLAY, ...quiet });

    // Relay, on the imported database and key (migrations run as at any start).
    const db = openDatabase(path.join(target, 'app.db'));
    let t: TestApi | null = null;
    let link: Awaited<ReturnType<typeof startInternalLink>> | null = null;
    let platform: Loose = null;
    try {
      t = await createTestApi({ database: { db, secretBox: createSecretBox(loadMasterKey({ masterKey: null, dataDir: target })) } });
      link = await startInternalLink({ repos: t.repos, config: { dataDir: target }, log: silentLog }, t.app, { port: 0 });

      // Overlay, as the Studio starts it (studio/config.ts): its data and key under DATA_DIR.
      const { loadConfig } = await load('src/config.js');
      const { startPlatform } = await load('src/app.js');
      const config = loadConfig({
        argv: ['--port', '0'],
        env: { SKP_DATA_DIR: path.join(target, 'overlay'), SKP_CONFIG_DIR: path.join(target, 'overlay-config'), SKP_EXPOSURE: 'lan', SKP_HOST: '127.0.0.1', SKP_HOSTS: '192.0.2.50:4850', ...internalLinkEnv() },
      });
      platform = await startPlatform(config, { log: await quietOverlayLog(), templateDirs: [TEMPLATES] });

      // One link: the old paired connection, now built in, connected with Relay Pro's token.
      const relayConnections = () => (platform.connectors.list() as Loose[]).filter((c) => c.connector === 'ctd-multistream');
      const builtIn = () => relayConnections().find((c) => c.builtIn === true);
      const until = async (fn: () => boolean, what: string) => {
        const end = Date.now() + 20_000;
        while (!fn()) {
          if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
          await new Promise((r) => setTimeout(r, 50));
        }
      };
      await until(() => ['connected', 'degraded'].includes(builtIn()?.health?.status), 'the built-in connection');
      expect(builtIn()).toMatchObject({ id: overlay.pairedId, name: 'Relay' });
      expect(relayConnections().filter((c) => c.enabled !== false).map((c) => c.id)).toEqual([overlay.pairedId]);

      // Relay's hub: "ctd-overlay" is the built-in token's.
      await until(() => (t!.services.apps.get('ctd-overlay')?.resources.length ?? 0) > 0, 'the overlays in the hub');
      const builtinToken = t.repos.apiTokens.list().find((x) => x.name === INTERNAL_TOKEN_NAME);
      expect(t.services.apps.get('ctd-overlay')?.tokenId).toBe(builtinToken?.id);

      // The overlay URL OBS has: the same slug and key answer.
      const page = await fetch(`${platform.url}/o/chat?key=${encodeURIComponent(overlay.chatKey)}`);
      expect(page.status).toBe(200);
      const wrong = await fetch(`${platform.url}/o/chat?key=skp_ovl_${'A'.repeat(32)}`);
      expect(wrong.status).toBe(401);
    } finally {
      await platform?.stop();
      await link?.close();
      if (t) await t.close();
      else db.close();
    }
  });
});

/** What a Relay Pro data directory held before `import --force`: files, a folder with files, an empty lost+found. */
function seedTarget(target: string): void {
  fs.mkdirSync(path.join(target, 'lost+found'), { recursive: true });
  fs.writeFileSync(path.join(target, 'app.db'), 'what Relay Pro had');
  fs.writeFileSync(path.join(target, 'master.key'), 'the key it had', { mode: 0o600 });
  fs.writeFileSync(path.join(target, 'notes.txt'), 'mine');
  fs.mkdirSync(path.join(target, 'overlay', 'media'), { recursive: true });
  fs.writeFileSync(path.join(target, 'overlay', 'media', 'logo.png'), 'a picture');
  fs.mkdirSync(path.join(target, 'overlay', 'empty'), { mode: 0o750 });
}
/** seedTarget's entries (lost+found doesn't count), and what importing makeOldRelay's directory stages: both in the order they are moved. */
const HELD = ['app.db', 'master.key', 'notes.txt', 'overlay'];
const STAGED = ['app.db', 'blobs', 'master.key', 'tls'];

type Move = (from: string, to: string) => boolean;
/** The rename of DATA_DIR's `name` into the backup folder. */
const toBackup = (name: string): Move => (from, to) => path.basename(to) === name && path.basename(path.dirname(to)).startsWith('pre-import-') && path.dirname(from) === path.dirname(path.dirname(to));
/** The rename of the staged `name` into DATA_DIR. */
const intoPlace = (name: string): Move => (from, to) => path.basename(to) === name && path.basename(path.dirname(from)).startsWith('.relay-pro-import-') && path.dirname(to) === path.dirname(path.dirname(from));

/**
 * Makes fs.renameSync fail as a filesystem would (EXDEV: nothing moved): the first rename that
 * `first` matches, and after that one every rename `later` matches (the moves back).
 */
function failRenames(first: Move, later: Move = () => false): { failed: () => number } {
  const real = fs.renameSync.bind(fs);
  let failed = 0;
  vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    if (failed === 0 ? first(String(from), String(to)) : later(String(from), String(to))) {
      failed++;
      throw fsError('EXDEV', 'rename', `${String(from)}' -> '${String(to)}`);
    }
    real(from, to);
  });
  return { failed: () => failed };
}

describe('relay-pro import: into place, all or nothing', () => {
  it('a rename that fails part way (any entry, to the backup or into place) is taken back: the data directory is byte for byte as it was', { timeout: 60_000 }, async () => {
    const relay = await makeOldRelay(path.join(root, 'old-relay'));
    const old = hashTree(relay.dir);
    const target = path.join(root, 'new');
    seedTarget(target);
    const before = snapshot(target);
    expect(Object.keys(before).filter((k) => !k.includes('/') || k.endsWith('/')).length).toBeGreaterThan(HELD.length);

    const points: [string, Move][] = [...HELD.map((n) => [`${n} to the backup`, toBackup(n)] as [string, Move]), ...STAGED.map((n) => [`${n} into place`, intoPlace(n)] as [string, Move])];
    for (const [what, move] of points) {
      const injected = failRenames(move);
      const err: unknown = await runImport({ dataDir: target, relay: relay.dir, force: true, env: {}, ...quiet }).then(
        () => null,
        (e: unknown) => e,
      );
      vi.restoreAllMocks();
      expect(injected.failed(), what).toBe(1);
      expect(err, what).toBeInstanceOf(Error);
      expect((err as Error).message, what).toMatch(/^EXDEV: /);
      expect(err, what).not.toBeInstanceOf(HalfMovedError);
      expect(snapshot(target), what).toEqual(before);
    }

    // The command line says the data directory is as it was, and it is.
    const injected = failRenames(intoPlace('master.key'));
    const lines: string[] = [];
    expect(await importCommand(['--force', '--relay', relay.dir, '--data-dir', target], {}, (l) => lines.push(l))).toBe(1);
    vi.restoreAllMocks();
    expect(injected.failed()).toBe(1);
    expect(lines.join('\n')).toMatch(/^The import failed: EXDEV: /m);
    expect(lines.join('\n')).toContain('Relay Pro\'s data directory is as it was');
    expect(snapshot(target)).toEqual(before);
    expect(hashTree(relay.dir)).toEqual(old);

    // Nothing injected: the same import goes through (the entries above are the ones it moves).
    const r = await runImport({ dataDir: target, relay: relay.dir, force: true, env: {}, ...quiet });
    expect(fs.readdirSync(r.backup!).sort()).toEqual(HELD);
    expect(fs.readdirSync(target).sort()).toEqual([...STAGED, 'lost+found', path.basename(r.backup!)].sort());
    expect(fs.readdirSync(target).some((n) => n.startsWith('.relay-pro-import-'))).toBe(false);
  });

  it('without --force too: an empty data directory (or one with only lost+found, or none yet) is as it was after a failed move', { timeout: 30_000 }, async () => {
    const relay = await makeOldRelay(path.join(root, 'old-relay'));
    const target = path.join(root, 'new');
    for (const name of STAGED) {
      // No data directory yet: it is not left behind.
      failRenames(intoPlace(name));
      await expect(runImport({ dataDir: target, relay: relay.dir, env: {}, ...quiet })).rejects.toThrow(/^EXDEV: /);
      vi.restoreAllMocks();
      expect(fs.existsSync(target), name).toBe(false);
    }
    fs.mkdirSync(path.join(target, 'lost+found'), { recursive: true });
    // Compared with what it was, not with a fixed mode: a new folder's mode is the machine's umask.
    const before = snapshot(target);
    expect(Object.keys(before)).toEqual(['lost+found/']);
    failRenames(intoPlace('tls'));
    await expect(runImport({ dataDir: target, relay: relay.dir, env: {}, ...quiet })).rejects.toThrow(/^EXDEV: /);
    vi.restoreAllMocks();
    expect(snapshot(target)).toEqual(before);
  });

  it('when moving back fails too, the error says where the data is, and the command never says nothing changed', { timeout: 60_000 }, async () => {
    const relay = await makeOldRelay(path.join(root, 'old-relay'));
    const run = async (target: string, first: Move, later: Move): Promise<{ err: HalfMovedError; backup: string }> => {
      seedTarget(target);
      failRenames(first, later);
      const err: unknown = await runImport({ dataDir: target, relay: relay.dir, force: true, env: {}, now: () => new Date('2026-12-10T21:30:00.000Z'), ...quiet }).then(
        () => null,
        (e: unknown) => e,
      );
      vi.restoreAllMocks();
      expect(err).toBeInstanceOf(HalfMovedError);
      expect(err).not.toBeInstanceOf(ImportError);
      const backup = path.join(target, 'pre-import-2026-12-10T21-30-00Z');
      expect((err as HalfMovedError).backup).toBe(backup);
      expect((err as HalfMovedError).message).toContain(`${target} is NOT as it was`);
      expect((err as HalfMovedError).message).not.toMatch(/[Nn]othing (was|is) changed|is as it was/);
      // The staging directory (the rest of the unfinished import) is gone either way.
      expect(fs.readdirSync(target).some((n) => n.startsWith('.relay-pro-import-'))).toBe(false);
      return { err: err as HalfMovedError, backup };
    };

    // The second staged entry fails, and then nothing can be moved back: what the directory held is in the backup folder.
    const a = path.join(root, 'a');
    const one = await run(a, intoPlace('blobs'), () => true);
    expect(one.err.inBackup).toEqual(HELD);
    expect(one.err.fromImport).toEqual(['app.db']);
    expect(one.err.message).toContain(`in the backup folder ${one.backup} now: ${HELD.join(', ')}`);
    expect(one.err.message).toContain(`remove app.db (the import's) from ${a}, then move everything in ${one.backup} back into ${a}`);
    expect(fs.readdirSync(one.backup).sort()).toEqual(HELD);
    expect(fs.readFileSync(path.join(one.backup, 'app.db'), 'utf8')).toBe('what Relay Pro had');
    expect(fs.readFileSync(path.join(one.backup, 'overlay', 'media', 'logo.png'), 'utf8')).toBe('a picture');
    expect(fs.readdirSync(a).sort()).toEqual(['app.db', 'lost+found', path.basename(one.backup)]);

    // The third entry fails on its way to the backup, and the two before it can't be moved back.
    const b = path.join(root, 'b');
    const two = await run(b, toBackup('notes.txt'), () => true);
    expect(two.err.inBackup).toEqual(['app.db', 'master.key']);
    expect(two.err.fromImport).toEqual([]);
    expect(two.err.message).toContain(`in the backup folder ${two.backup} now: app.db, master.key`);
    expect(fs.readdirSync(two.backup).sort()).toEqual(['app.db', 'master.key']);
    expect(fs.readFileSync(path.join(two.backup, 'master.key'), 'utf8')).toBe('the key it had');
    expect(fs.readdirSync(b).sort()).toEqual(['lost+found', 'notes.txt', 'overlay', path.basename(two.backup)]);
    expect(fs.readFileSync(path.join(b, 'notes.txt'), 'utf8')).toBe('mine');

    // The last staged entry fails and only the import's app.db can't be taken out again: everything else goes
    // back, and the old app.db stays in the backup folder (it is never renamed over the import's).
    const c = path.join(root, 'c');
    const three = await run(c, intoPlace('tls'), (from) => from === path.join(c, 'app.db'));
    expect(three.err.inBackup).toEqual(['app.db']);
    expect(three.err.fromImport).toEqual(['app.db']);
    expect(fs.readdirSync(three.backup)).toEqual(['app.db']);
    expect(fs.readFileSync(path.join(three.backup, 'app.db'), 'utf8')).toBe('what Relay Pro had');
    expect(fs.readFileSync(path.join(c, 'app.db')).subarray(0, 15).toString('latin1')).toBe('SQLite format 3');
    expect(fs.readdirSync(c).sort()).toEqual(['app.db', 'lost+found', 'master.key', 'notes.txt', 'overlay', path.basename(three.backup)]);
    expect(fs.readFileSync(path.join(c, 'master.key'), 'utf8')).toBe('the key it had');

    // Only an import's entry is stuck, under a name the directory didn't hold: what it held is all back, the backup folder gone.
    const d = path.join(root, 'd');
    const four = await run(d, intoPlace('tls'), (from) => from === path.join(d, 'blobs'));
    expect(four.err.inBackup).toEqual([]);
    expect(four.err.fromImport).toEqual(['blobs']);
    expect(four.err.message).toContain('what it held before is back in place');
    expect(fs.existsSync(four.backup)).toBe(false);
    expect(fs.readdirSync(d).sort()).toEqual([...HELD, 'blobs', 'lost+found'].sort());
    expect(fs.readFileSync(path.join(d, 'app.db'), 'utf8')).toBe('what Relay Pro had');

    // The command line: where the data is, and never "nothing was changed" or "as it was".
    const e = path.join(root, 'e');
    seedTarget(e);
    failRenames(intoPlace('blobs'), () => true);
    const lines: string[] = [];
    expect(await importCommand(['--force', '--relay', relay.dir, '--data-dir', e], {}, (l) => lines.push(l))).toBe(1);
    vi.restoreAllMocks();
    const text = lines.join('\n');
    const backup = path.join(e, fs.readdirSync(e).find((n) => n.startsWith('pre-import-'))!);
    expect(fs.readdirSync(backup).sort()).toEqual(HELD);
    expect(text).toMatch(/^The import failed: Moving the import into place failed \(EXDEV: /m);
    expect(text).toContain(`in the backup folder ${backup} now: ${HELD.join(', ')}`);
    expect(text).toContain('was changed and could not be put back');
    expect(text).not.toMatch(/Nothing was changed|nothing was changed|is as it was|Refused/);
  });
});

describe('relay-pro import: what it may not read', () => {
  /** Makes reading `denied` (a directory's listing, or a file) fail with EACCES, as for a user without the permission. */
  function deny(denied: string): { tried: () => number } {
    const readdir = fs.readdirSync.bind(fs) as (...args: unknown[]) => unknown;
    const open = fs.openSync.bind(fs) as (...args: unknown[]) => number;
    let tried = 0;
    vi.spyOn(fs, 'readdirSync').mockImplementation(((p: unknown, ...rest: unknown[]) => {
      if (String(p) === denied) {
        tried++;
        throw fsError('EACCES', 'scandir', denied);
      }
      return readdir(p, ...rest);
    }) as Loose);
    vi.spyOn(fs, 'openSync').mockImplementation(((p: unknown, ...rest: unknown[]) => {
      if (String(p) === denied) {
        tried++;
        throw fsError('EACCES', 'open', denied);
      }
      return open(p, ...rest);
    }) as Loose);
    return { tried: () => tried };
  }
  const who = typeof process.geteuid === 'function' ? `user ${process.geteuid()}` : 'user ';
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;

  it('lost+found at the top of an old directory is left out, said, and never read', { timeout: 30_000 }, async () => {
    const relay = await makeOldRelay(path.join(root, 'old-relay'));
    // As ext4 makes it at the root of a volume: root's, 0700. Reading it fails for the import's user.
    const lostFound = path.join(relay.dir, 'lost+found');
    fs.mkdirSync(lostFound);
    fs.writeFileSync(path.join(lostFound, '#1234'), 'a recovered fragment');
    fs.chmodSync(lostFound, 0o000);
    try {
      const denied = deny(lostFound);
      const target = path.join(root, 'new');
      fs.mkdirSync(path.join(target, 'lost+found'), { recursive: true });
      fs.writeFileSync(path.join(target, 'lost+found', '#77'), 'the new volume\'s own');

      const dry = await runImport({ dataDir: target, relay: relay.dir, dryRun: true, env: {}, ...quiet });
      expect(dry.lines.join('\n')).toContain('left out: lost+found (the filesystem\'s own folder, not app data)');
      expect(dry.relay!.tree.entries.some((e) => e.rel.startsWith('lost+found'))).toBe(false);

      await runImport({ dataDir: target, relay: relay.dir, env: {}, ...quiet });
      expect(denied.tried()).toBe(0);
      expect(fs.readdirSync(target).sort()).toEqual(['app.db', 'blobs', 'lost+found', 'master.key', 'tls']);
      expect(fs.readdirSync(path.join(target, 'lost+found'))).toEqual(['#77']);
    } finally {
      fs.chmodSync(lostFound, 0o700);
    }
  });

  it('only at the top: a lost+found deeper down is data like any other', () => {
    const dir = path.join(root, 'old');
    fs.mkdirSync(path.join(dir, 'lost+found'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'media', 'lost+found'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'media', 'lost+found', 'clip.mp4'), 'a clip');
    const tree = walkTree(dir);
    expect(tree.skipped).toEqual([{ rel: 'lost+found', why: 'the filesystem\'s own folder, not app data' }]);
    expect(tree.entries.map((e) => e.rel)).toEqual(['media', 'media/lost+found', 'media/lost+found/clip.mp4']);
  });

  it('any other directory or file it may not read is refused by name, with the user it runs as and what to do (permission denied injected)', { timeout: 30_000 }, async () => {
    const relay = await makeOldRelay(path.join(root, 'old-relay'));
    const old = hashTree(relay.dir);
    const target = path.join(root, 'new');
    const cases: ['directory' | 'file', string][] = [
      ['directory', path.join(relay.dir, 'blobs', 'ab')],
      ['directory', relay.dir],
      ['file', path.join(relay.dir, 'tls', 'self-signed.key')],
      ['file', path.join(relay.dir, 'app.db')],
    ];
    for (const [what, denied] of cases) {
      for (const dryRun of [true, false]) {
        const injected = deny(denied);
        const err: unknown = await runImport({ dataDir: target, relay: relay.dir, dryRun, env: {}, ...quiet }).then(
          () => null,
          (e: unknown) => e,
        );
        vi.restoreAllMocks();
        expect(injected.tried(), denied).toBeGreaterThan(0);
        expect(err, denied).toBeInstanceOf(ImportError);
        const message = (err as Error).message;
        expect(message).toContain(`can't read the ${what} ${denied} (permission denied)`);
        expect(message).toContain(`it runs as ${who}`);
        expect(message).toMatch(/Give user \S+ .*read access to it .*or run the import as root \(Docker: -u 0:0\)/);
        expect(message).not.toContain('EACCES');
        expect(fs.existsSync(target), denied).toBe(false);
      }
    }

    // The command line: refused (exit 1), nothing changed.
    deny(path.join(relay.dir, 'blobs', 'ab'));
    const lines: string[] = [];
    expect(await importCommand(['--relay', relay.dir, '--data-dir', target], {}, (l) => lines.push(l))).toBe(1);
    vi.restoreAllMocks();
    expect(lines.join('\n')).toMatch(/^Refused: The import can't read the directory .*blobs.ab \(permission denied\)/m);
    expect(lines.at(-1)).toBe('Nothing was changed.');
    expect(fs.existsSync(target)).toBe(false);
    expect(hashTree(relay.dir)).toEqual(old);

    // An old directory that can't be entered at all (accessSync) is refused the same way.
    vi.spyOn(fs, 'accessSync').mockImplementation((p) => {
      if (String(p) === relay.dir) throw fsError('EACCES', 'access', relay.dir);
    });
    await expect(runImport({ dataDir: target, relay: relay.dir, dryRun: true, env: {}, ...quiet })).rejects.toThrow(`can't read the directory ${relay.dir} (permission denied)`);
    vi.restoreAllMocks();

    // Another failure of the filesystem is not called a permission problem.
    vi.spyOn(fs, 'readdirSync').mockImplementation(() => {
      throw fsError('EIO', 'scandir', relay.dir);
    });
    expect(() => walkTree(relay.dir)).toThrow(/^EIO: /);
  });

  it('Overlay\'s master key outside its config directory (masterKeyFile): one it may not read is refused by name, a readable one is imported', { timeout: 30_000 }, async () => {
    const overlay = await makeOldOverlay(path.join(root, 'old-overlay'), `ctd_pat_${'z'.repeat(43)}`);
    // As with a key mounted as a secret: config.json names it by its full path, outside /config.
    const keyFile = path.join(root, 'secrets', 'skp.key');
    fs.mkdirSync(path.dirname(keyFile));
    fs.renameSync(path.join(overlay.config, 'master.key'), keyFile);
    fs.writeFileSync(path.join(overlay.config, 'config.json'), JSON.stringify({ masterKeyFile: keyFile }));
    const before = hashTree(path.join(root, 'old-overlay'));
    const target = path.join(root, 'new');

    const read = fs.readFileSync.bind(fs) as (...args: unknown[]) => unknown;
    for (const code of ['EACCES', 'EPERM']) {
      for (const dryRun of [true, false]) {
        let tried = 0;
        vi.spyOn(fs, 'readFileSync').mockImplementation(((p: unknown, ...rest: unknown[]) => {
          if (String(p) === keyFile) {
            tried++;
            throw fsError(code, 'open', keyFile);
          }
          return read(p, ...rest);
        }) as Loose);
        const err: unknown = await runImport({ dataDir: target, overlay: overlay.data, overlayConfig: overlay.config, dryRun, env: {}, overlayDir: OVERLAY, ...quiet }).then(
          () => null,
          (e: unknown) => e,
        );
        vi.restoreAllMocks();
        expect(tried, code).toBeGreaterThan(0);
        expect(err, code).toBeInstanceOf(ImportError);
        const message = (err as Error).message;
        expect(message).toContain(`The import can't read the file ${keyFile} (permission denied): it runs as ${who}`);
        expect(message).toMatch(/Give user \S+ .*read access to it .*or run the import as root \(Docker: -u 0:0\)/);
        expect(message).not.toContain(code);
        expect(fs.existsSync(target)).toBe(false);
      }
    }

    // Another failure of the read is not called a permission problem.
    vi.spyOn(fs, 'readFileSync').mockImplementation(((p: unknown, ...rest: unknown[]) => {
      if (String(p) === keyFile) throw fsError('EIO', 'read', keyFile);
      return read(p, ...rest);
    }) as Loose);
    await expect(runImport({ dataDir: target, overlay: overlay.data, overlayConfig: overlay.config, dryRun: true, env: {}, overlayDir: OVERLAY, ...quiet })).rejects.toThrow(/^EIO: /);
    vi.restoreAllMocks();

    // Readable: imported, its key where Overlay looks by default.
    const r = await runImport({ dataDir: target, overlay: overlay.data, overlayConfig: overlay.config, env: {}, overlayDir: OVERLAY, ...quiet });
    expect(r.overlay!.keyFrom).toBe('masterKeyFile');
    expect(fs.readFileSync(path.join(target, 'overlay-config', 'master.key'), 'utf8').trim()).toBe(fs.readFileSync(keyFile, 'utf8').trim());
    expect(hashTree(path.join(root, 'old-overlay'))).toEqual(before);
  });

  // root reads everything whatever the mode says, so real modes prove nothing then; the test above covers the refusal by injection.
  it.skipIf(asRoot || process.platform === 'win32')('a directory or file with a mode this user may not read is refused by name (real modes)', { timeout: 30_000 }, async () => {
    const relay = await makeOldRelay(path.join(root, 'old-relay'));
    const target = path.join(root, 'new');
    const dir = path.join(relay.dir, 'blobs', 'ab');
    const file = path.join(relay.dir, 'tls', 'self-signed.crt');
    for (const [what, denied] of [['directory', dir], ['file', file]] as const) {
      const mode = fs.statSync(denied).mode & 0o777;
      fs.chmodSync(denied, 0o000);
      try {
        for (const dryRun of [true, false]) {
          const err: unknown = await runImport({ dataDir: target, relay: relay.dir, dryRun, env: {}, ...quiet }).then(
            () => null,
            (e: unknown) => e,
          );
          expect(err).toBeInstanceOf(ImportError);
          expect((err as Error).message).toContain(`can't read the ${what} ${denied} (permission denied): it runs as ${who}`);
          expect(fs.existsSync(target)).toBe(false);
        }
      } finally {
        fs.chmodSync(denied, mode);
      }
    }
    // Readable again: imported.
    await runImport({ dataDir: target, relay: relay.dir, env: {}, ...quiet });
    expect(fs.readdirSync(target).sort()).toEqual(['app.db', 'blobs', 'master.key', 'tls']);
  });
});
