// Relay Max: an address with no page (router.tsx NOT_FOUND_ROUTE). Said, with the way to the
// Studio, instead of another page in its place. The overlay pages say the same at theirs
// (overlay/src/ui/app.js). Relay Pro opens its dashboard for such an address, as it always did.
import { buttonClass } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { Link } from '../router';

export function NotFoundPage() {
  return (
    <div className="page">
      <div className="page-header">
        <h1>Page not found</h1>
      </div>
      <EmptyState
        title="There is nothing at this address"
        description="It may have been mistyped, or the link to it is wrong."
        action={
          <Link to="/" className={buttonClass('primary')}>
            Open the Studio
          </Link>
        }
      />
    </div>
  );
}
