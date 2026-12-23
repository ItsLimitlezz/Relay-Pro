// What the tabs of the Studio's right column share: loading, and "couldn't load".

import { Button } from '../../Button';
import { Spinner } from '../../Spinner';

export function Loading() {
  return (
    <div className="desk-side-pad row muted">
      <Spinner size="sm" /> Loading…
    </div>
  );
}

export function LoadProblem({ what, error, onRetry }: { what: string; error: string; onRetry: () => void }) {
  return (
    <div className="desk-side-pad stack-sm">
      <p>
        Couldn't load {what}. {error}
      </p>
      <div>
        <Button size="sm" onClick={onRetry}>
          Try again
        </Button>
      </div>
    </div>
  );
}
