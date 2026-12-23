import { useState } from 'react';
import { api } from '../../api';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { ConfirmDialogButton } from '../../components/ConfirmDialog';
import { CopyField } from '../../components/CopyField';
import { EmptyState } from '../../components/EmptyState';
import { Field } from '../../components/Field';
import { ProfileTag } from '../../components/ProfileBadge';
import { Spinner } from '../../components/Spinner';
import { TextInput } from '../../components/TextInput';
import { toast } from '../../components/Toast';
import { useApi } from '../../state/hooks';
import { useProfileContext } from '../../state/profile';
import { useStudioEnabled } from '../../state/shell';
import { OVERLAY_DEFAULT_MAX, OVERLAY_FADE_MAX, OVERLAY_MAX_LIMIT, overlayUrlWithParams, parseWholeNumber } from './settings-helpers';
import { IS_MAX } from '../../edition';

/** The Studio's Chat template (a full page load): what a new chat overlay is made from. */
export const CHAT_TEMPLATE_HREF = '/studio/#/templates/com.dprtmnt.chat';

/** "Basic" explained, while the Studio is on: this is the plain chat, new ones are made from the template. */
export function DesignedOverlaysNote() {
  return (
    <p className="muted small">
      This is the plain chat overlay, and links to it keep working. For a new one, use the <a href={CHAT_TEMPLATE_HREF}>Chat template</a>: you
      choose its colours, size and which chat it shows.
    </p>
  );
}

/** The chat overlay of the current profile (each profile has its own overlay URL and chat). */
export function OverlayTab() {
  const { profileId, current, profiles } = useProfileContext();
  const overlay = useApi(() => api.overlay(profileId), [profileId]);
  const studio = useStudioEnabled();
  const [fade, setFade] = useState('');
  const [max, setMax] = useState('');

  const fadeNum = parseWholeNumber(fade);
  const maxNum = parseWholeNumber(max);
  const fadeError =
    fadeNum !== null && (Number.isNaN(fadeNum) || fadeNum > OVERLAY_FADE_MAX) ? `Use 0–${OVERLAY_FADE_MAX} seconds.` : undefined;
  const maxError =
    maxNum !== null && (Number.isNaN(maxNum) || maxNum < 1 || maxNum > OVERLAY_MAX_LIMIT) ? `Use 1–${OVERLAY_MAX_LIMIT} messages.` : undefined;

  const rotate = async () => {
    // Asked in a dialog first, and a failure is shown there (ConfirmDialogButton).
    overlay.setData(await api.rotateOverlay(profileId));
    toast.warn(`New overlay URL. Update ${IS_MAX ? 'every web page source that has it' : 'the browser source in OBS'}; the old URL stopped working.`);
  };

  if (!overlay.data) {
    return (
      <Card>
        {overlay.error ? (
          <EmptyState
            title="Couldn't load the overlay URL"
            description={overlay.error}
            action={
              <Button onClick={overlay.reload} loading={overlay.loading}>
                Try again
              </Button>
            }
          />
        ) : (
          <div className="row muted">
            <Spinner size="sm" /> Loading…
          </div>
        )}
      </Card>
    );
  }

  const url = overlayUrlWithParams(overlay.data.url, {
    fade: fadeError ? null : fadeNum,
    max: maxError ? null : maxNum,
  });

  return (
    <>
      <Card
        title={current ? `Basic chat overlay for ${current.name}` : 'Basic chat overlay'}
        subtitle={`Combined chat from every platform of this profile as a transparent ${IS_MAX ? 'web page to put in a scene' : 'OBS browser source'}.`}
        actions={<ProfileTag />}
      >
        <div className="stack">
          {studio && <DesignedOverlaysNote />}
          {(profiles?.length ?? 1) > 1 && (
            <p className="muted small">
              Each profile has its own overlay URL showing only its own chat. Switch profile in the top bar for another one.
            </p>
          )}
          <CopyField
            label="Overlay URL"
            value={url}
            secret
            help="Anyone with this link can read your chat, so keep it private. Rotate it if it leaks."
          />
          <div className="settings-grid" style={{ gap: 12 }}>
            <Field label="Fade messages after (seconds)" error={fadeError} help="Empty or 0 keeps messages on screen.">
              <TextInput className="number-input" inputMode="numeric" placeholder="0" value={fade} onValueChange={(v) => setFade(v.replace(/[^\d]/g, '').slice(0, 4))} />
            </Field>
            <Field label="Messages shown at once" error={maxError} help={`Default ${OVERLAY_DEFAULT_MAX}.`}>
              <TextInput
                className="number-input"
                inputMode="numeric"
                placeholder={String(OVERLAY_DEFAULT_MAX)}
                value={max}
                onValueChange={(v) => setMax(v.replace(/[^\d]/g, '').slice(0, 3))}
              />
            </Field>
          </div>
          <div>
            <ConfirmDialogButton
              size="sm"
              variant="ghost"
              question="Rotate the overlay URL?"
              consequence={`The URL in use now stops working for good, so the chat disappears from every ${IS_MAX ? 'web page source' : 'OBS browser source'} that has it until you paste the new URL in.`}
              confirmLabel="Rotate URL"
              onConfirm={rotate}
            >
              Rotate overlay URL
            </ConfirmDialogButton>
          </div>
        </div>
      </Card>
      <Card title={IS_MAX ? 'Add it to a scene' : 'Add it to OBS'}>
        <ol className="steps">
          <li>
            {IS_MAX ? (
              <>
                In the Studio, choose <strong>+ Add…</strong> → <strong>Web page</strong>.
              </>
            ) : (
              <>
                In OBS, add a source: <strong>+</strong> → <strong>Browser</strong>.
              </>
            )}
          </li>
          <li>Paste the overlay URL above into the URL field.</li>
          <li>
            Set the width to <strong>400–600</strong> and the height to <strong>600–1000</strong>, then position it on your scene.
          </li>
          <li>
            Options can also be added to the URL by hand: <code>&amp;fade=30</code> fades each message after 30 seconds,{' '}
            <code>&amp;max=15</code> limits how many are visible.
          </li>
        </ol>
      </Card>
    </>
  );
}
