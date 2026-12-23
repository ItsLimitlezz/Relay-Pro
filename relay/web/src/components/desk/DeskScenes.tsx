// Relay Max: the Studio's left column (docs/relay-pro/ONE-SCREEN.md): the scenes, and what is in the
// one on Preview. A press on a scene puts it on Preview, where it is looked at and changed; what is
// done to it (rename, move, remove) is in one row under the list, for the scene that is chosen, and
// the same for what is in it. Every name is the one a person gave.

import { useRef, useState } from 'react';
import type { DeskItem, DeskState } from '@shared/desk';
import { api } from '../../api';
import { Badge } from '../Badge';
import { Button } from '../Button';
import { ConfirmButton } from '../ConfirmButton';
import { ConfirmDialogButton } from '../ConfirmDialog';
import { EmptyState } from '../EmptyState';
import { focusIsLost } from '../focus';
import { ChevronDownIcon, ChevronUpIcon, PlusIcon } from '../icons';
import { Toggle } from '../Toggle';
import { cx } from '../utils';
import { NameDialog } from './NameDialog';
import { ToolButton } from './ToolButton';
import type { AddTab } from './AddToScene';
import type { Desk } from './use-desk';

/** What was pressed goes with what it removed: the focus then goes to `next`, not to the top of the page. On a busy computer that takes more than a frame. */
function keepFocus(next: { current: HTMLElement | null }, until = performance.now() + 1000): void {
  requestAnimationFrame(() => {
    if (focusIsLost()) next.current?.focus();
    else if (performance.now() < until) keepFocus(next, until);
  });
}

export interface DeskScenesProps {
  desk: Pick<Desk, 'busy' | 'apply' | 'run'>;
  state: DeskState;
}

export function DeskScenes({ desk, state }: DeskScenesProps) {
  const [asking, setAsking] = useState<'add' | 'rename' | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const { scenes, preview, program } = state;
  const at = scenes.findIndex((s) => s.id === preview);
  const chosen = scenes[at] ?? null;
  const move = (to: number) => void (chosen && desk.busy === null && desk.run('scene-move', () => api.desk.changeScene(chosen.id, { to })));
  return (
    <section className="desk-panel" aria-labelledby="desk-scenes-title">
      <header className="desk-panel-head">
        <h2 id="desk-scenes-title">Scenes</h2>
        <Button ref={addButton} size="sm" icon={<PlusIcon width={16} height={16} />} onClick={() => setAsking('add')}>
          Scene
        </Button>
      </header>
      {scenes.length === 0 ? (
        <EmptyState
          title="No scenes yet"
          description="A scene is a picture you prepare: a camera, an overlay, a clip. Make one, then put something in it."
          action={
            <Button variant="primary" onClick={() => setAsking('add')}>
              Make a scene
            </Button>
          }
        />
      ) : (
        <ul className="desk-list" aria-label="Scenes">
          {scenes.map((s) => (
            <li key={s.id}>
              <button type="button" className={cx('desk-row', s.id === program && 'is-program')} aria-pressed={s.id === preview} onClick={() => s.id !== preview && void desk.run('preview', () => api.desk.preview(s.id))}>
                <span className="desk-row-name">{s.name}</span>
                {s.id === program && <Badge tone="live">Program</Badge>}
                {s.id === preview && s.id !== program && <Badge tone="info">Preview</Badge>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {chosen && (
        <div className="desk-tools" role="group" aria-label={`Scene "${chosen.name}"`}>
          <ToolButton label={`Move "${chosen.name}" up`} icon={<ChevronUpIcon />} off={at === 0 ? 'It is the first scene already.' : null} onClick={() => move(at - 1)} />
          <ToolButton label={`Move "${chosen.name}" down`} icon={<ChevronDownIcon />} off={at === scenes.length - 1 ? 'It is the last scene already.' : null} onClick={() => move(at + 1)} />
          <Button size="sm" variant="ghost" onClick={() => setAsking('rename')}>
            Rename
          </Button>
          {/* The one on air can't go: said here, not after a question. */}
          {chosen.id === program ? (
            <Button size="sm" variant="ghost" aria-disabled title="It is on Program. Put another scene on Program first.">
              Remove
            </Button>
          ) : (
            <ConfirmDialogButton
              size="sm"
              variant="ghost"
              question={`Remove the scene "${chosen.name}"?`}
              consequence="The scene goes, with how everything in it was placed. Your cameras, overlays and media stay where they are."
              confirmLabel="Remove scene"
              onConfirm={async () => {
                await desk.apply(() => api.desk.removeScene(chosen.id), (s) => s);
                keepFocus(addButton);
              }}
            >
              Remove
            </ConfirmDialogButton>
          )}
        </div>
      )}
      <NameDialog open={asking === 'add'} onClose={() => setAsking(null)} title="New scene" action="Add scene" onSave={(name) => desk.apply(() => api.desk.addScene(name), (a) => a.state)} />
      {chosen && (
        <NameDialog open={asking === 'rename'} onClose={() => setAsking(null)} title={`Rename "${chosen.name}"`} action="Rename" name={chosen.name} onSave={(name) => desk.apply(() => api.desk.changeScene(chosen.id, { name }), (s) => s)} />
      )}
    </section>
  );
}

export interface DeskItemsProps extends DeskScenesProps {
  /** Opens "+ Add…" at one of its kinds. */
  onAdd: (tab: AddTab) => void;
}

/** The words after an item's name: what it is, and a camera that sends nothing. */
export function itemNote(item: DeskItem): string {
  return item.online === false ? `${item.type} · offline` : item.type;
}

export function DeskItems({ desk, state, onAdd }: DeskItemsProps) {
  const [picked, setPicked] = useState<number | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const scene = state.scenes.find((s) => s.id === state.preview) ?? null;
  if (!scene) return null;
  const { items } = state;
  const at = Math.max(0, items.findIndex((i) => i.id === picked));
  const chosen = items[at] ?? null;
  const move = (to: number) => {
    if (!chosen || desk.busy !== null) return;
    setPicked(chosen.id);
    void desk.run('item-move', () => api.desk.changeItem(scene.id, chosen.id, { to }));
  };
  const onAir = scene.id === state.program && !state.changesWait;
  return (
    <section className="desk-panel" aria-labelledby="desk-items-title">
      <header className="desk-panel-head">
        <h2 id="desk-items-title">In this scene</h2>
        <Button ref={addButton} size="sm" icon={<PlusIcon width={16} height={16} />} onClick={() => onAdd('camera')}>
          Add…
        </Button>
      </header>
      <p className="desk-panel-note small muted">
        <span className="desk-scene-name">{scene.name}</span>
        {onAir && ' · on Program: a change shows at once'}
      </p>
      {items.length === 0 ? (
        <EmptyState
          title="This scene is empty"
          description="Start with a camera. An overlay, a clip or a text can go on top of it."
          action={
            <Button variant="primary" onClick={() => onAdd('camera')}>
              Add a camera
            </Button>
          }
        />
      ) : (
        <>
          <ul className="desk-list" aria-label={`In "${scene.name}", from front to back`}>
            {items.map((i) => (
              <li key={i.id} className="desk-item">
                <button type="button" className={cx('desk-row', !i.shown && 'is-hidden')} aria-pressed={i.id === chosen?.id} onClick={() => setPicked(i.id)}>
                  <span className="desk-row-name">{i.name}</span>
                  <span className={cx('desk-row-note', i.online === false && 'is-offline')}>{itemNote(i)}</span>
                </button>
                <Toggle size="sm" checked={i.shown} aria-label={`Show ${i.name}`} onChange={(shown) => void desk.run(`item-${i.id}`, () => api.desk.changeItem(scene.id, i.id, { shown }))} />
              </li>
            ))}
          </ul>
          {chosen && (
            <div className="desk-tools" role="group" aria-label={chosen.name}>
              <ToolButton label={`Move "${chosen.name}" forward`} icon={<ChevronUpIcon />} off={at === 0 ? 'It is in front already.' : null} onClick={() => move(at - 1)} />
              <ToolButton label={`Move "${chosen.name}" back`} icon={<ChevronDownIcon />} off={at === items.length - 1 ? 'It is at the back already.' : null} onClick={() => move(at + 1)} />
              <ConfirmButton
                key={chosen.id}
                size="sm"
                variant="ghost"
                confirmLabel="Tap again to remove"
                onConfirm={async () => {
                  await desk.run('item-remove', () => api.desk.removeItem(scene.id, chosen.id));
                  keepFocus(addButton);
                }}
              >
                Remove
              </ConfirmButton>
            </div>
          )}
        </>
      )}
    </section>
  );
}
