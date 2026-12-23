// Relay Max: the first-start guide (docs/relay-pro/ONE-SCREEN.md → The first start). Four steps, each
// one can be passed over: what the overlays look like, a camera, where the show goes, and then the
// Studio, with a first scene that has the camera and one overlay in it.
//
// Whether to show it: state/first-start.ts (useFirstStart). `onDone` is called when it ends or is
// skipped; the server knows by then.

import { useEffect, useReducer, useRef, useState } from 'react';
import { api } from '../api';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { CameraStep } from '../components/start/CameraStep';
import { DestinationStep } from '../components/start/DestinationStep';
import '../components/start/first-start.css';
import { GUIDE_START, guideReducer, STEP_LABEL, STEPS, summary, type Guide, type Step } from '../components/start/guide';
import { TemplateStep } from '../components/start/TemplateStep';
import { browserTimeZone, cx } from '../components/utils';
import { PRODUCT_NAME } from '../edition';
import { errorMessage } from '../state/errors';
import { useSession } from '../state/live';
import { useProfileId } from '../state/profile';

const TITLE: Record<Step, string> = {
  template: 'Choose a look',
  camera: 'Add a camera',
  destination: 'Where does the show go?',
  done: "That's everything",
};
const TEXT: Record<Step, string> = {
  template: 'One overlay is made from the template you choose and put over your picture. You can change it, or add others, at any time.',
  camera: 'A camera, a phone or another computer sends its picture to this server. Give it a name, then put its details into the camera.',
  destination: 'Add the platforms you stream to. Nothing is sent until you go live.',
  done: 'This is what your first scene and your show start with.',
};

export default function FirstStartPage({ onDone }: { onDone?: () => void }) {
  const [guide, dispatch] = useReducer(guideReducer, GUIDE_START);
  const profileId = useProfileId();
  const live = useSession()?.status === 'live';
  const [busy, setBusy] = useState<'finish' | 'skip' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { step, chosen } = guide;

  // Each step starts at its title, for the eyes and for a screen reader; not when the page opens.
  const title = useRef<HTMLHeadingElement>(null);
  const shown = useRef(step);
  useEffect(() => {
    if (shown.current === step) return;
    shown.current = step;
    title.current?.focus();
    title.current?.scrollIntoView({ block: 'nearest' });
  }, [step]);

  const run = async (what: 'finish' | 'skip', fn: () => Promise<unknown>) => {
    setBusy(what);
    setError(null);
    try {
      await fn();
      onDone?.();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(null);
    }
  };
  const go = (type: 'next' | 'back') => {
    setError(null);
    dispatch({ type });
  };
  const skipAll = () => run('skip', () => api.setFirstStart('skipped'));
  const finish = () => run('finish', () => api.finishFirstStart({ profileId, camera: chosen.camera?.slot ?? null, template: chosen.template?.id ?? null, timeZone: browserTimeZone() }));
  const goOnWithout = () => run('skip', () => api.setFirstStart('done'));

  return (
    <div className="page first-start">
      <div className="page-header">
        <div>
          <h1>Set up your show</h1>
          <p>A few steps to your first scene in {PRODUCT_NAME}. Leave out any of them.</p>
        </div>
        {step !== 'done' && (
          <Button variant="ghost" onClick={() => void skipAll()} loading={busy === 'skip'}>
            Skip the guide
          </Button>
        )}
      </div>
      <Steps step={step} />
      <Card>
        <div className="stack-lg">
          <div>
            <h2 className="start-title" ref={title} tabIndex={-1}>
              {TITLE[step]}
            </h2>
            <p className="muted">{TEXT[step]}</p>
          </div>
          {step === 'template' && <TemplateStep chosen={chosen.template} onChoose={(template) => dispatch({ type: 'template', template })} />}
          {step === 'camera' && <CameraStep profileId={profileId} chosen={chosen.camera} onChoose={(camera) => dispatch({ type: 'camera', camera })} />}
          {step === 'destination' && <DestinationStep profileId={profileId} onAdded={(name) => dispatch({ type: 'destination', name })} />}
          {step === 'done' && <DoneStep chosen={chosen} live={live} />}
          {error && (
            <div className="alert alert-danger" role="alert">
              {error}
            </div>
          )}
          <Actions guide={guide} busy={busy} failed={error !== null} onNext={() => go('next')} onBack={() => go('back')} onFinish={() => void finish()} onWithout={() => void goOnWithout()} />
        </div>
      </Card>
    </div>
  );
}

export function Steps({ step }: { step: Step }) {
  const at = STEPS.indexOf(step);
  return (
    <ol className="start-steps" aria-label="Steps">
      {STEPS.map((s, i) => (
        <li key={s} className={cx(i < at && 'is-past')} aria-current={s === step ? 'step' : undefined}>
          {STEP_LABEL[s]}
        </li>
      ))}
    </ol>
  );
}

export function DoneStep({ chosen, live }: { chosen: Guide['chosen']; live: boolean }) {
  return (
    <div className="stack">
      <dl className="start-summary">
        {summary(chosen).map(({ label, text }) => (
          <div key={label} style={{ display: 'contents' }}>
            <dt>{label}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
      {live && (chosen.camera || chosen.template) && (
        <div className="alert alert-warn" role="status">
          You are live. What you add here shows in the picture your viewers see at once.
        </div>
      )}
    </div>
  );
}

export interface ActionsProps {
  guide: Guide;
  busy: 'finish' | 'skip' | null;
  /** The last press failed. */
  failed: boolean;
  onNext: () => void;
  onBack: () => void;
  onFinish: () => void;
  onWithout: () => void;
}

/** Back, and the way on. A step with nothing chosen says so: the button is the way to pass it over. */
export function Actions({ guide: { step, chosen }, busy, failed, onNext, onBack, onFinish, onWithout }: ActionsProps) {
  if (step === 'done') {
    return (
      <div className="row-between start-actions">
        <Button onClick={onBack} disabled={busy !== null}>
          Back
        </Button>
        <div className="row">
          {failed && (
            <Button variant="ghost" onClick={onWithout} loading={busy === 'skip'} disabled={busy === 'finish'}>
              Open the Studio without it
            </Button>
          )}
          <Button variant="primary" onClick={onFinish} loading={busy === 'finish'} disabled={busy === 'skip'}>
            {failed ? 'Try again' : 'Open the Studio'}
          </Button>
        </div>
      </div>
    );
  }
  const nothing = step === 'camera' ? !chosen.camera : step === 'destination' ? chosen.destinations.length === 0 : false;
  return (
    <div className="row-between start-actions">
      {step === 'template' ? (
        <span />
      ) : (
        <Button onClick={onBack} disabled={busy !== null}>
          Back
        </Button>
      )}
      <Button variant={nothing ? 'secondary' : 'primary'} onClick={onNext} disabled={busy !== null}>
        {nothing ? (step === 'camera' ? "I'll do this later" : 'Skip this step') : 'Next'}
      </Button>
    </div>
  );
}
