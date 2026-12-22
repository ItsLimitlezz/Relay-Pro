import { shellFiles } from '@shared/shell';
import { IS_MAX } from '../edition';

/** Media's two tabs (shared/shell.ts: shellFiles), the same row as on the Studio's Media page. */
export function FileTabs({ current }: { current: string }) {
  return (
    <nav className="tabs" aria-label="Media">
      {shellFiles(true, IS_MAX ? 'max' : 'pro').map((t) => (
        <a key={t.id} href={t.href} className="tab" aria-current={t.id === current ? 'page' : undefined}>
          {t.label}
        </a>
      ))}
    </nav>
  );
}
