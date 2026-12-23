// The pages of the Library and of Settings, each read as one page (docs/relay-pro/
// ONE-SCREEN.md). Some of them are Relay's own pages and some are overlay pages (/studio/), and both
// halves draw the same thing beside a page: the Library's tabs above it, or the sections of Settings
// at its left (behind one button on a small screen). What is listed is defined once, in
// shared/shell.ts (shellFiles, shellSettings); the
// overlay pages draw it in overlay/src/ui/sections.js, with the same elements and classes, and
// section-frame.css is also a block of overlay/src/ui/styles.css (overlay/test/ui-sections.test.js
// holds the two together).
//
// Every entry is a link with an address of its own, so a page can be opened in a new tab, shared and
// bookmarked, and the browser's Back goes where it should. Relay Max had it first (December 2026)
// and Relay Pro has the same, with its own lists.

import { useEffect, useState, type ReactNode } from 'react';
import { SHELL_ASSETS_ID, SHELL_NAV_MAX, SHELL_NAV_PRO, shellCurrent, shellFiles, shellSettings, type ShellNavItem } from '@shared/shell';
import type { Role } from '@shared/types';
import { EDITION, IS_MAX } from '../edition';
import { isServerPage, Link, navigate } from '../router';
import { useStudioState } from '../state/shell';
import { FileTabs } from './FileTabs';
import { ChevronDownIcon } from './icons';
import { Spinner } from './Spinner';
import { cx } from './utils';
import './section-frame.css';

/** The Library's tabs and Settings' sections for this person; none until it is known who they are and whether the overlay pages are on. */
export function useSections(role: Role | null): Record<'library' | 'settings', ShellNavItem[]> {
  const studio = useStudioState();
  if (!role || !studio.known) return { library: [], settings: [] };
  return { library: shellFiles(studio.enabled, EDITION), settings: shellSettings(role, studio.enabled, EDITION) };
}

/**
 * Which of the two a page is in, if any. Relay Pro's Assets page is a tab of the Library while the
 * Library has tabs (the Studio is on), and a page of its own, with its own menu item, while it has none.
 */
export function sectionKind(path: string, hasLibrary: boolean): 'library' | 'settings' | null {
  const nav = IS_MAX ? SHELL_NAV_MAX : SHELL_NAV_PRO.filter((item) => !(hasLibrary && item.id === SHELL_ASSETS_ID));
  const item = shellCurrent(nav, path)?.id;
  return item === 'library' || item === 'settings' ? item : null;
}

/** A page's address as the sections name it: a tab of Settings with its `?tab=`, any other page by its path. */
export function sectionAddress(path: string, search: string): string {
  if (path !== '/settings') return path;
  return `${path}?tab=${new URLSearchParams(search).get('tab') || 'general'}`;
}

export interface SectionFrameProps {
  /** null: a page of neither, drawn as it is. */
  kind: 'library' | 'settings' | null;
  items: readonly ShellNavItem[];
  /** The page shown (sectionAddress). */
  address: string;
  children: ReactNode;
}

export function SectionFrame({ kind, items, address, children }: SectionFrameProps) {
  // A Library of nothing (Relay Pro while the Studio is off: Assets is alone) has no row of tabs.
  if (!kind || (kind === 'library' && items.length === 0)) return <>{children}</>;
  // The basic chat overlay, where it isn't listed, is reached from Overlays (shared/shell.ts). A tab
  // there is none of is General, as the page shows it (settings-helpers.ts settingsTab).
  const from = address === '/settings?tab=overlay' ? items.find((item) => item.id === 'studio-settings') : undefined;
  const current = shellCurrent(items, address) ?? from ?? (address.startsWith('/settings?') ? items.find((item) => item.id === 'general') : undefined);
  return (
    <div className={cx('sections', `sections-${kind}`)}>
      {kind === 'library' ? <FileTabs items={items} current={current?.id} label="Library" /> : <SectionList items={items} current={current} />}
      <div className="sections-page">{children}</div>
    </div>
  );
}

function SectionLink({ item, current, onOpen }: { item: ShellNavItem; current: boolean; onOpen?: () => void }) {
  const props = { className: 'sections-link', 'aria-current': current ? ('page' as const) : undefined };
  return isServerPage(item.href.split(/[?#]/)[0] ?? '') ? (
    <a href={item.href} {...props}>
      {item.label}
    </a>
  ) : (
    <Link to={item.href} onClick={onOpen} {...props}>
      {item.label}
    </Link>
  );
}

/** The groups in the order their first section comes. */
export function sectionGroups(items: readonly ShellNavItem[]): [string, ShellNavItem[]][] {
  const groups = new Map<string, ShellNavItem[]>();
  for (const item of items) groups.set(item.group ?? '', [...(groups.get(item.group ?? '') ?? []), item]);
  return [...groups];
}

function SectionList({ items, current }: { items: readonly ShellNavItem[]; current: ShellNavItem | undefined }) {
  const [open, setOpen] = useState(false);
  // Another section: the small screen's list has done its work.
  useEffect(() => setOpen(false), [current?.id]);
  return (
    <nav className={cx('sections-list', open && 'is-open')} aria-label="Settings sections">
      <button type="button" className="sections-toggle" aria-expanded={open} aria-controls="settings-sections" onClick={() => setOpen((o) => !o)}>
        <span>
          Settings {current ? <strong>{current.label}</strong> : null}
        </span>
        <ChevronDownIcon />
      </button>
      <div className="sections-groups" id="settings-sections">
        {sectionGroups(items).map(([group, list]) => (
          <div key={group} className="sections-group" role="group" aria-label={group}>
            <div className="sections-group-name" aria-hidden="true">
              {group}
            </div>
            {list.map((item) => (
              <SectionLink key={item.id} item={item} current={item.id === current?.id} onOpen={() => setOpen(false)} />
            ))}
          </div>
        ))}
      </div>
    </nav>
  );
}

/**
 * This address is a way to another page (the Library itself is its first tab; `?tab=destinations`
 * is /destinations): that page takes its place, so Back does not come here again.
 */
export function GoTo({ href }: { href: string }) {
  useEffect(() => {
    if (isServerPage(href.split(/[?#]/)[0] ?? '')) location.replace(href);
    else navigate(href, { replace: true });
  }, [href]);
  return (
    <div className="full-center">
      <Spinner size="lg" label="Loading…" />
    </div>
  );
}
