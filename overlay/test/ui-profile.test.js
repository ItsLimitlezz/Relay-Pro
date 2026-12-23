// The streaming profile on screen, on the Studio's pages (src/ui/profile.js): the switcher in Relay
// Pro's header is for the whole product, so Live, Shows and Overlays show what that profile feeds,
// say which profile it is, and have the rest one click away. A show says it is on air wherever it
// is listed, as Live does. In a real browser, behind a stand-in for Relay at /studio/
// (relay-stand-in.js), with the built-in connection to a pretend Relay of two profiles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { ofProfile, onProfileChange, profileOnScreen, setProfileOnScreen } from '../src/ui/profile.js';
import { connectionName, setRelayPro } from '../src/ui/names.js';
import { browserSkip, launchBrowser } from './cdp.js';
import { until } from './connector-helpers.js';
import { startFakeMultistream } from './fixtures/fake-multistream.mjs';
import { defer, tempDir, TESTBED } from './helpers.js';
import { ADMIN, PREFIX, relayPro } from './relay-stand-in.js';

const opts = { skip: browserSkip, timeout: 120000 };
const fedBy = (...ids) => ({ profiles: ids.map((profile) => ({ profile, builtIn: true })) });

test('whose a stream is: the profile\'s that feeds it, every profile\'s when nothing says; with no profile on screen, everything', () => {
  const main = { id: 'default', name: 'Main', color: null, known: ['default', 'club'] };
  assert.equal(ofProfile(fedBy('default'), main), true);
  assert.equal(ofProfile(fedBy('club'), main), false);
  assert.equal(ofProfile(fedBy('club', 'default'), main), true, 'fed by both');
  // Nothing hides what no profile here is known to feed.
  for (const stream of [undefined, {}, { profiles: [] }, { profiles: 'x' }, { profiles: [null] }, fedBy('of-another-server'), { profiles: [{ connection: 'con_2', profile: 'club' }] }]) assert.equal(ofProfile(stream, main), true, JSON.stringify(stream));
  assert.equal(profileOnScreen(), undefined);
  assert.equal(ofProfile(fedBy('club')), true, 'on its own there is no profile');

  let told = 0;
  const stop = onProfileChange(() => { told += 1; });
  setProfileOnScreen(main);
  setProfileOnScreen({ ...main }); // the same: nobody is told
  assert.deepEqual([told, ofProfile(fedBy('club'))], [1, false]);
  stop();
  setProfileOnScreen(undefined);
  assert.equal(told, 1);
});

test('the built-in connection by name: "Your streams" and the profile\'s own name under Relay Pro\'s header, as it is anywhere else', () => {
  assert.equal(connectionName('Relay Pro (built in)'), 'Relay Pro (built in)');
  setRelayPro(true, 'Relay Max');
  try {
    assert.deepEqual(['Relay Max (built in)', 'Relay Max (built in) · DPRTMNT', 'Church server', undefined].map(connectionName), ['Your streams', 'DPRTMNT', 'Church server', undefined]);
  } finally {
    setRelayPro(false);
  }
});

test('Live, Shows and Overlays are of the profile in the header: what others feed is one click away, and all three follow the switcher and agree on what is on air', opts, async (t) => {
  const ms = await startFakeMultistream();
  defer(t, () => ms.close());
  const tokenFile = path.join(tempDir(t), 'relay-internal.token');
  writeFileSync(tokenFile, `${ms.addToken()}\n`, { mode: 0o600 });
  const relay = await relayPro(t, ADMIN, { header: true, env: { SKP_RELAY_INTERNAL_URL: `${ms.url}/api/v1`, SKP_RELAY_INTERNAL_TOKEN_FILE: tokenFile } });
  const { platform } = relay;
  const built = () => platform.connectors.list().find((c) => c.source === 'relay-pro');
  await until(() => ['connected', 'degraded'].includes(built()?.health.status), 10000, 'the built-in connection is connected');
  const make = (slug, connections) => platform.overlays.create({ slug, template: TESTBED, settings: {}, connections });
  make('main-solo', [`${built().id}/default`]);
  make('club-solo', [`${built().id}/p-dprtmnt`]);
  make('main-room', [`${built().id}/default`]);
  make('club-room', [`${built().id}/p-dprtmnt`]);
  const when = { date: '2026-10-17', timezone: 'America/Toronto' };
  platform.shows.create({ name: 'Friday', overlays: ['main-room'], ...when }, { actor: 'test' });
  platform.shows.create({ name: 'Kitchen', overlays: ['club-room'], ...when }, { actor: 'test' });
  const profile = (id, name, color, status) => ({ id, name, color, status, startedAt: status === 'live' ? new Date(Date.now() - 60000).toISOString() : null, testMode: false });
  relay.setStatus({ profiles: [profile('default', 'Main', null, 'live'), profile('p-dprtmnt', 'DPRTMNT', '#E11D48', 'offline')], pairings: [] });

  const browser = await launchBrowser(t);
  const page = await browser.open(`${relay.url}${PREFIX}/#/overlays`, { width: 1280, height: 900 });
  const NAMES = ['main-solo', 'club-solo', 'main-room', 'club-room', 'Friday', 'Kitchen'];
  const seen = () => page.eval(`(() => {
    const view = document.querySelector('[data-view]');
    const bar = view.querySelector('.profile-bar');
    const text = [...view.querySelectorAll('.card')].filter((c) => !c.closest('[hidden]')).map((c) => c.textContent).join(' ');
    const button = bar?.querySelector('button');
    return {
      bar: bar && !bar.hidden ? bar.querySelector('.pro-profile-tag').textContent : null,
      button: button && !button.hidden ? button.textContent : null,
      names: ${JSON.stringify(NAMES)}.filter((n) => text.includes(n)),
    };
  })()`);
  const shows = async (hash, want) => {
    if (hash) await page.eval(`location.hash = ${JSON.stringify(hash)}`);
    const by = Date.now() + 15000;
    let got;
    do { got = await seen(); if (JSON.stringify(got) === JSON.stringify(want)) return; await new Promise((r) => setTimeout(r, 100)); } while (Date.now() < by);
    assert.deepEqual(got, want, hash);
  };
  const press = () => page.eval('document.querySelector("[data-view] .profile-bar button").click()');
  const choose = (name) => page.eval(`(() => { document.querySelector('.pro-profile-button').click(); [...document.querySelectorAll('.pro-profile-menu [role=menuitemradio]')].find((i) => i.textContent.includes(${JSON.stringify(name)})).click(); })()`);

  await shows(null, { bar: 'Profile:Main', button: 'Show 2 from other profiles', names: ['main-solo', 'main-room', 'Friday'] });
  await press();
  await shows(null, { bar: 'Profile:Every profile', button: 'Only Main', names: NAMES });
  await press();
  await shows(null, { bar: 'Profile:Main', button: 'Show 2 from other profiles', names: ['main-solo', 'main-room', 'Friday'] });
  await shows('#/shows', { bar: 'Profile:Main', button: 'Show 1 from other profiles', names: ['main-room', 'Friday'] });

  // The switcher: the page on screen follows at once, and so does the next one.
  await choose('DPRTMNT');
  await shows(null, { bar: 'Profile:DPRTMNT', button: 'Show 1 from other profiles', names: ['club-room', 'Kitchen'] });
  await shows('#/overlays', { bar: 'Profile:DPRTMNT', button: 'Show 2 from other profiles', names: ['club-solo', 'club-room', 'Kitchen'] });

  // The profile goes live: Live and Shows say the same of its show, which nobody started here.
  ms.setProfileStatus('p-dprtmnt', 'live');
  const badge = 'document.querySelector("[data-view] .card .badge")?.textContent';
  await page.eval('location.hash = "#/shows"');
  await page.waitFor(`document.querySelector("[data-view] h1")?.textContent === "Shows" && ${badge} === "On air"`, 20000);
  await page.eval('location.hash = "#/live"');
  await page.waitFor(`document.querySelector("[data-view] h1")?.textContent === "Live" && ${badge} === "On air"`, 20000);
  assert.deepEqual(page.problems, []);
});
