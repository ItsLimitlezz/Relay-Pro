// Relay Max: the name of a scene, asked in a dialog: for a new one and to rename one. What went
// wrong (a name that is taken) is said at the field, and what was typed stays.

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { cleanDeskName, DESK_NAME_MAX } from '@shared/desk';
import { errorMessage } from '../../state/errors';
import { Button } from '../Button';
import { Field } from '../Field';
import { Modal } from '../Modal';
import { TextInput } from '../TextInput';

export interface NameDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  /** The button that does it: "Add scene". */
  action: string;
  name?: string;
  /** Rejects with what went wrong. */
  onSave: (name: string) => Promise<unknown>;
}

export function NameDialog({ open, onClose, title, action, name = '', onSave }: NameDialogProps) {
  const formId = useId();
  const [value, setValue] = useState(name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  // Each time it opens: with the name as it is, ready to be written over.
  useEffect(() => {
    if (!open) return undefined;
    setValue(name);
    setError(null);
    setBusy(false);
    input.current?.focus();
    const frame = requestAnimationFrame(() => input.current?.select()); // once the name is in it
    return () => cancelAnimationFrame(frame);
  }, [open]);
  const save = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (busy) return;
    const clean = cleanDeskName(value);
    if (clean === null) {
      setError(value.trim() ? `A name has at most ${DESK_NAME_MAX} characters.` : 'Give it a name first.');
      input.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSave(clean);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      input.current?.focus();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      size="sm"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form={formId} variant="primary" loading={busy}>
            {action}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={(e) => void save(e)} noValidate>
        <Field label="Name" error={error}>
          <TextInput ref={input} value={value} maxLength={DESK_NAME_MAX} autoComplete="off" onChange={(e) => setValue(e.target.value)} />
        </Field>
      </form>
    </Modal>
  );
}
