// Where the keyboard is after something on screen goes away. The browser drops the focus of an
// element that is removed or hidden, and a person using a keyboard or a screen reader is then at
// the top of the page: these put it back where it was asked from.

import { useEffect, useRef, type ReactNode } from 'react';

/** Whether nothing has the focus (it went with what was removed). */
export function focusIsLost(doc: Pick<Document, 'activeElement' | 'body'> = document): boolean {
  return !doc.activeElement || doc.activeElement === doc.body;
}

/** Give the focus back to `el`, unless a person has moved on, or it is gone too. */
export function giveFocusBack(el: Element | null, doc: Pick<Document, 'activeElement' | 'body'> = document): void {
  if (el instanceof HTMLElement && el.isConnected && focusIsLost(doc)) el.focus({ preventScroll: true });
}

export interface InlineQuestionProps {
  onCancel: () => void;
  /** No Escape while the answer is on its way. */
  busy?: boolean;
  className?: string;
  children: ReactNode;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
}

/**
 * A question inside a card, before something with a consequence. Its safe answer takes the focus
 * (`autoFocus` on Cancel), Escape is that answer, and the focus goes back to the control that
 * asked when the question goes.
 */
export function InlineQuestion({ onCancel, busy = false, className, children, ...named }: InlineQuestionProps) {
  const asker = useRef<Element | null>(null);
  useEffect(() => () => giveFocusBack(asker.current), []);
  return (
    <div
      {...named}
      className={className ? `alert alert-warn ${className}` : 'alert alert-warn'}
      role="alertdialog"
      onFocus={(e) => {
        // The first focus to arrive comes from the control that asked (null: it had none to give).
        asker.current ??= e.relatedTarget;
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !busy) onCancel();
      }}
    >
      {children}
    </div>
  );
}
