// Relay Max: the full Switcher inside the Studio: its own page (/obs/), with everything it can do,
// in a frame of this origin that fills the room it is given (docs/relay-pro/OBS.md). It is shown
// only while video runs; until its page is there, and when it can't be had, that is said in its place.

import { useEffect, useRef, useState } from 'react';
import { SHELL_OBS_PATH } from '@shared/shell';
import { SWITCHER } from '@shared/words';
import { navigate } from '../../router';
import { refreshServerObs } from '../../state/server-obs';
import { Button } from '../Button';
import { focusIsLost } from '../focus';
import { Spinner } from '../Spinner';
import { cx } from '../utils';
import { embed, frameHolds, looksAfterItself, SWITCHER_EMBED_URL, whenThere } from './switcher-embed';

/** An answer in place of the page (video gone a moment ago): asked for again this often. */
export const FRAME_RETRY_MS = 3000;
/** How long a page that has loaded may take to be there. One that got lost on the way, and can't help itself, is then loaded again. */
export const PAGE_WAIT_MS = 5000;
/** So many loads lost, one after the other, and it is said that it can't be shown. */
const LOADS = 3;
const ADD_OVERLAY = /^#add-overlay=[\w%.-]{1,200}$/;

export function DeskSwitcher() {
  const frame = useRef<HTMLIFrameElement>(null);
  // Which frame this is: a new one is a new load of the page.
  const [load, setLoad] = useState(0);
  const [holds, setHolds] = useState<'loading' | 'switcher' | 'answer' | 'refused'>('loading');
  const shown = useRef(false);
  // An overlay to put in a scene, as /obs/#add-overlay=<id> on the page's own address: handed on once.
  const [ask, setAsk] = useState(() => (typeof location === 'undefined' ? '' : (ADD_OVERLAY.exec(location.hash)?.[0] ?? '')));
  // Set for each load, and not changed under one: a new address would load the page again.
  const src = useRef(SWITCHER_EMBED_URL + ask);
  const lost = useRef(0);
  const endWait = useRef(() => {});
  const again = () => {
    endWait.current();
    src.current = SWITCHER_EMBED_URL + ask;
    setHolds('loading');
    setLoad((n) => n + 1);
  };
  useEffect(() => () => endWait.current(), []);

  useEffect(() => {
    if (holds !== 'answer') return undefined;
    // The page around it says why (video stopped, or the session is over: then it goes to the sign-in).
    void refreshServerObs();
    const timer = setTimeout(again, FRAME_RETRY_MS);
    return () => clearTimeout(timer);
  }, [holds]);

  const show = () => {
    lost.current = 0;
    shown.current = true;
    if (ask) {
      history.replaceState(null, '', location.pathname + location.search);
      setAsk('');
    }
    setHolds('switcher');
    // Its keys work at once, as on its own page, unless the person is in a field or on a button.
    if (focusIsLost()) frame.current?.focus();
  };

  const onLoad = () => {
    let doc: Document | null = null;
    try {
      doc = frame.current?.contentDocument ?? null;
    } catch {
      // another origin
    }
    const what = frameHolds(doc, location.origin);
    if (what === 'nothing') return;
    endWait.current();
    if (what === 'switcher') {
      embed(doc!.defaultView!, (url) => navigate(url, { sticky: false }));
      setHolds('loading'); // it may have loaded itself again
      endWait.current = whenThere(doc!, PAGE_WAIT_MS, show, () => {
        lost.current += 1;
        if (lost.current < LOADS && !looksAfterItself(doc!)) again();
        else setHolds('refused');
      });
    } else if (what === 'answer') setHolds('answer');
    // It went to a page that can't be shown in a frame. Where to is not known here: back to the
    // Switcher. If it was never here, that would only go round.
    else if (shown.current) {
      shown.current = false;
      again();
    } else setHolds('refused');
  };

  return (
    <div className="desk-switcher" data-testid="desk-switcher" data-holds={holds}>
      <iframe
        key={load}
        ref={frame}
        className={cx('desk-switcher-frame', holds !== 'switcher' && 'is-waiting')}
        src={src.current}
        title={SWITCHER}
        allow="autoplay; fullscreen; clipboard-write"
        onLoad={onLoad}
      />
      {holds !== 'switcher' && (
        <div className="desk-switcher-wait" role="status">
          {holds === 'refused' ? (
            <>
              <p>{SWITCHER} can’t be shown here.</p>
              <div className="row">
                <Button
                  onClick={() => {
                    lost.current = 0;
                    again();
                  }}
                >
                  Try again
                </Button>
                <a className="btn btn-secondary" href={SHELL_OBS_PATH}>
                  Open it on its own page
                </a>
              </div>
            </>
          ) : (
            <>
              <Spinner size="lg" label={null} />
              <p className="muted">Opening {SWITCHER}…</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
