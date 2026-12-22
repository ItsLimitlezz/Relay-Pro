import type { ReactNode, Ref } from 'react';
import { toast } from '../Toast';

export interface ToolButtonProps {
  /** What it does, naming the thing: `Move "Wide" up`. */
  label: string;
  icon: ReactNode;
  onClick: () => void;
  /** Why it can't be used now. The button stays where it is and keeps the focus; a press says why. */
  off?: string | null;
  ref?: Ref<HTMLButtonElement>;
}

/** A small button of the Studio's lists that is only an icon. */
export function ToolButton({ label, icon, onClick, off = null, ref }: ToolButtonProps) {
  return (
    <button ref={ref} type="button" className="icon-btn" aria-label={label} title={off ?? label} aria-disabled={off !== null || undefined} onClick={() => (off === null ? onClick() : void toast.info(off))}>
      {icon}
    </button>
  );
}
