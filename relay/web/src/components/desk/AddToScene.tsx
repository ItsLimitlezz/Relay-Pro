// Relay Max: "+ Add…" of the Studio: one list of everything that can go in a scene, by plain names:
// a camera (the Extra feeds), an overlay, media from the Library, or something else (a web page, a
// text, a colour). Nobody copies an address to show an overlay or a camera.

import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { DESK_TEXT_MAX, DESK_URL_MAX, type DeskAdd, type DeskMedia, type DeskSources } from '@shared/desk';
import type { VideoOverlay } from '@shared/video-overlays';
import { api } from '../../api';
import { errorMessage } from '../../state/errors';
import { useApi } from '../../state/hooks';
import { Badge } from '../Badge';
import { Button } from '../Button';
import { Field } from '../Field';
import { Modal } from '../Modal';
import { Spinner } from '../Spinner';
import { TabPanel, Tabs } from '../Tabs';
import { TextInput } from '../TextInput';
import { toast } from '../Toast';
import { Toggle } from '../Toggle';
import type { Desk } from './use-desk';

export type AddTab = 'camera' | 'overlay' | 'media' | 'other';
const TABS: readonly { id: AddTab; label: string }[] = [
  { id: 'camera', label: 'Camera' },
  { id: 'overlay', label: 'Overlay' },
  { id: 'media', label: 'Media' },
  { id: 'other', label: 'Other' },
];
const MEDIA: Record<DeskMedia['type'], string> = { image: 'Picture', video: 'Clip', audio: 'Music' };
/** A list this long gets a search field. */
const SEARCH_FROM = 9;
/** Cameras come and go: their state is read again this often while the list is open. */
const SOURCES_EVERY_MS = 3000;

/** What is added: something the engine is given here, or an overlay by its id. */
export type AddWhat = DeskAdd | { kind: 'overlay'; id: string };

export interface AddToSceneProps {
  desk: Pick<Desk, 'apply'>;
  /** The scene on Preview; null closes the dialog. */
  scene: { id: string; name: string } | null;
  onAir: boolean;
  tab: AddTab | null;
  onTab: (tab: AddTab) => void;
  onClose: () => void;
}

export function AddToScene({ desk, scene, onAir, tab, onTab, onClose }: AddToSceneProps) {
  const open = tab !== null && scene !== null;
  return (
    <Modal open={open} onClose={onClose} title={scene ? `Add to "${scene.name}"` : 'Add'}>
      {open && <AddList desk={desk} scene={scene} onAir={onAir} tab={tab} onTab={onTab} onClose={onClose} />}
    </Modal>
  );
}

function AddList({ desk, scene, onAir, tab, onTab, onClose }: AddToSceneProps & { scene: { id: string; name: string }; tab: AddTab }) {
  const sources = useApi(() => api.desk.sources(), []);
  const overlays = useApi(() => api.desk.overlays().then((r) => r.overlays), []);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { reload } = sources;
  useEffect(() => {
    const timer = setInterval(reload, SOURCES_EVERY_MS);
    return () => clearInterval(timer);
  }, [reload]);
  const add = async (key: string, what: AddWhat, shownName: string): Promise<void> => {
    if (busy !== null) return;
    setBusy(key);
    setError(null);
    try {
      const answer =
        what.kind === 'overlay' ? await desk.apply(() => api.desk.addOverlay(scene.name, what.id), () => null) : await desk.apply(() => api.desk.add(scene.id, what), (a) => a.state);
      const name = 'name' in answer ? answer.name : shownName;
      if (answer.result === 'already') toast.info(`"${name}" was in "${scene.name}" already.`);
      else toast.success(`"${name}" is in "${scene.name}".`);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(null);
    }
  };
  return (
    <AddListView
      tab={tab}
      onTab={(t) => {
        setError(null);
        onTab(t);
      }}
      onAir={onAir ? scene.name : null}
      sources={sources.data ?? null}
      sourcesError={sources.data ? null : sources.error}
      overlays={overlays.data ?? null}
      overlaysError={overlays.error}
      busy={busy}
      error={error}
      onAdd={(key, what, name) => void add(key, what, name)}
    />
  );
}

export interface AddListViewProps {
  tab: AddTab;
  onTab: (tab: AddTab) => void;
  /** The scene's name when what is added is on air at once. */
  onAir: string | null;
  sources: DeskSources | null;
  sourcesError: string | null;
  overlays: readonly VideoOverlay[] | null;
  overlaysError: string | null;
  /** The key of what is being added. */
  busy: string | null;
  error: string | null;
  onAdd: (key: string, what: AddWhat, name: string) => void;
}

export function AddListView({ tab, onTab, onAir, sources, sourcesError, overlays, overlaysError, busy, error, onAdd }: AddListViewProps) {
  const row = (key: string, name: string, note: ReactNode, what: AddWhat) => (
    <li key={key} className="desk-add-row">
      <span className="desk-row-name">{name}</span>
      {note}
      <Button size="sm" aria-label={`Add ${name}`} loading={busy === key} onClick={() => onAdd(key, what, name)}>
        Add
      </Button>
    </li>
  );
  return (
    <div className="stack">
      <Tabs tabs={TABS} value={tab} onChange={(t) => onTab(t as AddTab)} idPrefix="desk-add" aria-label="What to add" />
      {onAir && (
        <p className="alert alert-warn small">
          “{onAir}” is on Program: what you add is seen at once.
        </p>
      )}
      {error && (
        <p className="alert alert-danger" role="alert">
          {error}
        </p>
      )}
      <TabPanel idPrefix="desk-add" id={tab} className="desk-add-panel">
        {tab === 'camera' && (
          <Listed data={sources?.cameras ?? null} error={sourcesError} empty={<p className="muted">No cameras yet. Make one with “+ Camera” under Cameras on this page. Then it is in this list by the name you give it.</p>}>
            {(cameras) => cameras.map((c) => row(c.slot, c.name, <Badge tone={c.online ? 'success' : 'neutral'} dot>{c.online ? 'Online' : 'Offline'}</Badge>, { kind: 'camera', slot: c.slot }))}
          </Listed>
        )}
        {tab === 'overlay' && (
          <>
            <Listed data={overlays} error={overlaysError} empty={<p className="muted">No overlays yet. Make one from a template first.</p>} nameOf={(o) => o.name}>
              {(list) => list.map((o) => row(o.id, o.name, null, { kind: 'overlay', id: o.id }))}
            </Listed>
            <p className="small">
              <a href="/studio/#/templates">Make an overlay from a template</a>
            </p>
          </>
        )}
        {tab === 'media' && <MediaList media={sources?.media ?? null} error={sourcesError} row={row} />}
        {tab === 'other' && <OtherForms busy={busy} onAdd={onAdd} />}
      </TabPanel>
    </div>
  );
}

function Listed<T extends { name: string }>({ data, error, empty, children, nameOf = (t) => t.name }: { data: readonly T[] | null; error: string | null; empty: ReactNode; children: (list: readonly T[]) => ReactNode; nameOf?: (t: T) => string }) {
  const [search, setSearch] = useState('');
  if (!data) {
    return error ? (
      <p className="text-danger" role="alert">
        {error}
      </p>
    ) : (
      <p className="muted" role="status">
        <Spinner size="sm" label={null} /> Loading…
      </p>
    );
  }
  if (data.length === 0) return empty;
  const wanted = search.trim().toLowerCase();
  const shown = wanted && data.length >= SEARCH_FROM ? data.filter((t) => nameOf(t).toLowerCase().includes(wanted)) : data;
  return (
    <div className="stack-sm">
      {data.length >= SEARCH_FROM && <TextInput type="search" aria-label="Search" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />}
      {shown.length === 0 ? <p className="muted">Nothing with that name.</p> : <ul className="desk-add-list">{children(shown)}</ul>}
    </div>
  );
}

function MediaList({ media, error, row }: { media: readonly DeskMedia[] | null; error: string | null; row: (key: string, name: string, note: ReactNode, what: AddWhat) => ReactNode }) {
  const [repeat, setRepeat] = useState(true);
  return (
    <>
      <Listed data={media} error={error} empty={<p className="muted">No media yet. Upload pictures, clips and music in the Library first.</p>}>
        {(list) => list.map((m) => row(m.id, m.name, <span className="desk-row-note">{MEDIA[m.type]}</span>, { kind: 'media', asset: m.id, ...(m.type === 'image' ? {} : { repeat }) }))}
      </Listed>
      {media?.some((m) => m.type !== 'image') && <Toggle checked={repeat} onChange={setRepeat} label="Start again when a clip or a song ends" />}
      <p className="small">
        <a href="/assets">Upload media</a>
      </p>
    </>
  );
}

/** A web address with nothing before it gets https://, as in a browser. */
export function typedAddress(value: string): string {
  const v = value.trim();
  return v && !/^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? `https://${v}` : v;
}

function OtherForms({ busy, onAdd }: { busy: string | null; onAdd: AddListViewProps['onAdd'] }) {
  const id = useId();
  const [url, setUrl] = useState('');
  const [text, setText] = useState('');
  const [colour, setColour] = useState('#101820');
  const [missing, setMissing] = useState<'web' | 'text' | null>(null);
  const send = (kind: 'web' | 'text', value: string, what: AddWhat, name: string) => (e: FormEvent) => {
    e.preventDefault();
    if (!value.trim()) return setMissing(kind);
    setMissing(null);
    onAdd(kind, what, name);
  };
  return (
    <div className="desk-add-forms">
      <form onSubmit={send('web', url, { kind: 'web', url: typedAddress(url) }, 'Web page')} noValidate>
        <Field label="Web page" help="The page is shown over the whole picture. An overlay of yours is under Overlay: it needs no address." error={missing === 'web' ? 'Enter the address first.' : null}>
          <div className="input-with-actions">
            <TextInput value={url} maxLength={DESK_URL_MAX} type="url" inputMode="url" placeholder="https://www.example.com" autoComplete="off" onChange={(e) => setUrl(e.target.value)} />
            <Button type="submit" aria-label="Add web page" loading={busy === 'web'}>
              Add
            </Button>
          </div>
        </Field>
      </form>
      <form onSubmit={send('text', text, { kind: 'text', text }, 'Text')} noValidate>
        <Field label="Text" id={`${id}-text`} error={missing === 'text' ? 'Write the text first.' : null}>
          <div className="input-with-actions">
            <textarea id={`${id}-text`} className="input" rows={2} value={text} maxLength={DESK_TEXT_MAX} onChange={(e) => setText(e.target.value)} />
            <Button type="submit" aria-label="Add text" loading={busy === 'text'}>
              Add
            </Button>
          </div>
        </Field>
      </form>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onAdd('colour', { kind: 'colour', colour }, 'Colour');
        }}
      >
        <Field label="Colour" id={`${id}-colour`} help="A plain background, behind everything else in the scene.">
          <div className="input-with-actions">
            <input id={`${id}-colour`} type="color" className="input desk-colour" value={colour} onChange={(e) => setColour(e.target.value)} />
            <Button type="submit" aria-label="Add colour" loading={busy === 'colour'}>
              Add
            </Button>
          </div>
        </Field>
      </form>
    </div>
  );
}
