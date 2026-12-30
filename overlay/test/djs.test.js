// Saved DJs (src/shows/djs.js): names and logos kept ahead of any lineup. The API, what it refuses,
// what a lineup is offered (GET /acts), and that nothing already saved moves with them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { startPlatform } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { mediaUrl, mediaUsers } from '../src/media/library.js';
import { defer, memoryLogger, signedIn, tempDir, FIXTURE_TEMPLATES } from './helpers.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(256, 7)]);
const TAKEOVER = { id: 'com.dprtmnt.takeover', version: '1.1.0' };
const SHOW = { name: 'Saturday', overlays: ['tk'], date: '2026-10-17', timezone: 'America/Toronto' };

async function setup(t) {
  const root = tempDir(t);
  const config = loadConfig({ argv: ['--port', '0'], env: { SKP_DATA_DIR: path.join(root, 'data'), SKP_CONFIG_DIR: path.join(root, 'config') } });
  const platform = await startPlatform(config, { templateDirs: [FIXTURE_TEMPLATES], log: memoryLogger().log, media: { lowerPriority: false } });
  defer(t, () => platform.stop());
  platform.overlays.create({ slug: 'tk', template: TAKEOVER, settings: {} });
  const api = async (method, p, body, headers = {}) => {
    const res = await fetch(`${platform.url}/api/v1${p}`, { method, headers: signedIn(platform, { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }), body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null), etag: res.headers.get('etag') };
  };
  return { platform, api };
}

test('a DJ is saved, listed by name, changed with If-Match and deleted', async (t) => {
  const { api } = await setup(t);
  const made = await api('POST', '/djs', { name: '  Eddie  Born Ready ', logo: '/media/abc/eddie.png' });
  assert.equal(made.status, 201);
  assert.deepEqual(made.body, { id: made.body.id, rev: 1, name: 'Eddie Born Ready', logo: '/media/abc/eddie.png' });
  await api('POST', '/djs', { name: 'bia' });
  await api('POST', '/djs', { name: 'VIKKSTAR' });
  assert.deepEqual((await api('GET', '/djs')).body.items.map((d) => d.name), ['bia', 'Eddie Born Ready', 'VIKKSTAR']);

  const at = `/djs/${made.body.id}`;
  assert.equal((await api('PATCH', at, { name: 'X' }, { 'if-match': '"nope-r9"' })).status, 412);
  // Its own name in other letters is no clash; a null logo takes it off.
  const changed = await api('PATCH', at, { name: 'EDDIE BORN READY', logo: null }, { 'if-match': made.etag });
  assert.deepEqual([changed.status, changed.body], [200, { id: made.body.id, rev: 2, name: 'EDDIE BORN READY' }]);
  assert.deepEqual((await api('GET', at)).body, changed.body);
  assert.equal((await api('DELETE', at)).status, 200);
  assert.equal((await api('GET', at)).status, 404);
  assert.equal((await api('DELETE', at)).status, 404);
});

test('refused: no name or a long one, a name already saved in other letters, a logo from anywhere else, a field it doesn\'t know', async (t) => {
  const { platform, api } = await setup(t);
  await api('POST', '/djs', { name: 'Eddie Born Ready' });
  for (const [body, status] of [
    [{ name: ' ' }, 422], [{}, 422], [{ name: 7 }, 422], [{ name: 'x'.repeat(81) }, 422],
    [{ name: 'EDDIE  born ready' }, 409],
    [{ name: 'A', logo: 'javascript:alert(1)' }, 422], [{ name: 'A', logo: 'http://x.example/y.png' }, 422], [{ name: 'A', logo: 5 }, 422],
  ]) assert.equal((await api('POST', '/djs', body)).status, status, JSON.stringify(body));
  const unknown = await api('POST', '/djs', { name: 'A', genre: 'house' });
  assert.ok(unknown.status >= 400 && unknown.status < 500, `unknown field: ${unknown.status}`);
  assert.equal(platform.djs.list().length, 1);
  // Renamed onto another's name.
  const b = (await api('POST', '/djs', { name: 'BIA' })).body;
  assert.throws(() => platform.djs.update(b.id, { name: 'eddie born ready' }), { code: 'exists' });
});

test('a lineup is offered the saved DJs first, once each, with their own spelling and logo', async (t) => {
  const { platform, api } = await setup(t);
  platform.shows.create({ ...SHOW, lineup: [
    { time: '22:00', name: 'eddie born ready', logo: '/media/old/e.png' }, { time: '23:00', name: 'BIA', logo: '/media/abc/bia.png' }, { time: '23:30', name: 'Trapment' },
  ] });
  platform.djs.add({ name: 'Zed' });
  platform.djs.add({ name: 'Eddie Born Ready', logo: '/media/new/e.png' });
  platform.djs.add({ name: 'Bia' });
  const want = [
    { name: 'Bia', date: '2026-10-17', logo: '/media/abc/bia.png', saved: true }, // none of its own: the last it played with
    { name: 'Eddie Born Ready', date: '2026-10-17', logo: '/media/new/e.png', saved: true },
    { name: 'Zed', saved: true }, // never played
    { name: 'Trapment', date: '2026-10-17' },
  ];
  assert.deepEqual(platform.timeline.acts(), want);
  const paged = [];
  for (let next = ''; next !== undefined;) {
    const { body } = await api('GET', `/acts?limit=1${next ? `&cursor=${next}` : ''}`);
    paged.push(...body.items);
    next = body.next;
  }
  assert.deepEqual(paged, want);
});

test('a saved DJ\'s logo is a file in use; renaming or deleting them changes no lineup', async (t) => {
  const { platform } = await setup(t);
  const { media, djs, shows } = platform;
  const file = await media.add(PNG, { name: 'eddie.png' });
  const dj = djs.add({ name: 'Eddie Born Ready', logo: mediaUrl(file) });
  assert.deepEqual(mediaUsers(platform)(file), ['saved DJ Eddie Born Ready']);
  assert.throws(() => media.remove(file.id, { usedBy: mediaUsers(platform) }), /saved DJ Eddie Born Ready/);
  const show = shows.create({ ...SHOW, lineup: [{ time: '22:00', name: dj.name, logo: dj.logo }] });
  const before = JSON.stringify(shows.get(show.id).lineup);
  djs.update(dj.id, { name: 'Eddie', logo: null });
  djs.remove(dj.id);
  assert.equal(JSON.stringify(shows.get(show.id).lineup), before);
});
