import { buttonClass } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { ShieldIcon } from '../components/icons';
import { IS_MAX } from '../edition';
import { Link } from '../router';

/** What someone who is not an admin sees at an admin page's address. */
export function AdminsOnly() {
  return (
    <EmptyState
      icon={<ShieldIcon />}
      title="Admins only"
      description="Ask an administrator if you need access to this page."
      action={
        <Link to="/" className={buttonClass('primary')}>
          {IS_MAX ? 'Back to the Studio' : 'Back to dashboard'}
        </Link>
      }
    />
  );
}
