import { useCallback, useEffect, useState } from 'react';
import { fetchShows, SHOWS_POLL_MS, showLine, showsFor, type ShowSummary } from '../state/shows';
import { useStudioEnabled } from '../state/shell';
import { Badge } from './Badge';
import { buttonClass } from './Button';
import { Card } from './Card';

/** The dashboard's shows: what is on screen with this stream, one click from running it (Live). */
export function ShowsCard({ profileId }: { profileId: string }) {
  const studio = useStudioEnabled();
  const [shows, setShows] = useState<ShowSummary[]>([]);
  const read = useCallback(async () => {
    if (document.visibilityState === 'hidden') return;
    const next = await fetchShows();
    if (next) setShows(next); // the Studio not answering for a moment: what was known stays
  }, []);
  useEffect(() => {
    if (!studio) return;
    void read();
    const timer = setInterval(() => void read(), SHOWS_POLL_MS);
    return () => clearInterval(timer);
  }, [studio, read]);
  return studio ? <ShowsView shows={showsFor(shows, profileId, Date.now())} /> : null;
}

/** Nothing at all without a show: someone who streams without one has no use for an empty card. */
export function ShowsView({ shows }: { shows: readonly ShowSummary[] }) {
  if (!shows.length) return null;
  return (
    <Card
      title="Shows"
      subtitle="What is on screen with this stream."
      actions={
        <a href="/studio/#/shows" className={buttonClass('ghost', 'sm')}>
          All shows
        </a>
      }
    >
      <ul className="dash-shows">
        {shows.map((s) => (
          <li key={s.id}>
            <span className="dash-show-text">
              <strong className="truncate">{s.name}</strong>
              <span className="muted small">{showLine(s)}</span>
            </span>
            {s.onAir && <Badge tone="live">On air</Badge>}
            <a href={`/studio/#/live?show=${encodeURIComponent(s.id)}`} className={buttonClass('secondary', 'sm')} aria-label={`Run ${s.name}`}>
              Run show
            </a>
          </li>
        ))}
      </ul>
    </Card>
  );
}
