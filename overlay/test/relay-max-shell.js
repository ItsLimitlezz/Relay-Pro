// Relay Max's answer for the header (GET /api/pro/shell), for the tests: its menu of five, the
// Library's tabs (`files`), the sections of Settings (`settings`), where OBS is. Relay
// defines all of it in relay/shared/shell.ts, and its own test holds this copy to that
// (relay/server/src/http/routes/shell.test.ts). Nothing is imported here, so that test can read it.
const own = (id, label, href, covers) => ({ id, label, href, ...(covers ? { covers } : {}) });
export const MAX_LIBRARY = [
  own('overlays', 'Overlays', '/studio/#/overlays'), own('templates', 'Templates', '/studio/#/templates'), own('media', 'Media', '/studio/#/media'),
  own('assets', 'Assets', '/assets'), own('recordings', 'Recordings', '/recordings'),
];
const tab = (id, label) => own(id, label, `/settings?tab=${id}`);
export const MAX_SETTINGS = {
  Streaming: [own('destinations', 'Destinations', '/destinations'), own('accounts', 'Accounts', '/accounts'), own('profiles', 'Streaming profiles', '/profiles'), tab('spotify', 'Spotify')],
  Picture: [tab('video', 'Video'), tab('transcoding', 'Transcoding'), tab('health', 'Health and logs')],
  Overlays: [own('studio-settings', 'Overlays', '/studio/#/settings'), own('studio-connections', 'Connections', '/studio/#/connections'), tab('overlay', 'Basic chat overlay')],
  Server: [tab('general', 'General'), tab('users', 'Users'), tab('remote', 'Remote access'), tab('https', 'HTTPS'), tab('api', 'API'), tab('apps', 'Developer apps'), tab('advanced', 'Advanced'), tab('audit', 'Audit log'), tab('about', 'About')],
  You: [own('profile', 'My account', '/profile')],
};
const EVERYONES = ['studio-settings', 'studio-connections', 'profile'];
// The answer for the person Relay Pro's answer `pro` is for.
export function maxShell(pro) {
  const admin = pro.user.role === 'admin';
  const all = Object.entries(MAX_SETTINGS).flatMap(([group, list]) => list.map((item) => ({ ...item, group })));
  const nav = [
    own('obs', 'Studio', '/', ['/status', '/chat', '/obs', '/studio/#/live']), own('shows', 'Shows', '/studio/#/shows'), own('library', 'Library', '/library', MAX_LIBRARY.map((item) => item.href)),
    own('reports', 'Reports', '/reports'), own('settings', 'Settings', '/settings', ['/studio/#/settings', '/studio/#/connections', '/destinations', '/accounts', '/profiles', '/profile']),
  ];
  return {
    ...pro,
    brand: 'Relay Max',
    edition: 'max',
    words: { switcher: 'OBS', video: 'video' },
    video: { href: '/obs/' },
    nav,
    account: [own('profile', 'Account & security', '/profile')],
    settings: all.filter((item) => admin || EVERYONES.includes(item.id)),
    files: MAX_LIBRARY,
    live: { ...pro.live, home: '/status' },
  };
}

// Relay Pro's answer, the same way: a menu of seven, the Library without the recordings, and the
// sections of Settings with "OBS" where Relay Max has "Picture", and no basic chat overlay.
export const PRO_LIBRARY = MAX_LIBRARY.filter((item) => item.id !== 'recordings');
export const PRO_SETTINGS = { Streaming: MAX_SETTINGS.Streaming, OBS: [tab('obs', 'OBS setup'), tab('transcoding', 'Transcoding')], Overlays: MAX_SETTINGS.Overlays.filter((item) => item.id !== 'overlay'), Server: MAX_SETTINGS.Server, You: MAX_SETTINGS.You };
// The answer for this person: { user: { username, role } } and whatever else the answer carries.
export function proShell(base) {
  const admin = base.user.role === 'admin';
  const all = Object.entries(PRO_SETTINGS).flatMap(([group, list]) => list.map((item) => ({ ...item, group })));
  const nav = [
    own('dashboard', 'Dashboard', '/'), own('live', 'Live', '/studio/#/live'), own('chat', 'Chat', '/chat'), own('shows', 'Shows', '/studio/#/shows'),
    own('library', 'Library', '/library', PRO_LIBRARY.map((item) => item.href)), own('reports', 'Reports', '/reports'),
    own('settings', 'Settings', '/settings', ['/studio/#/settings', '/studio/#/connections', '/destinations', '/accounts', '/profiles', '/profile']),
  ];
  return {
    ...base,
    brand: 'Relay Pro',
    edition: 'pro',
    nav,
    account: [own('profile', 'Account & security', '/profile')],
    settings: all.filter((item) => admin || EVERYONES.includes(item.id)),
    files: PRO_LIBRARY,
  };
}
