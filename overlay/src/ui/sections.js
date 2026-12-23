// The pages of the Library and of Settings, each read as one page (docs/relay-pro/
// ONE-SCREEN.md). Some of them are pages of this app and some are Relay's own, and both halves draw
// the same thing beside a page: the Library's tabs above it, or the sections of Settings at its left
// (behind one button on a small screen). What is listed comes with Relay's header (the shell answer's
// `files` and `settings`, checked by pro-shell.js: relay/shared/shell.ts defines it once). The tabs
// are the row Media has in Relay Pro (dom.js linkTabs). The list has the same elements and classes as
// relay/web/src/components/SectionFrame.tsx, styled by the "SECTIONS" block of styles.css, which is
// that component's section-frame.css word for word.
//
// Relay Max had it first; Relay Pro has the same with its own lists. An answer that names no Library
// and no sections (an older Relay) gets none of it: sectionsAt() finds nothing.
import { h, linkTabs } from './dom.js';
import { currentOf, hrefIn, icon } from './pro-shell.js';

const LISTS = { library: 'files', settings: 'settings' }; // a menu item → its list in the shell's answer
const CHEVRON = 'm6 9 6 6 6-6';

// Which of the two the page at `route` is a page of, and its entry there: { kind, items, current? },
// or undefined for any other page.
export function sectionsAt(shell, route, pathname = location.pathname) {
  if (!Array.isArray(shell?.nav)) return undefined; // no header of Relay's, or its frame alone
  const address = `${pathname}#${route}`;
  const kind = currentOf(shell.nav, address)?.id;
  const items = Object.hasOwn(LISTS, kind ?? '') ? shell[LISTS[kind]] : undefined;
  return items?.length ? { kind, items, current: currentOf(items, address) } : undefined;
}

// sectionNav({ kind, items, current }): the list, as an element.
export function sectionNav({ kind, items, current }, pathname = location.pathname) {
  if (kind === 'library') return linkTabs(items, current?.id, 'Library');
  const link = (item) => h('a.sections-link', { href: hrefIn(item.href, pathname), 'aria-current': item === current ? 'page' : undefined, dataset: { section: item.id } }, item.label);
  const groups = new Map(); // in the order their first section comes
  for (const item of items) groups.set(item.group || '', [...(groups.get(item.group || '') || []), item]);
  const nav = h('nav.sections-list', { 'aria-label': 'Settings sections' });
  const toggle = h('button.sections-toggle', { type: 'button', 'aria-expanded': 'false', 'aria-controls': 'settings-sections', onclick: () => {
    const open = nav.classList.toggle('is-open');
    toggle.setAttribute('aria-expanded', String(open));
  } }, h('span', 'Settings ', current ? h('strong', current.label) : null), icon(CHEVRON));
  nav.append(toggle, h('div.sections-groups#settings-sections', [...groups].map(([group, list]) => h('div.sections-group', { role: 'group', 'aria-label': group },
    h('div.sections-group-name', { 'aria-hidden': 'true' }, group),
    list.map(link)))));
  return nav;
}

// Puts `page`, the element a page draws in, inside `main` with its sections beside it.
export function framePage(main, at, page) {
  page.classList.add('sections-page');
  main.replaceChildren(h(`div.sections.sections-${at.kind}`, sectionNav(at), page));
  return page;
}
