import { useState } from 'react';
import type { FirstStartTemplate } from '@shared/first-start';
import { api } from '../../api';
import { useApi } from '../../state/hooks';
import { Button } from '../Button';
import { Spinner } from '../Spinner';
import { cx } from '../utils';
import type { Chosen } from './guide';

/** Step 1: what the overlays look like. "None" is a choice. */
export function TemplateStep({ chosen, onChoose }: { chosen: Chosen['template']; onChoose: (t: Chosen['template']) => void }) {
  const list = useApi(() => api.firstStartTemplates(), []);
  if (!list.data) {
    return list.error ? (
      <div className="alert alert-warn row-between" role="alert">
        <span>{list.error} You can go on without a template and choose one later.</span>
        <Button size="sm" onClick={list.reload} loading={list.loading}>
          Try again
        </Button>
      </div>
    ) : (
      <div className="row muted">
        <Spinner size="sm" /> Loading the templates…
      </div>
    );
  }
  return <TemplateChoices templates={list.data.templates} chosen={chosen} onChoose={onChoose} />;
}

export function TemplateChoices({ templates, chosen, onChoose }: { templates: readonly FirstStartTemplate[]; chosen: Chosen['template']; onChoose: (t: Chosen['template']) => void }) {
  return (
    <fieldset className="start-templates">
      <legend className="sr-only">Template</legend>
      <Choice name="None" description="Only your camera. You can add overlays at any time." picture={null} checked={chosen === null} onChoose={() => onChoose(null)} />
      {templates.map((t) => (
        <Choice key={t.id} name={t.name} description={t.description} picture={t.preview} checked={chosen?.id === t.id} onChoose={() => onChoose({ id: t.id, name: t.name })} />
      ))}
    </fieldset>
  );
}

function Choice({ name, description, picture, checked, onChoose }: { name: string; description: string; picture: string | null; checked: boolean; onChoose: () => void }) {
  const [broken, setBroken] = useState(false);
  return (
    <label className={cx('start-template', checked && 'is-chosen')}>
      <span className="start-template-picture" aria-hidden="true">
        {picture && !broken ? <img src={picture} alt="" loading="lazy" onError={() => setBroken(true)} /> : <span className="muted small">{picture === null && name === 'None' ? 'No overlay' : 'No picture'}</span>}
      </span>
      <span className="start-template-name">
        <input type="radio" name="start-template" checked={checked} onChange={onChoose} />
        <strong>{name}</strong>
      </span>
      {description && <span className="small muted">{description}</span>}
    </label>
  );
}
