// "+ Overlay from a template": choose a template, give the overlay a name, and it is made and on air.

import { useId, useRef, useState, type FormEvent } from 'react';
import { suggestVideoOverlayName, VIDEO_OVERLAY_NAME_MAX, videoOverlayName, type VideoOverlayCreateResponse, type VideoOverlayTemplate } from '@shared/video-overlays';
import { api } from '../../../api';
import { errorMessage, isApiError } from '../../../state/errors';
import { useApi } from '../../../state/hooks';
import { Button, buttonClass } from '../../Button';
import { EmptyState } from '../../EmptyState';
import { Field } from '../../Field';
import { LayersIcon } from '../../icons';
import { Modal } from '../../Modal';
import { TextInput } from '../../TextInput';
import { browserTimeZone, cx } from '../../utils';
import { LoadProblem, Loading } from './parts';

export interface NewOverlayDialogProps {
  open: boolean;
  /** The names there are already. */
  taken: readonly string[];
  /** The scene that is on air, or null while that isn't known. */
  scene: string | null;
  onClose: () => void;
  onMade: (made: VideoOverlayCreateResponse) => void;
}

export function NewOverlayDialog({ open, ...rest }: NewOverlayDialogProps) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal open={open} onClose={rest.onClose} title="New overlay from a template" dismissible={!busy}>
      <NewOverlay {...rest} busy={busy} setBusy={setBusy} />
    </Modal>
  );
}

function NewOverlay({ taken, scene, onClose, onMade, busy, setBusy }: Omit<NewOverlayDialogProps, 'open'> & { busy: boolean; setBusy: (busy: boolean) => void }) {
  const templates = useApi(() => api.videoOverlayTemplates(), []);
  const [chosen, setChosen] = useState<string | null>(null);
  /** What the person typed; null: the name suggested for the template. */
  const [typed, setTyped] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const list = templates.data?.templates;
  const template = list?.find((t) => t.id === chosen) ?? list?.[0];
  const name = typed ?? (template ? suggestVideoOverlayName(template.name, taken) : '');

  const make = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !template) return;
    if (!videoOverlayName(name)) {
      setError('Give the overlay a name with at least one letter or digit.');
      nameInput.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      onMade(await api.createVideoOverlay({ template: template.id, name, timeZone: browserTimeZone() }));
    } catch (err) {
      setError(errorMessage(err));
      if (isApiError(err, 409)) nameInput.current?.select();
    } finally {
      setBusy(false);
    }
  };

  if (!list) return templates.error ? <LoadProblem what="the templates" error={templates.error} onRetry={templates.reload} /> : <Loading />;
  if (list.length === 0) {
    return (
      <EmptyState
        icon={<LayersIcon />}
        title="No templates to start from"
        description="Install one on the Templates page, then come back."
        action={
          <a href="/studio/#/templates" className={buttonClass('primary')}>
            Open Templates
          </a>
        }
      />
    );
  }
  return (
    <NewOverlayForm
      templates={list}
      chosen={template?.id ?? ''}
      onChoose={setChosen}
      name={name}
      onName={setTyped}
      nameRef={nameInput}
      scene={scene}
      error={error}
      busy={busy}
      onSubmit={(e) => void make(e)}
      onCancel={onClose}
    />
  );
}

export interface NewOverlayFormProps {
  templates: readonly VideoOverlayTemplate[];
  chosen: string;
  onChoose: (id: string) => void;
  name: string;
  onName: (name: string) => void;
  nameRef?: React.Ref<HTMLInputElement>;
  scene: string | null;
  error: string | null;
  busy: boolean;
  onSubmit: (e: FormEvent) => void;
  onCancel: () => void;
}

export function NewOverlayForm({ templates, chosen, onChoose, name, onName, nameRef, scene, error, busy, onSubmit, onCancel }: NewOverlayFormProps) {
  const group = useId();
  const saved = videoOverlayName(name);
  return (
    <form className="stack" onSubmit={onSubmit}>
      <fieldset className="desk-templates">
        <legend className="field-label">Template</legend>
        {templates.map((t) => (
          <label key={t.id} className={cx('desk-template', t.id === chosen && 'is-chosen')}>
            <input type="radio" name={group} value={t.id} checked={t.id === chosen} onChange={() => onChoose(t.id)} disabled={busy} />
            <span className="desk-template-picture" aria-hidden="true">
              {t.preview ? <img src={t.preview} alt="" loading="lazy" decoding="async" /> : <LayersIcon />}
            </span>
            <span className="desk-template-text">
              <strong>{t.name}</strong>
              {t.description && <span className="small muted">{t.description}</span>}
            </span>
          </label>
        ))}
      </fieldset>
      <Field label="Name" error={error} help={saved && saved !== name.trim() ? `It will be called "${saved}": names are lower-case letters, digits and dashes.` : 'What you call it, for example "lower-third".'}>
        <TextInput ref={nameRef} value={name} onValueChange={onName} maxLength={VIDEO_OVERLAY_NAME_MAX} autoCapitalize="none" autoComplete="off" spellCheck={false} />
      </Field>
      <p className="small muted">{scene === null ? 'It is made now, and goes on air when video runs and you press Show.' : `It goes on air in "${scene}" at once. Change its texts and colours with Edit.`}</p>
      <div className="row">
        <Button type="submit" variant="primary" loading={busy}>
          {scene === null ? 'Make it' : 'Make it and show it'}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
