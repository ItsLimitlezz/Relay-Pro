// Relay Max: the built-in connection between the CTD OBS child and Relay (obs-link.ts), on a
// Relay as main() builds it. What the real CTD OBS plugin expects of it, held here:
// - a built-in token, issued or reused at each start of the child, named and scoped as agreed,
//   bound to the app id `ctd-obs-server`, not revocable by mistake, valid on the internal link only;
// - its secret in $DATA_DIR/obs-config/relay-internal.token (0600), replaced by a rename;
// - three variables for the child: Relay's loopback address, the token's file, the profile;
// - both inputs of that profile marked as fed by CTD OBS (server) when it is switched on, never
//   under a show;
// - OFF MEANS INERT: with CTD OBS off none of it exists and nothing is written.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import type { AddressInfo } from 'node:net';
import { API_SCOPES, type ApiTokenInfo } from '../../../shared/types.js';
import { LOCAL_OBS_APP_ID, LOCAL_OBS_TOKEN_NAME, LOCAL_OBS_TOKEN_SETTING, mayRegisterLocalObs } from '../api/obs-local.js';
import { OBS_UPLINK_SUBPROTOCOL } from '../api/obs-uplink.js';
import { OBS_LOCAL_INPUTS_SETTING } from '../media/obs-local.js';
import { closeLinkRelays, linkRelay, type LinkRelay } from './obs-link-test-helpers.js';
import { createObsLink, OBS_LINK_SCOPES, OBS_MARKED_SETTING, OBS_PROFILE_SETTING, OBS_TOKEN_FILE, ObsLinkNotLoopbackError, obsRelayUrl } from './obs-link.js';
import { obsChildEnv } from './obs-config.js';
import { builtinTokenId } from './internal-link.js';
import { bindObs } from './obs.js';

afterEach(closeLinkRelays);

const tokenFile = (r: LinkRelay) => path.join(r.dir, 'obs-config', OBS_TOKEN_FILE);
const builtin = (r: LinkRelay): ApiTokenInfo | undefined => r.services.repos.apiTokens.list().find((t) => t.name === LOCAL_OBS_TOKEN_NAME);
const audits = (r: LinkRelay, action: string) => r.services.repos.audit.list({ limit: 50 }).filter((a) => a.action === action).map((a) => a.detail ?? '');
const marks = (r: LinkRelay) => r.services.repos.settings.get<Record<string, string[]> | null>(OBS_LOCAL_INPUTS_SETTING, null);
const mode = (file: string) => fs.statSync(file).mode & 0o777;
const registration = { name: 'Switcher', kind: 'ctd-obs-plugin', version: '1.0.0', capabilities: [], resources: [] };

describe('OFF MEANS INERT: with CTD OBS off there is no built-in connection', () => {
  it('no token row, no file, no directory, no mark, nothing in Settings → API, and nothing is written', async () => {
    const r = await linkRelay();
    const set = vi.spyOn(r.services.repos.settings, 'set');
    const del = vi.spyOn(r.services.repos.settings, 'delete');
    const before = r.services.repos.apiTokens.list().map((t) => t.id);
    await r.link.sync(); // as main() does before obs.start()
    expect(r.obs.status()).toMatchObject({ enabled: false, state: 'disabled' });
    expect(builtin(r)).toBeUndefined();
    expect(r.services.repos.apiTokens.list().map((t) => t.id)).toEqual(before);
    expect(r.link.tokenId()).toBeNull();
    expect(fs.existsSync(path.join(r.dir, 'obs-config'))).toBe(false);
    expect(marks(r)).toBeNull();
    expect(set).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
    expect(await r.services.repos.secrets.scoped('obs-local').get('secret')).toBeNull();
    const list = (await r.app.inject({ method: 'GET', url: '/api/tokens', headers: r.login('admin') })).json<{ tokens: (ApiTokenInfo & { builtIn?: boolean })[] }>();
    expect(list.tokens.filter((t) => t.name === LOCAL_OBS_TOKEN_NAME)).toEqual([]);
  });

  it('switched off: the token, its file and its hub entry are REMOVED, and the next switch-on starts clean', async () => {
    const r = await linkRelay();
    expect(await r.switchObs(true)).toBe(200);
    const env = r.childStarts();
    const first = builtin(r)!;
    const secret = r.secret();
    expect((await r.internal('PUT', `/apps/${LOCAL_OBS_APP_ID}`, secret, registration)).status).toBe(200);
    expect(r.services.apps.get(LOCAL_OBS_APP_ID)).not.toBeNull();
    expect(marks(r)).toEqual({ default: ['landscape', 'vertical'] });

    expect(await r.switchObs(false)).toBe(200);
    expect(builtin(r)).toBeUndefined();
    expect(r.services.repos.apiTokens.verify(secret)).toBeNull(); // the secret is worth nothing now
    expect(fs.existsSync(String(env.CTD_OBS_RELAY_TOKEN_FILE))).toBe(false);
    expect(r.services.repos.settings.get(LOCAL_OBS_TOKEN_SETTING, null)).toBeNull();
    expect(r.services.repos.settings.get(OBS_MARKED_SETTING, null)).toBeNull();
    expect(r.services.apps.get(LOCAL_OBS_APP_ID)).toBeNull();
    expect((await r.internal('GET', '/status', secret)).status).toBe(401);
    expect(audits(r, 'api_token.delete').some((d) => d.includes(LOCAL_OBS_TOKEN_NAME) && d.includes('switched off'))).toBe(true);
    // The marks an admin could have changed are left, and count for nothing while off.
    expect(marks(r)).toEqual({ default: ['landscape', 'vertical'] });
    expect(r.obsLocal.publishKey('default', 'landscape')).toBeNull();

    expect(await r.switchObs(true)).toBe(200);
    r.childStarts();
    expect(builtin(r)!.id).not.toBe(first.id);
    expect(r.secret()).not.toBe(secret);
  });

  it('a Relay that starts with CTD OBS off removes what an earlier run with it on left behind', async () => {
    const r = await linkRelay({ RELAY_PRO_OBS: '1' });
    r.childStarts();
    const secret = r.secret();
    vi.stubEnv('RELAY_PRO_OBS', '0'); // the next start of the container, without it
    // R1 reads the switch when it is made; a new service on the same data, as after a restart.
    const { createObs } = await import('./obs.js');
    bindObs(r.services, createObs({ config: r.services.config, log: r.services.log, settings: r.services.repos.settings }));
    await r.link.sync();
    expect(builtin(r)).toBeUndefined();
    expect(fs.existsSync(tokenFile(r))).toBe(false);
    expect(r.services.repos.apiTokens.verify(secret)).toBeNull();
  });
});

describe('the built-in token', () => {
  it('is issued when the child starts: its name, its scopes, every profile, its file 0600 in a 0700 directory', async () => {
    const r = await linkRelay({ RELAY_PRO_OBS: '1' });
    expect(builtin(r)).toBeUndefined(); // on, but nothing has started yet
    const env = r.childStarts();
    const token = builtin(r)!;
    expect(token).toMatchObject({ name: 'Relay Max video (built in)', profileId: null, createdBy: null });
    // What pairing gives the CTD OBS plugin (status, chat, ingest, the hub, OBS events, show profiles) plus its dock's live preview.
    expect([...token.scopes].sort()).toEqual(['apps:read', 'apps:write', 'chat:read', 'feeds:watch', 'ingest:read', 'obs:write', 'overlays:render', 'show:read', 'show:secrets', 'show:write', 'status:read']);
    expect([...OBS_LINK_SCOPES].sort()).toEqual([...token.scopes].sort());
    for (const required of ['status:read', 'feeds:watch', 'ingest:read', 'apps:read', 'apps:write', 'obs:write'] as const) expect(token.scopes).toContain(required);
    for (const never of ['obs:control', 'system:admin', 'reports:read'] as const) expect(token.scopes).not.toContain(never);
    expect(API_SCOPES.filter((s) => !token.scopes.includes(s)).sort()).toEqual(['obs:control', 'reports:read', 'studio:admin', 'studio:read', 'studio:write', 'system:admin']);

    const file = tokenFile(r);
    expect(env.CTD_OBS_RELAY_TOKEN_FILE).toBe(file);
    expect(path.isAbsolute(file)).toBe(true);
    expect(mode(file)).toBe(0o600);
    expect(mode(path.dirname(file))).toBe(0o700);
    const content = fs.readFileSync(file, 'utf8');
    expect(content).toMatch(/^ctd_pat_[A-Za-z0-9_-]+\n$/);
    expect(r.services.repos.apiTokens.verify(content.trim())?.id).toBe(token.id);
    expect(r.services.repos.settings.get(LOCAL_OBS_TOKEN_SETTING, null)).toEqual({ tokenId: token.id });
    expect(r.link.tokenId()).toBe(token.id);
    expect(fs.readdirSync(path.dirname(file))).toEqual([OBS_TOKEN_FILE]); // no temp file left beside it
    // Audited, never with the secret.
    const created = audits(r, 'api_token.create').find((d) => d.includes(LOCAL_OBS_TOKEN_NAME))!;
    expect(created).toContain(token.prefix);
    expect(JSON.stringify(r.services.repos.audit.list({ limit: 50 }))).not.toContain(content.trim());
  });

  it('is reused at the next start; a missing or foreign file gets a new token, the old row deleted, the file replaced by a rename', async () => {
    const r = await linkRelay({ RELAY_PRO_OBS: '1' });
    r.childStarts();
    const first = builtin(r)!;
    const secret = r.secret();
    r.childStarts();
    expect(builtin(r)!.id).toBe(first.id);
    expect(r.secret()).toBe(secret);
    expect(r.services.repos.apiTokens.list().filter((t) => t.name === LOCAL_OBS_TOKEN_NAME)).toHaveLength(1);

    // To rotate it: delete the file and restart CTD OBS.
    fs.rmSync(tokenFile(r));
    r.childStarts();
    const second = builtin(r)!;
    expect(second.id).not.toBe(first.id);
    expect(r.services.repos.apiTokens.verify(secret)).toBeNull();
    expect(r.services.repos.apiTokens.list().filter((t) => t.name === LOCAL_OBS_TOKEN_NAME)).toHaveLength(1);

    // A file that is not the stored token's (a restored backup, something else's secret): replaced,
    // and by a rename, so a reader has the old file or the new one, never half of either.
    const other = r.services.repos.apiTokens.create({ name: 'someone else', scopes: ['status:read'], createdBy: 'admin' });
    fs.writeFileSync(tokenFile(r), `${other.secret}\n`, { mode: 0o644 });
    const inode = fs.statSync(tokenFile(r)).ino;
    r.childStarts();
    const third = builtin(r)!;
    expect(third.id).not.toBe(second.id);
    expect(r.services.repos.apiTokens.verify(r.secret())?.id).toBe(third.id);
    expect(fs.statSync(tokenFile(r)).ino).not.toBe(inode);
    expect(mode(tokenFile(r))).toBe(0o600);
    expect(fs.readdirSync(path.dirname(tokenFile(r)))).toEqual([OBS_TOKEN_FILE]);
    expect(r.services.repos.apiTokens.list().some((t) => t.id === other.token.id)).toBe(true); // somebody else's token is not ours to delete
  });

  it('a file whose mode was opened up is closed again at the next start', async () => {
    const r = await linkRelay({ RELAY_PRO_OBS: '1' });
    r.childStarts();
    fs.chmodSync(tokenFile(r), 0o644);
    r.childStarts();
    expect(mode(tokenFile(r))).toBe(0o600);
  });

  it('Settings → API shows it as built in; DELETE answers 409 builtin_token and it stays', async () => {
    const r = await linkRelay({ RELAY_PRO_OBS: '1' });
    r.childStarts();
    const admin = r.login('admin');
    const list = (await r.app.inject({ method: 'GET', url: '/api/tokens', headers: admin })).json<{ tokens: (ApiTokenInfo & { builtIn?: boolean })[] }>();
    const shown = list.tokens.find((t) => t.name === LOCAL_OBS_TOKEN_NAME)!;
    expect(shown.builtIn).toBe(true);
    const res = await r.app.inject({ method: 'DELETE', url: `/api/tokens/${shown.id}`, headers: admin });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'builtin_token' });
    expect(res.json<{ error: string }>().error).toMatch(/links the Switcher to Relay/);
    // The Studio's built-in token, in Relay Max: the message names this product.
    const kept = await r.app.inject({ method: 'DELETE', url: `/api/tokens/${builtinTokenId(r.services.repos.settings)}`, headers: admin });
    expect(kept.statusCode).toBe(409);
    expect(kept.json<{ error: string }>().error).toBe("This token links Relay Max's overlays to Relay, so it can't be revoked. To replace it, delete the token file and restart Relay Max.");
    expect(r.services.repos.apiTokens.verify(r.secret())?.id).toBe(shown.id);
    // An ordinary token is revoked as ever, and is not shown as built in.
    const other = r.services.repos.apiTokens.create({ name: 'other', scopes: ['status:read'], createdBy: 'admin' });
    expect((await r.app.inject({ method: 'GET', url: '/api/tokens', headers: admin })).json<{ tokens: (ApiTokenInfo & { builtIn?: boolean })[] }>().tokens.find((t) => t.id === other.token.id)!.builtIn).toBeUndefined();
    expect((await r.app.inject({ method: 'DELETE', url: `/api/tokens/${other.token.id}`, headers: admin })).statusCode).toBe(200);
  });

  it('works on the internal link and nowhere else: 403 internal_only on Relay\'s own port and through the tunnel', async () => {
    const r = await linkRelay({ RELAY_PRO_OBS: '1' });
    r.childStarts();
    const secret = r.secret();
    expect((await r.internal('GET', '/status', secret)).status).toBe(200);
    for (const route of ['/status', '/profiles/default/ingest', '/profiles/default/guest-feeds', '/apps', '/']) {
      const res = await r.outside('GET', route, secret);
      expect(res.status, route).toBe(403);
      expect(res.json()).toMatchObject({ code: 'internal_only' });
      expect((res.json() as { detail: string }).detail).toMatch(/^This token is Relay Max's own/);
    }
    const tunneled = await r.app.inject({ method: 'GET', url: '/api/v1/status', remoteAddress: '127.0.0.1', headers: { host: 'overlay.example.com', authorization: `Bearer ${secret}`, 'cf-connecting-ip': '203.0.113.9' } });
    expect(tunneled.statusCode).toBe(403);
    // Every other token is as it was, on either listener.
    const paired = r.services.repos.apiTokens.create({ name: 'CTD OBS plugin (Studio PC)', scopes: ['status:read'], createdBy: 'admin' }).secret;
    expect((await r.outside('GET', '/status', paired)).status).toBe(200);
    expect((await r.internal('GET', '/status', paired)).status).toBe(200);
  });
});

describe('the reserved app id `ctd-obs-server`', () => {
  it('the built-in token registers it, and only it; every other token is refused as before', async () => {
    const r = await linkRelay({ RELAY_PRO_OBS: '1' });
    r.childStarts();
    const token = builtin(r)!;
    const paired = r.services.repos.apiTokens.create({ name: 'CTD OBS plugin (Studio PC)', scopes: [...OBS_LINK_SCOPES], createdBy: 'admin' });
    expect(mayRegisterLocalObs(token, r.services.repos.settings)).toBe(true);
    expect(mayRegisterLocalObs(paired.token, r.services.repos.settings)).toBe(false);
    expect(mayRegisterLocalObs(token)).toBe(false); // no settings to ask: nobody
    for (const other of r.services.repos.apiTokens.list().filter((t) => t.id !== token.id)) expect(mayRegisterLocalObs(other, r.services.repos.settings)).toBe(false);

    const refused = await r.internal('PUT', `/apps/${LOCAL_OBS_APP_ID}`, paired.secret, registration);
    expect(refused.status).toBe(409);
    expect(refused.json()).toMatchObject({ code: 'app_owned' });
    expect((await r.outside('PUT', `/apps/${LOCAL_OBS_APP_ID}`, paired.secret, registration)).status).toBe(409);
    expect(r.services.apps.get(LOCAL_OBS_APP_ID)).toBeNull();

    const ok = await r.internal('PUT', `/apps/${LOCAL_OBS_APP_ID}`, r.secret(), registration);
    expect(ok.status, ok.text).toBe(200);
    expect(r.services.apps.get(LOCAL_OBS_APP_ID)).toMatchObject({ id: LOCAL_OBS_APP_ID, tokenId: token.id, profileId: null });
    expect((await r.internal('POST', `/apps/${LOCAL_OBS_APP_ID}/heartbeat`, r.secret())).status).toBe(200);
    // Bound both ways: it registers nothing else.
    const elsewhere = await r.internal('PUT', '/apps/ctd-obs-plugin-studio', r.secret(), registration);
    expect(elsewhere.status).toBe(409);
    expect(elsewhere.json()).toMatchObject({ code: 'app_owned' });
    expect((elsewhere.json() as { detail: string }).detail).toMatch(/^This token is Relay Max's own, for its Switcher: it registers "ctd-obs-server" and no other app id/);
  });

  it('after a rotation the new built-in token takes the id over; a paired CTD OBS can never supersede it', async () => {
    const r = await linkRelay({ RELAY_PRO_OBS: '1' });
    r.childStarts();
    expect((await r.internal('PUT', `/apps/${LOCAL_OBS_APP_ID}`, r.secret(), registration)).status).toBe(200);
    fs.rmSync(tokenFile(r));
    r.childStarts();
    const next = builtin(r)!;
    expect((await r.internal('PUT', `/apps/${LOCAL_OBS_APP_ID}`, r.secret(), registration)).status).toBe(200);
    expect(r.services.apps.get(LOCAL_OBS_APP_ID)!.tokenId).toBe(next.id);
    (r.services.apps as unknown as { checkSuperseded(): void }).checkSuperseded();
    expect(builtin(r)!.id).toBe(next.id);
    expect(audits(r, 'api_token.superseded')).toEqual([]);
  });

  it('the uplink refusal for that id stays, for the built-in token too', async () => {
    const r = await linkRelay({ RELAY_PRO_OBS: '1' });
    r.childStarts();
    expect((await r.internal('PUT', `/apps/${LOCAL_OBS_APP_ID}`, r.secret(), registration)).status).toBe(200);
    await r.app.listen({ host: '127.0.0.1', port: 0 });
    const port = (r.app.server.address() as AddressInfo).port;
    const open = (base: string) =>
      new Promise<number>((resolve) => {
        const ws = new WebSocket(`${base}/apps/${LOCAL_OBS_APP_ID}/obs/uplink`, [OBS_UPLINK_SUBPROTOCOL], { headers: { authorization: `Bearer ${r.secret()}` } });
        ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
        ws.on('open', () => (ws.terminate(), resolve(101)));
        ws.on('error', () => resolve(-1));
      });
    // On Relay's own port the token is refused outright; on the internal link every upgrade is.
    expect([403, 409]).toContain(await open(`ws://127.0.0.1:${port}/api/v1`));
    expect(await open(r.internalUrl.replace('http://', 'ws://'))).toBe(404);
  });
});

describe('what the built-in token can NOT do', () => {
  it('it cannot turn auto go-live on, start or stop a show, or reach /obs/ (no token can)', async () => {
    const r = await linkRelay({ RELAY_PRO_OBS: '1' });
    r.childStarts();
    const bearer = { authorization: `Bearer ${r.secret()}` };
    const before = r.services.orchestrators.get('default').state();
    expect(before).toMatchObject({ status: 'offline', autoGoLive: false });
    for (const [method, url, payload] of [
      ['PUT', '/api/session/auto', { autoGoLive: true, confirm: true }],
      ['POST', '/api/session/start', {}],
      ['POST', '/api/session/stop', {}],
      ['PUT', '/api/system/obs', { enabled: false }],
      ['PUT', '/api/system/obs/profile', { profileId: 'default' }],
      ['PUT', '/api/obs-local/default', { landscape: false }],
      ['GET', '/obs/', undefined],
      ['GET', '/obs/whoami', undefined],
    ] as const) {
      const res = await r.app.inject({ method, url, headers: bearer, ...(payload ? { payload } : {}) });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }
    // /api/v1 has no route for any of it, on the link the token works on.
    for (const [method, route] of [['PUT', '/session/auto'], ['POST', '/session/start'], ['POST', '/profiles/default/session/start'], ['PUT', '/profiles/default/auto']] as const) {
      expect((await r.internal(method, route, r.secret(), { autoGoLive: true, confirm: true })).status, `${method} ${route}`).toBe(404);
    }
    // Marking inputs over the API needs system:admin, which it does not have.
    expect((await r.internal('PUT', '/profiles/default/obs/local', r.secret(), { landscape: false })).status).toBe(403);
    // /obs/ is not served on the internal link at all.
    expect((await fetch(`${r.internalUrl.replace('/api/v1', '')}/obs/`, { headers: bearer })).status).toBe(404);
    const after = r.services.orchestrators.get('default').state();
    expect(after).toMatchObject({ status: 'offline', autoGoLive: false });
    expect(r.services.repos.settings.get('session.autoGoLiveObs', null)).toBeNull();
    expect(r.obs.status().enabled).toBe(true);
  });
});

describe('what the built-in token is held to', () => {
  it('its scopes are fixed: it cannot ask for more, and anything it was ever given is gone at the next start', async () => {
    const r = await linkRelay({ RELAY_PRO_OBS: '1' });
    r.childStarts();
    const asked = await r.internal('POST', '/pairing/upgrade', r.secret(), { scopes: ['obs:control'], appName: 'CTD OBS' });
    expect(asked.status, asked.text).toBe(403);
    expect(asked.json()).toMatchObject({ code: 'denied' });
    expect((asked.json() as { detail: string }).detail).toBe("This token is Relay Max's own; its scopes are fixed.");
    expect(r.services.scopeUpgrades.list()).toEqual([]); // nothing for an admin to click on

    // A token that got more some other way (an older build let an admin approve it) loses it again.
    const id = builtin(r)!.id;
    r.services.repos.apiTokens.addScopes(id, ['obs:control', 'reports:read']);
    expect(builtin(r)!.scopes).toContain('obs:control');
    r.childStarts();
    expect([...builtin(r)!.scopes].sort()).toEqual([...OBS_LINK_SCOPES].sort());
    expect(builtin(r)!.id).toBe(id); // the same token and file
  });

  it('show:secrets: the secrets of the profile it runs, never another profile\'s', async () => {
    const r = await linkRelay({ RELAY_PRO_OBS: '1' });
    r.childStarts();
    const second = r.services.repos.profiles.create({ name: 'Second', color: null });
    const studio = r.services.repos.apiTokens.create({ name: 'studio', scopes: ['show:read', 'show:write', 'show:secrets'], createdBy: 'admin' }).secret;
    const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
    const bundle = Buffer.from('collection.json\u0000{"scenes":[]}');
    const up = await r.app.inject({ method: 'PUT', url: `/api/v1/blobs/${sha(bundle)}?kind=bundle`, headers: { authorization: `Bearer ${studio}`, 'content-type': 'application/octet-stream' }, payload: bundle });
    expect(up.statusCode, up.body).toBe(201);
    const manifest = { schema: 1, name: 'Show', savedBy: { appId: 'ctd-obs-plugin-studio', os: 'linux' }, files: { collection: 'collection.json', profile: [] }, assets: [] };
    for (const [profileId, value] of [['default', 'https://overlay.example.com/?key=placeholder-a'], [second.id, 'https://overlay.example.com/?key=placeholder-b']] as const) {
      const saved = await r.outside('POST', `/profiles/${profileId}/show/revisions`, studio, { parentRevision: 0, manifest, bundleSha256: sha(bundle), secrets: [{ source: 'src-1', key: 'url', value }] });
      expect(saved.status, saved.text).toBe(201);
    }

    const own = await r.internal('GET', '/profiles/default/show/revisions/1/secrets', r.secret());
    expect(own.status, own.text).toBe(200);
    expect(own.text).toContain('placeholder-a');
    const other = await r.internal('GET', `/profiles/${second.id}/show/revisions/1/secrets`, r.secret());
    expect(other.status).toBe(403);
    expect(other.json()).toMatchObject({ code: 'profile_forbidden' });
    expect(other.text).not.toContain('placeholder');
    // An ordinary every-profile token an admin gave show:secrets reads both, as before.
    expect((await r.outside('GET', `/profiles/${second.id}/show/revisions/1/secrets`, studio)).text).toContain('placeholder-b');
  });
});

describe('the three variables the child is given', () => {
  it("CTD_OBS_RELAY_URL is the Studio's loopback internal link, CTD_OBS_RELAY_TOKEN_FILE the file, CTD_OBS_RELAY_PROFILE the profile", async () => {
    const r = await linkRelay({ RELAY_PRO_OBS: '1' });
    const env = r.childStarts();
    expect(Object.keys(env).sort()).toEqual(['CTD_OBS_RELAY_PROFILE', 'CTD_OBS_RELAY_TOKEN_FILE', 'CTD_OBS_RELAY_URL']);
    expect(env.CTD_OBS_RELAY_URL).toBe(r.internalUrl); // the same listener the Studio has: no second one
    expect(env.CTD_OBS_RELAY_URL).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api\/v1$/);
    expect(env.CTD_OBS_RELAY_TOKEN_FILE).toBe(tokenFile(r));
    expect(env.CTD_OBS_RELAY_PROFILE).toBe('default');
    // As the child gets them, through R1's allow-list: Relay's values win over the container's.
    const child = obsChildEnv(r.obs.config, { logLevel: 'info' }, { CTD_OBS_RELAY_URL: 'http://203.0.113.5:8443/api/v1', CTD_OBS_RELAY_TOKEN_FILE: '/elsewhere', PATH: '/bin' }, [r.link.childEnv]);
    expect(child.CTD_OBS_RELAY_URL).toBe(r.internalUrl);
    expect(child.CTD_OBS_RELAY_TOKEN_FILE).toBe(tokenFile(r));
    expect(child.CTD_OBS_RELAY_PROFILE).toBe('default');
    expect(JSON.stringify(child)).not.toContain(r.secret()); // the path, never the token
  });

  it('a non-loopback address is refused in code: the child gets no address and no token is issued', async () => {
    for (const bad of ['http://203.0.113.5:41234/api/v1', 'http://overlay.example.com/api/v1', 'https://127.0.0.1:41234/api/v1', 'http://127.0.0.1:41234/', 'http://user:pw@127.0.0.1:41234/api/v1', 'http://127.0.0.1:41234/api/v1?x=1', 'http://0.0.0.0:41234/api/v1', 'not a url']) {
      expect(() => obsRelayUrl(bad), bad).toThrow(ObsLinkNotLoopbackError);
    }
    for (const good of ['http://127.0.0.1:41234/api/v1', 'http://[::1]:41234/api/v1', 'http://localhost:41234/api/v1']) expect(obsRelayUrl(good)).toBe(good);

    const r = await linkRelay({ RELAY_PRO_OBS: '1' });
    const link = createObsLink(r.services, { internalUrl: () => 'http://203.0.113.5:41234/api/v1' });
    const env = link.childEnv();
    link.close();
    expect(env).toEqual({ CTD_OBS_RELAY_URL: '', CTD_OBS_RELAY_TOKEN_FILE: '', CTD_OBS_RELAY_PROFILE: 'default' });
    expect(builtin(r)).toBeUndefined();
    expect(fs.existsSync(tokenFile(r))).toBe(false);
    // And an address set on the container cannot stand in for it.
    const child = obsChildEnv(r.obs.config, { logLevel: 'info' }, { CTD_OBS_RELAY_URL: 'http://203.0.113.5:8443/api/v1', CTD_OBS_RELAY_TOKEN_FILE: '/elsewhere' }, [link.childEnv]);
    expect(child.CTD_OBS_RELAY_URL).toBe('');
    expect(child.CTD_OBS_RELAY_TOKEN_FILE).toBe('');
  });

  it('the internal link is not running: the same, and the container\'s address is not passed on either', async () => {
    const r = await linkRelay({ RELAY_PRO_OBS: '1' });
    const link = createObsLink(r.services, { internalUrl: () => null });
    expect(link.childEnv()).toEqual({ CTD_OBS_RELAY_URL: '', CTD_OBS_RELAY_TOKEN_FILE: '', CTD_OBS_RELAY_PROFILE: 'default' });
    link.close();
    expect(builtin(r)).toBeUndefined();
  });
});

describe('the profile CTD OBS runs', () => {
  it('the default profile unless the container names one; an admin\'s choice wins over both', async () => {
    const r = await linkRelay({ RELAY_PRO_OBS: '1' });
    expect(r.link.profile()).toBe('default');
    const second = r.services.repos.profiles.create({ name: 'Second', color: null });
    vi.stubEnv('CTD_OBS_RELAY_PROFILE', second.id);
    expect(r.link.profile()).toBe(second.id);
    expect(r.childStarts().CTD_OBS_RELAY_PROFILE).toBe(second.id);
    const third = r.services.repos.profiles.create({ name: 'Third', color: null });
    r.services.repos.settings.set(OBS_PROFILE_SETTING, { profileId: third.id });
    expect(r.link.profile()).toBe(third.id);
    // A chosen profile that was deleted since: back to what the container says.
    r.services.repos.settings.set(OBS_PROFILE_SETTING, { profileId: 'gone' });
    expect(r.link.profile()).toBe(second.id);
  });

  it('PUT /api/system/obs/profile: admin only, an unknown profile is 404, changed only while both profiles are offline', async () => {
    const r = await linkRelay({ RELAY_PRO_OBS: '1' });
    r.childStarts();
    await r.services.orchestrators.init();
    const second = r.services.repos.profiles.create({ name: 'Second', color: null });
    const put = (headers: Record<string, string>, payload: unknown) => r.app.inject({ method: 'PUT', url: '/api/system/obs/profile', headers, payload: payload as object });
    const admin = r.login('admin');
    expect((await put(r.login('operator'), { profileId: second.id })).statusCode).toBe(403);
    expect((await put({}, { profileId: second.id })).statusCode).toBe(401);
    expect((await put(admin, { profileId: 'nope' })).statusCode).toBe(404);
    expect((await put(admin, { profile: second.id })).statusCode).toBe(400);
    expect((await put(admin, { profileId: second.id, enabled: true })).statusCode).toBe(400);

    // The profile it runs is live: refused, nothing changes.
    const engines = new Map([['default', r.services.orchestrators.get('default')], [second.id, r.services.orchestrators.get(second.id)]]);
    const live = (id: string) => vi.spyOn(engines.get(id)!, 'state').mockImplementation(() => ({ profileId: id, status: 'live', sessionId: 's', startedAt: null, title: '', autoGoLive: false, feeds: [], destinations: [] }) as never);
    let spy = live('default');
    let res = await put(admin, { profileId: second.id });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'session_live' });
    spy.mockRestore();
    // The new one is live: refused too (its inputs would be marked under its show).
    spy = live(second.id);
    res = await put(admin, { profileId: second.id });
    expect(res.statusCode).toBe(409);
    spy.mockRestore();
    expect(r.link.profile()).toBe('default');
    expect(marks(r)).toEqual({ default: ['landscape', 'vertical'] });
    expect(audits(r, 'obs.profile')).toEqual([]);

    // Both offline: saved, the old profile's inputs unmarked, the new one's marked, the engines told.
    const told = vi.spyOn(engines.get(second.id)! as unknown as { serverObsChanged(): void }, 'serverObsChanged');
    res = await put(admin, { profileId: second.id });
    expect(res.statusCode, res.body).toBe(200);
    expect(r.services.repos.settings.get(OBS_PROFILE_SETTING, null)).toEqual({ profileId: second.id });
    expect(r.link.profile()).toBe(second.id);
    expect(r.childStarts().CTD_OBS_RELAY_PROFILE).toBe(second.id);
    expect(marks(r)).toEqual({ [second.id]: ['landscape', 'vertical'] });
    expect(r.services.repos.settings.get(OBS_MARKED_SETTING, null)).toEqual({ profileId: second.id });
    expect(told).toHaveBeenCalled();
    expect(audits(r, 'obs.profile')).toEqual([`from=default to=${second.id}`]);
    // Saying the same again changes nothing and is not audited again.
    expect((await put(admin, { profileId: second.id })).statusCode).toBe(200);
    expect(audits(r, 'obs.profile')).toHaveLength(1);
  });
});

describe('marking the inputs CTD OBS feeds', () => {
  it('both inputs of its profile are marked when it is switched on, once: an admin who unmarks one is not overruled', async () => {
    const r = await linkRelay();
    expect(marks(r)).toBeNull();
    expect(await r.switchObs(true)).toBe(200);
    r.childStarts();
    expect(marks(r)).toEqual({ default: ['landscape', 'vertical'] });
    expect(audits(r, 'obs_local.inputs')).toEqual(['profile=default fed by the Switcher: landscape, vertical (video switched on for this profile)']);
    const admin = r.login('admin');
    expect((await r.app.inject({ method: 'PUT', url: '/api/obs-local/default', headers: admin, payload: { vertical: false } })).statusCode).toBe(200);
    r.childStarts(); // the child restarts (a crash, an admin's restart)
    await r.link.sync();
    expect(marks(r)).toEqual({ default: ['landscape'] });
    // Off and on again is a new switch-on: both are marked again.
    await r.switchObs(false);
    await r.switchObs(true);
    r.childStarts();
    expect(marks(r)).toEqual({ default: ['landscape', 'vertical'] });
  });

  it('NEVER while that profile is live: put off until its show has ended', async () => {
    const r = await linkRelay();
    await r.services.orchestrators.init();
    const engine = r.services.orchestrators.get('default');
    const real = engine.state.bind(engine);
    const spy = vi.spyOn(engine, 'state').mockImplementation(() => ({ ...real(), status: 'live' }));
    expect(await r.switchObs(true)).toBe(200);
    r.childStarts();
    await r.link.sync();
    expect(marks(r)).toBeNull();
    expect(r.services.repos.settings.get(OBS_MARKED_SETTING, null)).toBeNull();
    expect(builtin(r)).toBeDefined(); // the link itself is there; only the marks wait
    // A session event that is not "offline" changes nothing.
    r.services.bus.emit('session', { ...real(), status: 'stopping' });
    expect(marks(r)).toBeNull();
    // The show has ended.
    spy.mockRestore();
    r.services.bus.emit('session', real());
    expect(marks(r)).toEqual({ default: ['landscape', 'vertical'] });
  });

  it('the dashboards are told at once when the child starts: the engines are told before they are asked whether a show runs', async () => {
    // An engine asked for its state looks by itself at what CTD OBS feeds, and says nothing. The
    // link asks every engine whether a show runs before it marks: without telling them first, the
    // session event that says "auto go-live is off now" would never be sent.
    const r = await linkRelay();
    await r.services.orchestrators.init();
    const events: { profileId?: string; autoGoLive: boolean; linked: string[] }[] = [];
    r.services.bus.on('session', (s) => events.push({ profileId: s.profileId, autoGoLive: s.autoGoLive, linked: s.linkedToServerObs ?? [] }));
    await r.obs.setEnabled(true); // the switch, as R1 applies it; then the child starts
    r.childStarts();
    // Told that auto go-live is off, and (once the inputs are marked) that both are linked to CTD OBS.
    expect(events[0]).toMatchObject({ profileId: 'default', autoGoLive: false });
    expect(events.every((e) => e.profileId === 'default' && e.autoGoLive === false)).toBe(true);
    expect(events.at(-1)!.linked).toEqual(['landscape', 'vertical']);
    expect(events.length).toBeLessThanOrEqual(2);
    const told = events.length;
    await r.link.sync();
    expect(events).toHaveLength(told); // nothing changed: nothing told again
  });

  it('linking and unlinking an input tells the dashboards which inputs are CTD OBS\'s; with CTD OBS off the session has no such field', async () => {
    const r = await linkRelay();
    await r.services.orchestrators.init();
    expect('linkedToServerObs' in r.services.orchestrators.get('default').state()).toBe(false); // off means inert
    await r.obs.setEnabled(true);
    r.childStarts();
    const state = () => r.services.orchestrators.get('default').state();
    expect(state().linkedToServerObs).toEqual(['landscape', 'vertical']);
    const events: (string[] | undefined)[] = [];
    r.services.bus.on('session', (s) => events.push(s.linkedToServerObs));
    await r.obsLocal.setMarked('default', { vertical: false });
    expect(state().linkedToServerObs).toEqual(['landscape']);
    expect(events).toEqual([['landscape']]);
    await r.obsLocal.setMarked('default', { landscape: false });
    expect('linkedToServerObs' in state()).toBe(false);
    await r.obs.setEnabled(false);
    expect('linkedToServerObs' in state()).toBe(false);
  });

  it('a profile name that is no profile of this server marks nothing', async () => {
    const r = await linkRelay({ RELAY_PRO_OBS: '1', CTD_OBS_RELAY_PROFILE: 'no-such-profile' });
    expect(r.childStarts().CTD_OBS_RELAY_PROFILE).toBe('no-such-profile'); // passed on as R1 reads it
    expect(marks(r)).toBeNull();
  });
});
