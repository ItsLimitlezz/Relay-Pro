// Relay Max: the Library's tabs and the sections of Settings, beside each of their pages, and the
// addresses that only lead to one (docs/relay-pro/ONE-SCREEN.md). In a browser:
// server/src/http/routes/edition.ui.test.ts.

import { describe, expect, it } from 'vitest';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LIBRARY_SECTIONS, SETTINGS_SECTIONS, shellNav, shellSections } from '@shared/shell';
import { MainNav } from './AppShell';
import { sectionAddress, SectionFrame, sectionGroups } from './SectionFrame';

const html = (el: ReactElement) => renderToStaticMarkup(el);
const library = shellSections(LIBRARY_SECTIONS, 'admin', true);
const settings = shellSections(SETTINGS_SECTIONS, 'admin', true);
const current = (out: string) => [...out.matchAll(/<a [^>]*aria-current="page"[^>]*>([^<]*)<\/a>/g)].map((m) => m[1]);

describe('the menu of Relay Max (MainNav)', () => {
  const marked = (path: string) => current(html(<MainNav items={shellNav('operator', true, 'max')} currentPath={path} open={false} />));

  it('is five items; the overlay page is a page load, the rest are in this app', () => {
    const out = html(<MainNav items={shellNav('admin', true, 'max')} currentPath="/" open={false} />);
    expect([...out.matchAll(/<a [^>]*>([^<]*)<\/a>/g)].map((m) => m[1])).toEqual(['Studio', 'Shows', 'Library', 'Reports', 'Settings']);
    expect(out).toContain('<a href="/studio/#/shows" class="nav-link">Shows</a>');
  });

  it('marks the item a page lives in; an unknown address marks nothing', () => {
    expect(['/', '/status', '/chat', '/obs'].map(marked)).toEqual([['Studio'], ['Studio'], ['Studio'], ['Studio']]);
    expect(['/library', '/assets', '/recordings'].map(marked)).toEqual([['Library'], ['Library'], ['Library']]);
    expect(['/settings', '/destinations', '/accounts', '/profiles', '/profile'].map(marked)).toEqual(Array(5).fill(['Settings']));
    expect(marked('')).toEqual([]);
  });
});

describe('the frame around a page of the Library or of Settings', () => {
  it('the Library: its tabs above the page, the page\'s own marked, each a link to that page', () => {
    const out = html(
      <SectionFrame kind="library" items={library} address="/recordings">
        <p>the page</p>
      </SectionFrame>,
    );
    expect(out).toContain('<nav class="sections-tabs" aria-label="Library">');
    expect([...out.matchAll(/href="([^"]*)"/g)].map((m) => m[1])).toEqual(['/studio/#/overlays', '/studio/#/templates', '/studio/#/media', '/assets', '/recordings']);
    expect(current(out)).toEqual(['Recordings']);
    expect(out).toContain('<div class="sections-page"><p>the page</p></div>');
  });

  it('Settings: its sections in their groups, one marked, whose name is on the small screen\'s button', () => {
    const out = html(
      <SectionFrame kind="settings" items={settings} address="/settings?tab=api">
        <p>the page</p>
      </SectionFrame>,
    );
    expect(current(out)).toEqual(['API']);
    expect([...out.matchAll(/role="group" aria-label="([^"]*)"/g)].map((m) => m[1])).toEqual(['Streaming', 'Picture', 'Overlays', 'Server', 'You']);
    expect(out).toMatch(/<button type="button" class="sections-toggle" aria-expanded="false" aria-controls="settings-sections"><span>Settings <strong>API<\/strong><\/span>/);
    expect(sectionGroups(settings).flatMap(([, list]) => list)).toEqual(settings); // the groups follow one another: nothing is moved
  });

  it('a tab of Settings there is none of is marked as the page shows it: General', () => {
    expect(current(html(<SectionFrame kind="settings" items={settings} address="/settings?tab=obs">x</SectionFrame>))).toEqual(['General']);
  });

  it('any other page is drawn as it is, with nothing around it', () => {
    expect(html(<SectionFrame kind={null} items={[]} address="/reports"><p>the page</p></SectionFrame>)).toBe('<p>the page</p>');
  });

  it('a tab of Settings is told by its ?tab=, any other page by its path', () => {
    expect(sectionAddress('/settings', '?tab=users&profile=p2')).toBe('/settings?tab=users');
    expect(sectionAddress('/settings', '')).toBe('/settings?tab=general');
    expect(sectionAddress('/destinations', '?profile=p2')).toBe('/destinations');
  });
});
