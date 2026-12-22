// Relay Max: the pages of the Library and of Settings, each read as one page (docs/relay-pro/
// ONE-SCREEN.md). Some of them are Relay's own pages and some are overlay pages (/studio/), and both
// halves draw the same thing beside a page: the Library's tabs above it, or the sections of Settings
// at its left (behind one button on a small screen). What is listed is defined once, in
// shared/shell.ts (LIBRARY_SECTIONS, SETTINGS_SECTIONS); the overlay pages draw it in
// overlay/src/ui/sections.js, with the same elements and classes, and section-frame.css is also a
// block of overlay/src/ui/styles.css (overlay/test/ui-sections.test.js holds the two together).
//
// Every entry is a link with an address of its own, so a page can be opened in a new tab, shared and
// bookmarked, and the browser's Back goes where it should. Never drawn in Relay Pro.

import { useEffect, useState, type ReactNode } from 'react';
import { LIBRARY_SECTIONS, SETTINGS_SECTIONS, shellCurrent, shellSections, type ShellSectionItem } from '@shared/shell';
import type { Role } from '@shared/types';
import { isServerPage, Link, navigate } from '../router';
import { useStudioState } from '../state/shell';
import { ChevronDownIcon } from './icons';
import { Spinner } from './Spinner';
import { cx } from './utils';
import './section-frame.css';

/** The Library's tabs and Settings' sections for this person; none until it is known who they are and whether the overlay pages are on. */
export function useSections(role: Role | null): Record<'library' | 'settings', ShellSectionItem[]> {
  const studio = useStudioState();
  if (!role || !studio.known) return { library: [], settings: [] };
  return { library: shellSections(LIBRARY_SECTIONS, role, studio.enabled), settings: shellSections(SETTINGS_SECTIONS, role, studio.enabled) };
}

/** A page's address as the sections name it: a tab of Settings with its `?tab=`, any other page by its path. */
export function sectionAddress(path: string, search: string): string {
  if (path !== '/settings') return path;
  return `${path}?tab=${new URLSearchParams(search).get('tab') || 'general'}`;
}

const NAMES = { library: 'Library', settings: 'Settings' } as const;

export interface SectionFrameProps {
  /** null: a page of neither, drawn as it is. */
  kind: 'library' | 'settings' | null;
  items: readonly ShellSectionItem[];
  /** The page shown (sectionAddress). */
  address: string;
  children: ReactNode;
}

export function SectionFrame({ kind, items, address, children }: SectionFrameProps) {
  if (!kind) return <>{children}</>;
  // A tab there is none of is General, as the page shows it (settings-helpers.ts settingsTab).
  const current = shellCurrent(items, address) ?? (address.startsWith('/settings?') ? items.find((item) => item.id === 'general') : undefined);
  return (
    <div className={cx('sections', `sections-${kind}`)}>
      {kind === 'library' ? <SectionTabs items={items} current={current?.id} /> : <SectionList items={items} current={current} />}
      <div className="sections-page">{children}</div>
    </div>
  );
}

function SectionLink({ item, current, onOpen }: { item: ShellSectionItem; current: boolean; onOpen?: () => void }) {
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

function SectionTabs({ items, current }: { items: readonly ShellSectionItem[]; current: string | undefined }) {
  return (
    <nav className="sections-tabs" aria-label={NAMES.library}>
      {items.map((item) => (
        <SectionLink key={item.id} item={item} current={item.id === current} />
      ))}
    </nav>
  );
}

/** The groups in the order their first section comes. */
export function sectionGroups(items: readonly ShellSectionItem[]): [string, ShellSectionItem[]][] {
  const groups = new Map<string, ShellSectionItem[]>();
  for (const item of items) groups.set(item.group ?? '', [...(groups.get(item.group ?? '') ?? []), item]);
  return [...groups];
}

function SectionList({ items, current }: { items: readonly ShellSectionItem[]; current: ShellSectionItem | undefined }) {
  const [open, setOpen] = useState(false);
  // Another section: the small screen's list has done its work.
  useEffect(() => setOpen(false), [current?.id]);
  return (
    <nav className={cx('sections-list', open && 'is-open')} aria-label="Settings sections">
      <button type="button" className="sections-toggle" aria-expanded={open} aria-controls="settings-sections" onClick={() => setOpen((o) => !o)}>
        <span>
          {NAMES.settings} {current ? <strong>{current.label}</strong> : null}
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
