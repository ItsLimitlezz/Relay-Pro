// The Studio's Overlays tab: one click puts an overlay on air, one click takes it off, and a new one
// is made from a template without leaving the page. Relay's server does it (the browser sends the
// overlay's id and nothing else), so nobody copies an address.

import { useState } from 'react';
import type { VideoOverlay, VideoOverlayCreateResponse, VideoOverlaysResponse } from '@shared/video-overlays';
import { api } from '../../../api';
import { errorMessage } from '../../../state/errors';
import { Badge } from '../../Badge';
import { Button, buttonClass } from '../../Button';
import { EmptyState } from '../../EmptyState';
import { LayersIcon, PlusIcon } from '../../icons';
import { toast } from '../../Toast';
import { cx } from '../../utils';
import { NewOverlayDialog } from './NewOverlayDialog';
import { madeText, overlayPage, overlayRow, useVideoOverlays, withOverlay } from './overlays';
import { LoadProblem, Loading } from './parts';

export function OverlaysTab() {
  const list = useVideoOverlays();
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ id: string; text: string } | null>(null);
  const [said, setSaid] = useState('');
  const [making, setMaking] = useState(false);

  const act = async (o: VideoOverlay, action: 'show' | 'hide') => {
    if (busy) return;
    setBusy(o.id);
    setFailed(null);
    try {
      const done = action === 'show' ? await api.showVideoOverlay(o.id) : await api.hideVideoOverlay(o.id);
      list.setData((l) => withOverlay(l, o.id, action === 'show' ? 'on-air' : 'hidden', done.scene));
      setSaid(action === 'show' ? `${o.name} is on air in ${done.scene}.` : `${o.name} is off air.`);
    } catch (err) {
      setFailed({ id: o.id, text: errorMessage(err) });
    } finally {
      setBusy(null);
      // What is really there now, also after a refusal. It drops an answer asked for before the click.
      list.reload();
    }
  };
  const made = (res: VideoOverlayCreateResponse) => {
    setMaking(false);
    const { ok, text } = madeText(res);
    if (ok) toast.success(text);
    else toast.warn(text);
    list.reload();
  };

  return (
    <>
      <OverlaysView data={list.data} error={list.error} busy={busy} failed={failed} onAct={(o, action) => void act(o, action)} onNew={() => setMaking(true)} onReload={list.reload} />
      <p className="sr-only" aria-live="polite">
        {said}
      </p>
      <NewOverlayDialog open={making} taken={list.data?.overlays.map((o) => o.name) ?? []} scene={list.data?.scene ?? null} onClose={() => setMaking(false)} onMade={made} />
    </>
  );
}

export interface OverlaysViewProps {
  data: VideoOverlaysResponse | undefined;
  /** The last read failed: why. The list before it, if any, is still shown. */
  error: string | null;
  /** The overlay whose click is on its way. */
  busy: string | null;
  failed: { id: string; text: string } | null;
  onAct: (o: VideoOverlay, action: 'show' | 'hide') => void;
  onNew: () => void;
  onReload: () => void;
}

export function OverlaysView({ data, error, busy, failed, onAct, onNew, onReload }: OverlaysViewProps) {
  if (!data) return error ? <LoadProblem what="the overlays" error={error} onRetry={onReload} /> : <Loading />;
  const trouble = error ? `The list may be out of date. ${error}` : data.videoProblem;
  return (
    <>
      {trouble ? (
        <p className="alert alert-warn desk-side-alert" role="status">
          {trouble}
        </p>
      ) : (
        data.scene !== null &&
        data.overlays.length > 0 && (
          <p className="desk-side-pad small muted">
            On air now: <strong>{data.scene}</strong>
          </p>
        )
      )}
      {data.overlays.length === 0 ? (
        <EmptyState
          className="desk-side-empty"
          icon={<LayersIcon />}
          title="No overlays yet"
          description="Start one from a template: a lower third, a chat, a clock."
          action={
            <Button variant="primary" size="sm" icon={<PlusIcon width={14} height={14} />} aria-haspopup="dialog" onClick={onNew}>
              Overlay from a template
            </Button>
          }
        />
      ) : (
        <>
          <ul className="desk-side-list" aria-label="Overlays">
            {data.overlays.map((o) => (
              <OverlayRow key={o.id} o={o} busy={busy === o.id} failed={failed?.id === o.id ? failed.text : null} onAct={onAct} />
            ))}
          </ul>
          <div className="desk-side-pad">
            <Button block size="sm" icon={<PlusIcon width={14} height={14} />} aria-haspopup="dialog" onClick={onNew}>
              Overlay from a template
            </Button>
          </div>
        </>
      )}
    </>
  );
}

function OverlayRow({ o, busy, failed, onAct }: { o: VideoOverlay; busy: boolean; failed: string | null; onAct: OverlaysViewProps['onAct'] }) {
  const ui = overlayRow(o);
  const { action } = ui;
  return (
    <li className={cx('desk-side-row', o.onProgram === 'on-air' && 'is-on-air')} data-overlay={o.name}>
      <div className="desk-side-row-head">
        <span className="desk-side-name truncate" title={o.name}>
          {o.name}
        </span>
        {ui.badge && (
          <Badge tone={ui.badge.tone} dot>
            {ui.badge.label}
          </Badge>
        )}
      </div>
      <div className="desk-side-row-state">
        {action && (
          // One button for both ways: whoever pressed it is still on it when it says the other.
          <Button size="sm" variant={action === 'show' ? 'primary' : 'secondary'} loading={busy} disabled={ui.disabled} aria-label={`${action === 'show' ? 'Show' : 'Hide'} ${o.name}`} onClick={() => onAct(o, action)}>
            {action === 'show' ? 'Show' : 'Hide'}
          </Button>
        )}
        <a href={overlayPage(o.name)} className={buttonClass('ghost', 'sm')} aria-label={`Edit ${o.name}`}>
          Edit
        </a>
      </div>
      {ui.text && <p className={cx('desk-side-note', o.problem && 'is-problem')}>{ui.text}</p>}
      {failed && (
        <p className="desk-side-note is-problem" role="alert">
          {failed}
        </p>
      )}
    </li>
  );
}
