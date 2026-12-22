// Relay Pro §9, one interface: the header's menu and the product name, as the Studio mirrors them.

import { describe, expect, it } from 'vitest';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PRODUCT_NAME, REPO_URL, shellAccountLinks, shellNav, STUDIO_SETTINGS_LINKS } from '@shared/shell';
import { API_DOCS_URL } from '../pages/settings/ApiTab';
import { API_SCOPE_INFO } from '../pages/settings/settings-helpers';
import { StudioSettingsSection } from '../pages/settings/StudioSection';
import { AuthProvider } from '../state/auth';
import { LiveProvider } from '../state/live';
import { AppShell, MainNav, UserMenu } from './AppShell';
import { AuthLayout } from './AuthLayout';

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
      ['Shows', '/studio/#/shows', null],
      ['Overlays', '/studio/#/overlays', null],
      ['Templates', '/studio/#/templates', null],
      ['Media', '/studio/#/media', null],
      ['Chat', '/chat', 'page'],
      ['Reports', '/reports', null],
      ['Destinations', '/destinations', null],
      ['Accounts', '/accounts', null],
      ['Assets', '/assets', null],
      ['Settings', '/settings', null],
      ['My account', '/profile', null],
    ]);
  });

  it('hides the Studio items while the Studio is off, and admin pages from operators', () => {
    const off = links(html(<MainNav items={shellNav('admin', false)} currentPath="/" open={false} />));
    expect(off.map(([label]) => label)).toEqual(['Dashboard', 'Chat', 'Reports', 'Destinations', 'Accounts', 'Assets', 'Settings', 'My account']);
    expect(off[0]).toEqual(['Dashboard', '/', 'page']);
    expect(off.some(([, href]) => href.startsWith('/studio'))).toBe(false);

    const operator = links(html(<MainNav items={shellNav('operator', true)} currentPath="/profiles" open={false} />));
    expect(operator.map(([label]) => label)).toEqual(['Dashboard', 'Live', 'Shows', 'Overlays', 'Templates', 'Media', 'Chat', 'Reports', 'Assets', 'My account']);
    // A page outside the menu (streaming profiles) marks nothing.
    expect(operator.every(([, , current]) => current === null)).toBe(true);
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

  it('gives someone with no Settings page the Studio\'s own Settings and Connections, as page loads', () => {
    const out = html(<UserMenu username="alex" role="operator" links={shellAccountLinks('operator', true)} onLogout={() => {}} defaultOpen />);
    expect(items(out)).toEqual([
      ['Account &amp; security', '/profile'],
      ['Overlay settings', '/studio/#/settings'],
      ['Connections', '/studio/#/connections'],
      ['Log out', null],
    ]);
    expect(out).toContain('<div class="muted small">Operator</div>');
  });

  it('is Profile and Log out for an admin (Settings has the section), and for everyone while the Studio is off', () => {
    for (const links of [shellAccountLinks('admin', true), shellAccountLinks('operator', false), shellAccountLinks('admin', false)]) {
      expect(links).toEqual([]);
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

describe('Settings: Overlays and shows', () => {
  it('links to the Studio\'s own settings and connections', () => {
    const out = html(<StudioSettingsSection />);
    expect(out).toContain('<h2 id="settings-studio-title">Overlays and shows</h2>');
    expect(STUDIO_SETTINGS_LINKS.map((l) => l.href)).toEqual(['/studio/#/settings', '/studio/#/connections']);
    for (const link of STUDIO_SETTINGS_LINKS) expect(out).toContain(`<a href="${link.href}" class="btn btn-secondary btn-sm"`);
    expect(out).toContain('>Overlay settings</a>');
    expect(out).toContain('>Connections</a>');
  });
});
