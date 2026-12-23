import { describe, expect, it } from 'vitest';
import { SHELL_NAV, SHELL_NAV_MAX, SHELL_NAV_PRO, shellFiles, shellSettings, STUDIO_SETTINGS_LINKS } from '@shared/shell';
import { settingsTabs } from './pages/settings/settings-helpers';
import { buildSearch, isServerPage, MAX_ROUTES, matchRoute, nextFromQuery, normalizePath, RECORDINGS_ROUTE, ROUTES, safeReturnPath, withStickyParams } from './router';

describe('router helpers', () => {
  it('matches known routes and falls back to the dashboard', () => {
    expect(matchRoute('/').name).toBe('dashboard');
    expect(matchRoute('/chat').name).toBe('chat');
    expect(matchRoute('/chat/').name).toBe('chat');
    expect(matchRoute('//settings').name).toBe('settings');
    expect(matchRoute('/Accounts').name).toBe('accounts');
    expect(matchRoute('/nope').name).toBe('dashboard');
    expect(matchRoute('/destinations/123').name).toBe('dashboard');
  });

  it('marks admin routes', () => {
    const admin = ROUTES.filter((r) => r.adminOnly).map((r) => r.name);
    // Everyone has a Settings (their own account is in it); each of its sections says who may open it.
    expect(admin).toEqual(['destinations', 'accounts', 'profiles']);
  });

  it('has a profiles page outside the main nav (a section of Settings, and reached from the switcher)', () => {
    expect(matchRoute('/profiles').name).toBe('profiles');
    expect(matchRoute('/profile').name).toBe('profile'); // the user's own page is unchanged
    expect(ROUTES.find((r) => r.name === 'profiles')?.nav).toBe(false);
  });

  it('Relay Max: the Studio at /, the dashboard at /status, the Library; every page of Relay Pro at the address it has there', () => {
    expect(matchRoute('/', true).name).toBe('studio');
    expect(matchRoute('/status', true)).toMatchObject({ name: 'dashboard', path: '/status', adminOnly: false });
    expect(matchRoute('/Library/', true).name).toBe('library');
    for (const r of ROUTES.filter((r) => r.path !== '/')) expect(matchRoute(r.path, true)).toMatchObject({ name: r.name, path: r.path });
    // Everyone has a Settings (their own account is in it); each of its sections says who may open it.
    expect(MAX_ROUTES.filter((r) => r.adminOnly).map((r) => r.name)).toEqual(['destinations', 'accounts', 'profiles']);
    // The five of the menu that are pages of this app.
    expect(MAX_ROUTES.filter((r) => r.nav).map((r) => r.path).sort()).toEqual(['/', '/library', '/reports', '/settings']);
    // Relay Pro has the Library too; the addresses of what it has not are its dashboard, as any unknown one.
    expect(matchRoute('/Library/', false).name).toBe('library');
    for (const path of ['/status', '/recordings', '/obs']) expect(matchRoute(path, false)).toMatchObject({ name: 'dashboard', path: '/' });
  });

  it('Relay Max says an unknown address is one; Relay Pro opens its dashboard for it, as it always did', () => {
    for (const path of ['/nope', '/destinations/123', '/recordings/x', '/studios']) {
      expect(matchRoute(path, true)).toMatchObject({ name: 'notfound', label: 'Page not found' });
      expect(matchRoute(path, false).name).toBe('dashboard');
    }
  });

  it('Relay Max has the Recordings page at /recordings; in Relay Pro that address is an unknown one', () => {
    expect(matchRoute('/recordings', true)).toEqual(RECORDINGS_ROUTE);
    expect(matchRoute('/recordings/', true)).toEqual(RECORDINGS_ROUTE);
    expect(matchRoute('/recordings', false).name).toBe('dashboard');
    expect(SHELL_NAV.map((i) => i.href)).not.toContain(RECORDINGS_ROUTE.path);
    expect(isServerPage(RECORDINGS_ROUTE.path)).toBe(false);
  });

  it('Relay Max: every item of the menu, tab of the Library and section of Settings opens a page that exists, for whom the page is', () => {
    const admins = shellSettings('admin', true, 'max');
    const everyones = [...SHELL_NAV_MAX, ...shellFiles(true, 'max'), ...shellSettings('operator', true, 'max')].map((item) => item.id);
    for (const item of [...SHELL_NAV_MAX, ...shellFiles(true, 'max'), ...admins]) {
      const [path = '', query = ''] = item.href.split(/[?#]/);
      expect([item.id, isServerPage(path)]).toEqual([item.id, path.startsWith('/studio/')]);
      if (isServerPage(path)) continue;
      const page = matchRoute(path, true);
      expect([item.id, page.path]).toEqual([item.id, path]);
      const tab = settingsTabs(true).find((t) => `tab=${t.id}` === query);
      if (query) expect([item.id, tab?.label, everyones.includes(item.id)]).toEqual([item.id, item.label, false]);
      else expect([item.id, page.adminOnly]).toEqual([item.id, !everyones.includes(item.id)]);
    }
    // And no tab of Relay's settings is left out of the list.
    expect(admins.filter((s) => s.href.startsWith('/settings?')).map((s) => s.id).sort()).toEqual(settingsTabs(true).map((t) => t.id).sort());
  });

  it('takes its menu from the one definition (shared/shell.ts): labels, admin pages and Studio pages agree', () => {
    for (const item of SHELL_NAV_PRO) {
      if (item.studio && item.href.startsWith('/studio/')) {
        // A Studio page: served by Relay's server, never a page of this app.
        expect(isServerPage(item.href.split('#')[0] ?? '')).toBe(true);
        continue;
      }
      const page = ROUTES.find((r) => r.path === item.href);
      expect(page, item.href).toBeDefined();
      expect(page?.label).toBe(item.label);
      expect(page?.adminOnly).toBe(item.adminOnly);
      expect(page?.nav).toBe(true);
    }
    // What was an item until December 2026 is still a page, a section of Settings now.
    for (const item of SHELL_NAV.filter((i) => !i.studio)) expect(ROUTES.find((r) => r.path === item.href)?.label, item.href).toBe(item.label);
    // In the menu's order, and nothing in the menu the definition doesn't have.
    expect(ROUTES.filter((r) => r.nav).map((r) => r.path).sort()).toEqual(SHELL_NAV_PRO.filter((i) => !i.href.startsWith('/studio/')).map((i) => i.href).sort());
    for (const link of STUDIO_SETTINGS_LINKS) expect(isServerPage(link.href.split('#')[0] ?? '')).toBe(true);
  });

  it('keeps the current profile on in-app links', () => {
    const here = '?profile=p2&tab=api';
    expect(withStickyParams('/chat', here)).toBe('/chat?profile=p2');
    expect(withStickyParams('/settings?tab=obs', here)).toBe('/settings?tab=obs&profile=p2');
    expect(withStickyParams('/settings?tab=obs#x', here)).toBe('/settings?tab=obs&profile=p2#x');
    // An explicit profile wins (switching through a link).
    expect(withStickyParams('/accounts?profile=other', here)).toBe('/accounts?profile=other');
    // Nothing to carry, or not an app path.
    expect(withStickyParams('/chat', '?tab=api')).toBe('/chat');
    expect(withStickyParams('/chat', '')).toBe('/chat');
    expect(withStickyParams('https://example.com/x', here)).toBe('https://example.com/x');
    expect(withStickyParams('//evil.example', here)).toBe('//evil.example');
    expect(withStickyParams('?tab=x', here)).toBe('?tab=x');
  });

  it('normalizes paths', () => {
    expect(normalizePath('')).toBe('/');
    expect(normalizePath('/a//b/')).toBe('/a/b');
  });

  it('only allows same-origin app paths as return targets', () => {
    expect(safeReturnPath('/accounts?connected=abc')).toBe('/accounts?connected=abc');
    expect(safeReturnPath('/settings?tab=users')).toBe('/settings?tab=users');
    expect(safeReturnPath('https://evil.example')).toBeNull();
    expect(safeReturnPath('//evil.example')).toBeNull();
    expect(safeReturnPath('/\\evil.example')).toBeNull();
    expect(safeReturnPath('/login')).toBeNull();
    expect(safeReturnPath('/setup?x=1')).toBeNull();
    expect(safeReturnPath('/chat\n')).toBeNull();
    expect(safeReturnPath(null)).toBeNull();
  });

  it('builds query strings', () => {
    expect(buildSearch({ tab: 'users', empty: '', none: null, n: 2 })).toBe('?tab=users&n=2');
    expect(buildSearch({})).toBe('');
  });

  it('after sign-in, goes back to the Studio only (Relay Pro: /login?next=/studio/…)', () => {
    expect(isServerPage('/studio')).toBe(true);
    expect(isServerPage('/studio/x')).toBe(true);
    expect(isServerPage('/studios')).toBe(false);
    expect(nextFromQuery('?next=%2Fstudio%2Fsettings%3Ftab%3Daccount')).toBe('/studio/settings?tab=account');
    expect(nextFromQuery('?next=/studio/')).toBe('/studio/');
    expect(nextFromQuery('?next=/chat')).toBeNull();
    expect(nextFromQuery('?next=//evil.example/studio/')).toBeNull();
    expect(nextFromQuery('?next=https://evil.example/studio/')).toBeNull();
    expect(nextFromQuery('?next=/studio/%5C..')).toBeNull(); // a backslash, decoded
    expect(nextFromQuery('?next=/studio\\evil')).toBeNull();
    expect(nextFromQuery('')).toBeNull();
    // The Studio's page is the fragment the browser carried to the sign-in page: put back.
    expect(nextFromQuery('?next=%2Fstudio%2F', '#/overlays')).toBe('/studio/#/overlays');
    expect(nextFromQuery('?next=/studio/', '#/settings?tab=account')).toBe('/studio/#/settings?tab=account');
    expect(nextFromQuery('?next=/studio/%23/shows', '#/overlays')).toBe('/studio/#/shows'); // next's own wins
    expect(nextFromQuery('?next=/studio/', '#top')).toBe('/studio/'); // not a Studio page
    expect(nextFromQuery('?next=/studio/', '#/a\\b')).toBe('/studio/');
    expect(nextFromQuery('?next=/chat', '#/overlays')).toBeNull();
  });

  it('CTD OBS Web (/obs/, Relay Max) is a server page too, and a sign-in can go back there', () => {
    expect(isServerPage('/obs')).toBe(true);
    expect(isServerPage('/obs/')).toBe(true);
    expect(isServerPage('/obs/scenes')).toBe(true);
    expect(isServerPage('/obstacles')).toBe(false);
    expect(nextFromQuery('?next=/obs/')).toBe('/obs/');
    expect(nextFromQuery('?next=//evil.example/obs/')).toBeNull();
  });

  it('after sign-in, goes back to CTD OBS Web too (Relay Max: /login?next=/obs/…), and nowhere off this origin', () => {
    expect(isServerPage('/obs')).toBe(true);
    expect(isServerPage('/obs/scenes')).toBe(true);
    expect(isServerPage('/obsx')).toBe(false);
    expect(isServerPage('/observe')).toBe(false);
    // As Relay's /obs/ proxy sends a signed-out page load: /login?next=<the path asked for>.
    expect(nextFromQuery(`?next=${encodeURIComponent('/obs/scenes?tab=1')}`)).toBe('/obs/scenes?tab=1');
    expect(nextFromQuery('?next=/obs/')).toBe('/obs/');
    expect(nextFromQuery('?next=//evil.example/obs/')).toBeNull();
    expect(nextFromQuery('?next=https://evil.example/obs/')).toBeNull();
    expect(nextFromQuery('?next=/obs/%5C..')).toBeNull(); // a backslash, decoded
    expect(nextFromQuery('?next=/obs\\evil')).toBeNull();
    expect(nextFromQuery('?next=/obsolete')).toBeNull();
  });
});
