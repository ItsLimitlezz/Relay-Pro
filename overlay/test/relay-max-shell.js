// Relay Max's answer for the header (GET /api/pro/shell), for the tests: its menu of five, the
// Library's tabs, the sections of Settings, where the Switcher is. Relay defines all of it in
// relay/shared/shell.ts, and its own test holds this copy to that (relay/server/src/http/routes/
// shell.test.ts). Nothing is imported here, so that test can read it.
const own = (id, label, href, covers) => ({ id, label, href, ...(covers ? { covers } : {}) });
export const MAX_LIBRARY = [
  own('overlays', 'Overlays', '/studio/#/overlays'), own('templates', 'Templates', '/studio/#/templates'), own('media', 'Media', '/studio/#/media'),
  own('assets', 'Assets', '/assets'), own('recordings', 'Recordings', '/recordings'),
];
const tab = (id, label, covers) => own(id, label, `/settings?tab=${id}`, covers);
export const MAX_SETTINGS = {
  Streaming: [own('destinations', 'Destinations', '/destinations'), own('accounts', 'Accounts', '/accounts'), own('profiles', 'Streaming profiles', '/profiles'), own('connections', 'Connections', '/studio/#/connections'), tab('spotify', 'Spotify'), tab('overlay', 'Basic chat overlay')],
  Picture: [tab('video', 'Video'), tab('transcoding', 'Transcoding'), tab('health', 'Health and logs')],
  Overlays: [own('overlay-templates', 'Templates', '/studio/#/settings/templates'), own('integrations', 'Integrations', '/studio/#/settings/integrations'), own('overlay-about', 'About overlays', '/studio/#/settings/about')],
  Server: [tab('general', 'General'), tab('users', 'Users', ['/studio/#/settings/users']), tab('remote', 'Remote access', ['/studio/#/settings/security']), tab('https', 'HTTPS'), tab('api', 'API', ['/studio/#/settings/tokens']), tab('apps', 'Developer apps'), tab('advanced', 'Advanced'), tab('audit', 'Audit log', ['/studio/#/settings/audit']), tab('about', 'About')],
  You: [own('account', 'My account', '/profile', ['/studio/#/settings/account']), own('appearance', 'Appearance', '/studio/#/settings/appearance')],
};
const EVERYONES = ['connections', 'overlay-about', 'account', 'appearance'];
// The answer for the person Relay Pro's answer `pro` is for.
export function maxShell(pro) {
  const admin = pro.user.role === 'admin';
  const all = Object.entries(MAX_SETTINGS).flatMap(([group, list]) => list.map((item) => ({ ...item, group })));
  const pages = (list) => list.map((item) => item.href).filter((href) => !href.includes('?'));
  const nav = [
    own('obs', 'Studio', '/', ['/status', '/chat', '/obs', '/studio/#/live']), own('shows', 'Shows', '/studio/#/shows'), own('library', 'Library', '/library', pages(MAX_LIBRARY)),
    own('reports', 'Reports', '/reports'), own('settings', 'Settings', '/settings', [...pages(all), '/studio/#/settings']),
  ];
  return {
    ...pro,
    brand: 'Relay Max',
    edition: 'max',
    words: { switcher: 'Switcher', video: 'video' },
    sections: { library: MAX_LIBRARY, settings: all.filter((item) => admin || EVERYONES.includes(item.id)) },
    video: { href: '/obs/' },
    nav,
    account: [own('profile', 'Account & security', '/profile')],
    live: { ...pro.live, home: '/status' },
  };
}
