import { shellFiles, type ShellNavItem } from '@shared/shell';
import { isServerPage, Link } from '../router';

/**
 * Media's two tabs (shared/shell.ts: shellFiles), the same row as on the Studio's Media page. Relay
 * Max has the Library's here (SectionFrame.tsx).
 */
export function FileTabs({ current, items = shellFiles(true), label = 'Media' }: { current: string | undefined; items?: readonly ShellNavItem[]; label?: string }) {
  return (
    <nav className="tabs" aria-label={label}>
      {items.map((t) =>
        t.id === current || isServerPage(t.href) ? (
          <a key={t.id} href={t.href} className="tab" aria-current={t.id === current ? 'page' : undefined}>
            {t.label}
          </a>
        ) : (
          <Link key={t.id} to={t.href} className="tab">
            {t.label}
          </Link>
        ),
      )}
    </nav>
  );
}
