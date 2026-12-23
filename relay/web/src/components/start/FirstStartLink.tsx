import { IS_MAX } from '../../edition';
import { useAuth } from '../../state/auth';
import { openFirstStart } from '../../state/first-start';
import { Button, type ButtonSize, type ButtonVariant } from '../Button';

export interface FirstStartLinkProps {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

/**
 * "Open the set-up guide", for Settings: the first-start guide once more, at the Studio's address.
 * Draws nothing in Relay Pro and for anyone who is not an admin.
 */
export function FirstStartLink({ variant = 'secondary', size = 'md' }: FirstStartLinkProps) {
  const { isAdmin } = useAuth();
  if (!IS_MAX || !isAdmin) return null;
  return (
    <Button variant={variant} size={size} onClick={openFirstStart}>
      Open the set-up guide
    </Button>
  );
}
