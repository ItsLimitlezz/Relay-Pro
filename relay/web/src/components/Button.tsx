import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { Spinner } from './Spinner';
import { cx } from './utils';

/** 'hot' = live / on-air actions (Go live): the magenta button. */
export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost' | 'hot';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /**
   * Shows a spinner, and a press does nothing. It is `aria-disabled`, not `disabled`: a browser
   * takes the focus away from a button that is disabled under it, and someone at a keyboard or a
   * screen reader would be back at the top of the page after every press.
   */
  loading?: boolean;
  /** Icon rendered before the label. */
  icon?: ReactNode;
  /** Full width. */
  block?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

/** Class names for button-styled elements (e.g. a <Link> that looks like a button). */
export function buttonClass(variant: ButtonVariant = 'secondary', size: ButtonSize = 'md', block = false): string {
  return cx('btn', `btn-${variant}`, size !== 'md' && `btn-${size}`, block && 'btn-block');
}

export function Button({
  variant = 'secondary',
  size = 'md',
  loading = false,
  icon,
  block = false,
  type = 'button',
  disabled,
  className,
  children,
  onClick,
  ...rest
}: ButtonProps) {
  const waiting = loading && !disabled;
  return (
    <button
      {...rest}
      type={type}
      disabled={disabled}
      aria-disabled={waiting || rest['aria-disabled'] || undefined}
      // preventDefault: a submit button's press (Enter in a field too) doesn't send the form again.
      onClick={waiting ? (e) => e.preventDefault() : onClick}
      aria-busy={loading || undefined}
      className={cx(buttonClass(variant, size, block), className)}
    >
      {loading ? <Spinner size="sm" label={null} /> : icon}
      {children}
    </button>
  );
}
