// Relay Pro §9, one interface: the header's menu and the product name, as the Studio mirrors them.

import { describe, expect, it } from 'vitest';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PRODUCT_NAME, REPO_URL, shellAccountLinks, shellFiles, shellNav, shellSettings } from '@shared/shell';
import { API_DOCS_URL } from '../pages/settings/ApiTab';
import { API_SCOPE_INFO } from '../pages/settings/settings-helpers';
import { AuthProvider } from '../state/auth';
import { LiveProvider } from '../state/live';
import { AppShell, MainNav, UserMenu } from './AppShell';
import { AuthLayout } from './AuthLayout';
import { sectionGroups } from './SectionFrame';

const html = (el: ReactElement) => renderToStaticMarkup(el);

/** [label, href, aria-current] of every menu link, in document order. */
function links(out: string): [string, string, string | null][] {
  return [...out.matchAll(/<a ([^>]*)>([^<]*)<\/a>/g)].map((m) => {
    const attrs = m[1] ?? '';
    expect(attrs).toContain('class="nav-link"');
    return [m[2] ?? '', /href="([^"]*)"/.exec(attrs)?.[1] ?? '', /aria-current="([^"]*)"/.exec(attrs)?.[1] ?? null];
  });
}

describe('the header menu (MainNav)', () => {
  it('shows an admin the one menu in order, Studio pages as full page loads', () => {
    const out = html(<MainNav items={shellNav('admin', true)} currentPath="/chat" open={false} />);
    expect(out.startsWith('<nav id="main-nav" class="nav" aria-label="Main"><div class="nav-inner">')).toBe(true);
    expect(links(out)).toEqual([
      ['Dashboard', '/', null],
      ['Live', '/studio/#/live', null],
      ['Chat', '/chat', 'page'],
      ['Shows', '/studio/#/shows', null],
      ['Library', '/library', null],
      ['Reports', '/reports', null],
      ['Settings', '/settings', null],
    ]);
  });

  it('hides the Studio items while the Studio is off; an operator has the same menu, and a page is marked on the item it lives in', () => {
    const off = links(html(<MainNav items={shellNav('admin', false)} currentPath="/" open={false} />));
    expect(off.map(([label]) => label)).toEqual(['Dashboard', 'Chat', 'Assets', 'Reports', 'Settings']);
    expect(off[0]).toEqual(['Dashboard', '/', 'page']);
    expect(off.some(([, href]) => href.startsWith('/studio'))).toBe(false);

    const operator = links(html(<MainNav items={shellNav('operator', true)} currentPath="/profiles" open={false} />));
    expect(operator.map(([label]) => label)).toEqual(['Dashboard', 'Live', 'Chat', 'Shows', 'Library', 'Reports', 'Settings']);
    // A page that is a section of Settings (streaming profiles) marks Settings.
    expect(operator.filter(([, , current]) => current !== null).map(([label]) => label)).toEqual(['Settings']);
  });

  it('opens as a drop-down on small screens, with what follows the items inside it', () => {
    const out = html(
      <MainNav items={shellNav('operator', false)} currentPath="/" open>
        <div className="nav-mobile-footer">Signed in</div>
      </MainNav>,
    );
    expect(out).toContain('<nav id="main-nav" class="nav is-open" aria-label="Main">');
    expect(out.endsWith('<div class="nav-mobile-footer">Signed in</div></div></nav>')).toBe(true);
  });
});

describe('the menu before it is known whether the Studio is on', () => {
  it('is the row with nothing in it, marked busy: no item is drawn before all of them are', () => {
    const out = html(<MainNav items={[]} currentPath="/" open={false} busy />);
    expect(out).toBe('<nav id="main-nav" class="nav" aria-label="Main" aria-busy="true"><div class="nav-inner"></div></nav>');
    expect(html(<MainNav items={shellNav('operator', false)} currentPath="/" open={false} />)).not.toContain('aria-busy');
  });
});

describe('the frame while the session is being read (AppShell with someone pending)', () => {
  const frame = (pending?: { username: string; role: 'admin' | 'operator' }) =>
    html(
      <AuthProvider>
        <LiveProvider>
          <AppShell pending={pending}>page</AppShell>
        </LiveProvider>
      </AuthProvider>,
    );

  it('is drawn for the person remembered: their menu and their name, before anyone is known to be signed in', () => {
    const admin = frame({ username: 'alex', role: 'admin' });
    expect(links(admin.slice(admin.indexOf('<nav'), admin.indexOf('<div class="nav-mobile-footer">'))).map(([label]) => label)).toEqual(shellNav('admin', false).map((item) => item.label));
    expect(admin).toContain('aria-label="Account menu for alex"');
    expect(admin).toContain('Signed in as <strong>alex</strong> (admin)');
    expect(admin).not.toContain('aria-busy');
    const operator = frame({ username: 'sam', role: 'operator' });
    expect(links(operator.slice(operator.indexOf('<nav'), operator.indexOf('<div class="nav-mobile-footer">'))).map(([label]) => label)).toEqual(shellNav('operator', false).map((item) => item.label));
    expect(operator).toContain('aria-label="Account menu for sam"');
  });

  it('with nobody to draw it for, keeps the brand and the menu\'s row, empty and busy: nobody\'s menu, the same height', () => {
    const out = frame();
    expect(out).toContain('<span class="brand-text">Relay Pro</span>');
    expect(out).toContain('<nav id="main-nav" class="nav" aria-label="Main" aria-busy="true"><div class="nav-inner"></div></nav>');
    expect(out).not.toContain('user-menu');
    expect(out).toContain('<main class="main" id="main" tabindex="-1">page</main>');
    // Before the menu, for a keyboard: past it.
    expect(out).toContain('<div class="app"><a class="skip-link" href="#main">Skip to content</a><header class="topbar">');
  });
});

describe('the account menu (UserMenu)', () => {
  const items = (out: string) => [...out.matchAll(/<(a|button) ([^>]*role="menuitem"[^>]*)>([^<]*)</g)].map((m) => [m[3], /href="([^"]*)"/.exec(m[2] ?? '')?.[1] ?? null]);

  it('is the person\'s own account and Log out: Settings is in the menu for everyone', () => {
    const out = html(<UserMenu username="alex" role="operator" links={shellAccountLinks('operator', true)} onLogout={() => {}} defaultOpen />);
    expect(items(out)).toEqual([
      ['Account &amp; security', '/profile'],
      ['Log out', null],
    ]);
    expect(out).toContain('<div class="muted small">Operator</div>');
  });

  it('is the same for an admin, and for everyone while the Studio is off', () => {
    for (const links of [shellAccountLinks('admin', true), shellAccountLinks('operator', false), shellAccountLinks('admin', false)]) {
      expect(links).toEqual([{ id: 'profile', label: 'Account & security', href: '/profile' }]);
      const out = html(<UserMenu username="alex" role="admin" links={links} onLogout={() => {}} defaultOpen />);
      expect(items(out)).toEqual([
        ['Account &amp; security', '/profile'],
        ['Log out', null],
      ]);
    }
  });
});

describe('the product name', () => {
  it('is Relay Pro on the sign-in and setup pages', () => {
    expect(PRODUCT_NAME).toBe('Relay Pro');
    const out = html(<AuthLayout title="Sign in">form</AuthLayout>);
    expect(out).toContain('<div class="auth-brand-name">Relay Pro</div>');
    expect(out).not.toContain('CTD Relay');
  });

  it('is the name in what Relay tells a person about itself, and its links go to its own repository', () => {
    for (const scope of ['apps:write', 'obs:control'] as const) {
      expect(API_SCOPE_INFO[scope].help).toContain('through Relay Pro');
      expect(API_SCOPE_INFO[scope].help).not.toContain('CTD Relay');
    }
    // "The Studio" is a name for the code, not for a person: a token's permissions say "overlays and shows".
    expect(API_SCOPE_INFO['studio:admin'].label).toBe('Set up overlays and shows');
    for (const scope of ['studio:read', 'studio:write', 'studio:admin'] as const) {
      expect(`${API_SCOPE_INFO[scope].label} ${API_SCOPE_INFO[scope].help}`).not.toMatch(/Studio/);
    }
    // A build's commit is one of this repository's (the footer's link), and the API guide is in it.
    expect(REPO_URL).toBe('https://github.com/ItsLimitlezz/Relay-Pro');
    expect(API_DOCS_URL).toBe(`${REPO_URL}/blob/main/relay/docs/API.md`);
  });
});

describe('one Settings, one Library', () => {
  it('has the overlays\' settings, and the pages that were items of the menu, among the sections of Settings', () => {
    const admin = shellSettings('admin', true);
    expect(sectionGroups(admin).map(([group, list]) => [group, list.map((t) => t.label)])).toEqual([
      ['Streaming', ['Destinations', 'Accounts', 'Streaming profiles', 'Spotify']],
      ['OBS', ['OBS setup', 'Transcoding']],
      ['Overlays', ['Overlays', 'Connections']],
      ['Server', ['General', 'Users', 'Remote access', 'HTTPS', 'API', 'Developer apps', 'Advanced', 'Audit log', 'About']],
      ['You', ['My account']],
    ]);
    // A chat overlay is made from the Studio's template; the basic one is listed only without the Studio.
    expect(shellSettings('admin', false).map((t) => t.id)).toContain('overlay');
    expect(shellSettings('admin', true, 'max').map((t) => t.id)).toContain('overlay');
    expect(admin.find((t) => t.id === 'api')?.href).toBe('/settings?tab=api');
    const max = shellSettings('admin', true, 'max').map((t) => t.label);
    expect(max).toEqual(expect.arrayContaining(['Video', 'Health and logs', 'Overlays']));
    expect(max).not.toContain('OBS setup');
    // Someone who is not an admin has the overlays' two and their own account; nobody has the two while the Studio is off.
    expect(shellSettings('operator', true)).toEqual([
      { id: 'studio-settings', label: 'Overlays', href: '/studio/#/settings', group: 'Overlays' },
      { id: 'studio-connections', label: 'Connections', href: '/studio/#/connections', group: 'Overlays' },
      { id: 'profile', label: 'My account', href: '/profile', group: 'You' },
    ]);
    expect(shellSettings('operator', false).map((t) => t.id)).toEqual(['profile']);
    expect(shellSettings('admin', false).some((t) => t.href.startsWith('/studio/'))).toBe(false);
  });

  it('keeps what is made or kept under one item, the Library, marked on each of its tabs; Assets is on its own while the Studio is off', () => {
    const on = shellNav('admin', true);
    expect(on.map((i) => i.id)).not.toContain('assets');
    expect(shellNav('admin', false).map((i) => i.id)).toContain('assets');
    expect(shellFiles(true).map((t) => [t.label, t.href])).toEqual([['Overlays', '/studio/#/overlays'], ['Templates', '/studio/#/templates'], ['Media', '/studio/#/media'], ['Assets', '/assets']]);
    expect(shellFiles(false)).toEqual([]);
    expect(html(<MainNav items={on} currentPath="/assets" open={false} />)).toMatch(/aria-current="page">Library</);
    expect(html(<MainNav items={on} currentPath="/destinations" open={false} />)).toMatch(/aria-current="page">Settings</);
  });
});
