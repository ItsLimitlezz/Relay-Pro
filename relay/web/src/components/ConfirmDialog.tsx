import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { errorMessage } from '../state/errors';
import { Button, type ButtonProps } from './Button';
import { Modal } from './Modal';

export interface ConfirmDialogProps {
  open: boolean;
  /** Cancel, Escape, the backdrop, and after `onConfirm` succeeded. Ignored while it runs. */
  onClose: () => void;
  /** The question, naming the thing: `Delete "Twitch main"?`. */
  question: ReactNode;
  /** What really happens, in one plain sentence. */
  consequence: ReactNode;
  /** The button that does it, naming the action: "Delete destination". */
  confirmLabel: ReactNode;
  /** The action destroys something (default): a red button. */
  danger?: boolean;
  /**
   * Does it. While its promise is pending the button is busy and the dialog stays; when it rejects
   * (or throws) the error is shown in the dialog, which stays open to try again or cancel.
   */
  onConfirm: () => void | Promise<unknown>;
}

/**
 * The question before something that can't be undone (docs/PLAN.md §9: as the Studio asks it): it
 * names the thing and what happens. Focus starts on Cancel, so Enter destroys nothing.
 * For small things that are easily put back, the two-click ConfirmButton is enough.
 */
export function ConfirmDialog({ open, onClose, question, consequence, confirmLabel, danger = true, onConfirm }: ConfirmDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const mounted = useRef(true);
  const textId = useId();

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Runs after Modal's own effect (showModal), so this wins over the browser's choice (the × button).
  useEffect(() => {
    if (!open) return;
    setBusy(false);
    setError(null);
    cancel.current?.focus();
  }, [open]);

  // It failed: the busy button was disabled and lost the focus, so back to the safe choice (once
  // Cancel is enabled again, which is why this is an effect).
  useEffect(() => {
    if (error) cancel.current?.focus();
  }, [error]);

  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
    } catch (err) {
      if (!mounted.current) return;
      setError(errorMessage(err));
      setBusy(false);
      return;
    }
    if (!mounted.current) return;
    setBusy(false);
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!busy) onClose();
      }}
      title={question}
      size="sm"
      alert
      dismissible={!busy}
      describedBy={textId}
      footer={<ConfirmDialogActions cancelRef={cancel} busy={busy} danger={danger} confirmLabel={confirmLabel} onCancel={onClose} onConfirm={() => void confirm()} />}
    >
      <ConfirmDialogText id={textId} consequence={consequence} error={error} />
    </Modal>
  );
}

/** The dialog's text: the consequence, and why it didn't work when it didn't. Exported for tests. */
export function ConfirmDialogText({ id, consequence, error }: { id?: string; consequence: ReactNode; error: string | null }) {
  return (
    <div className="stack">
      <p id={id} className="confirm-consequence">
        {consequence}
      </p>
      {error && (
        <div className="alert alert-danger" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}

/** The dialog's two buttons, the safe one first. Exported for tests. */
export function ConfirmDialogActions({
  cancelRef,
  busy,
  danger,
  confirmLabel,
  onCancel,
  onConfirm,
}: {
  cancelRef?: ButtonProps['ref'];
  busy: boolean;
  danger: boolean;
  confirmLabel: ReactNode;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <>
      <Button ref={cancelRef} onClick={onCancel} disabled={busy}>
        Cancel
      </Button>
      <Button variant={danger ? 'danger' : 'primary'} loading={busy} onClick={onConfirm}>
        {confirmLabel}
      </Button>
    </>
  );
}

export interface ConfirmDialogButtonProps extends Omit<ButtonProps, 'onClick' | 'ref'>, Pick<ConfirmDialogProps, 'question' | 'consequence' | 'confirmLabel' | 'danger' | 'onConfirm'> {}

/**
 * A button that asks in a ConfirmDialog before it acts. `onConfirm` must reject when the action
 * failed (don't catch and toast there): the dialog shows the error and stays open.
 */
export function ConfirmDialogButton({ question, consequence, confirmLabel, danger, onConfirm, variant = 'secondary', children, ...rest }: ConfirmDialogButtonProps) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  // The dialog is unmounted, not closed, so the browser doesn't give the focus back itself; and
  // while it is still in the page nothing outside it can take the focus. So: after it is gone.
  const giveFocusBack = useRef(false);
  useEffect(() => {
    if (open || !giveFocusBack.current) return;
    giveFocusBack.current = false;
    trigger.current?.focus();
  }, [open]);
  return (
    <>
      <Button {...rest} ref={trigger} variant={variant} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {children}
      </Button>
      {open && (
        <ConfirmDialog
          open
          onClose={() => {
            giveFocusBack.current = true;
            setOpen(false);
          }}
          question={question}
          consequence={consequence}
          confirmLabel={confirmLabel}
          danger={danger}
          onConfirm={onConfirm}
        />
      )}
    </>
  );
}
