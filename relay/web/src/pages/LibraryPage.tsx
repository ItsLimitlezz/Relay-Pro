// Relay Max: the Library (docs/relay-pro/ONE-SCREEN.md): Overlays, Templates, Media, Assets and
// Recordings as tabs of one page. Each tab is a page with an address of its own, the first three of
// them overlay pages under /studio/, and every one of them has the Library's tab bar above it
// (components/SectionFrame.tsx; overlay/src/ui/sections.js on the overlay pages). So there is one
// header and never a page inside a page. `/library` itself opens the first tab, `?tab=` another.
import { GoTo, useSections } from '../components/SectionFrame';
import { Spinner } from '../components/Spinner';
import { useQuery } from '../router';
import { useAuth } from '../state/auth';

export default function LibraryPage() {
  const { user } = useAuth();
  const { library } = useSections(user?.role ?? null);
  const asked = useQuery().get('tab');
  const tab = library.find((item) => item.id === asked) ?? library[0];
  if (tab) return <GoTo href={tab.href} />;
  // Not known yet which tabs there are (a first visit: state/shell.ts).
  return (
    <div className="full-center">
      <Spinner size="lg" label="Loading…" />
    </div>
  );
}
