// Settings › Video (Relay Max, admins): what a person needs of the video engine's own settings, in
// Relay. The state and Restart video; the picture size and frame rate, the encoder, the sound, what
// a recording is written as and the vertical canvas, read from the engine and saved to it
// (GET/PUT /api/system/video).
//
// Nothing here stops a show or a recording. A change that needs one stopped is said before Save, the
// engine refuses it too (its words are shown as they are), and nothing changes until a person stops it. The vertical canvas switch applies at once and asks first while the vertical is sent.

import { useEffect, useState, type FormEvent } from 'react';
import { SERVER_OBS_PATH, SERVER_OBS_PRODUCT, type ServerObsStatus } from '@shared/server-obs';
import type { SessionStatus } from '@shared/types';
import { VERTICAL_OFF_CONFIRM_CODE, VERTICAL_OFF_QUESTION, VIDEO_SETTINGS_LATER, VIDEO_SETTINGS_TOO_OLD, type VideoSettings, type VideoSettingsChange, type VideoSettingsSaved } from '@shared/video-settings';
import { SWITCHER, VIDEO, VIDEO_CAP } from '@shared/words';
import { api } from '../../api';
import { Badge } from '../../components/Badge';
import { Button, buttonClass } from '../../components/Button';
import { Card } from '../../components/Card';
import { ConfirmButton } from '../../components/ConfirmButton';
import { Field } from '../../components/Field';
import { Select } from '../../components/Select';
import { restartServerObs, useFedStatus, useProfileName } from '../../components/ServerObsCard';
import { Spinner } from '../../components/Spinner';
import { TextInput } from '../../components/TextInput';
import { toast } from '../../components/Toast';
import { Toggle } from '../../components/Toggle';
import { cx } from '../../components/utils';
import { errorMessage, isApiError } from '../../state/errors';
import {
  bothFormatsWarning,
  outputSending,
  profileWords,
  refreshServerObs,
  restartQuestion,
  SERVER_OBS_STATE_UI,
  serverObsAlert,
  serverObsHealth,
  serverObsLoading,
  serverObsUiState,
  serverObsWarning,
  supportedSetupNote,
  useServerObs,
  type ServerObsSnapshot,
} from '../../state/server-obs';
import {
  CHANNEL_OPTIONS,
  digits,
  encoderName,
  fpsOptions,
  lockedNote,
  PRESET_OPTIONS,
  SAMPLE_RATE_OPTIONS,
  stopNeeded,
  videoChange,
  videoForm,
  videoFormErrors,
  withCurrent,
  type VideoForm,
} from './video-form';

export const SOUND_AFTER_RESTART = `The sound change is saved. It applies after Restart ${VIDEO}.`;

export function VideoTab() {
  const snap = useServerObs();
  const profileName = useProfileName();
  const status = snap.data;
  const fedStatus = useFedStatus(status?.enabled ? status.profileId : null);
  const running = status?.state === 'running';
  // Read when the tab opens, and again each time video comes (back) up: a restart is when the sound applies.
  const [settings, setSettings] = useState<VideoSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [round, setRound] = useState(0);
  const since = status?.since ?? null;
  useEffect(() => {
    if (!running) return;
    let active = true;
    setLoading(true);
    api
      .videoSettings()
      .then((s) => {
        if (!active) return;
        setSettings(s);
        setError(null);
      })
      .catch((err: unknown) => {
        if (active) setError(errorMessage(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [running, since, round]);

  const save = async (change: VideoSettingsChange): Promise<VideoSettingsSaved> => {
    const saved = await api.putVideoSettings(change);
    if (saved.settings) setSettings(saved.settings);
    else setRound((n) => n + 1);
    void refreshServerObs(); // the vertical canvas, as the status says it
    return saved;
  };

  return (
    <>
      <VideoStateCard snap={snap} profileName={profileName} fedStatus={fedStatus} onRestart={restartServerObs} onRetry={() => void refreshServerObs()} />
      <VideoSettingsCard
        status={status}
        settings={running ? settings : null}
        error={running ? error : null}
        loading={loading}
        onRetry={() => setRound((n) => n + 1)}
        onSave={save}
        onStale={() => setRound((n) => n + 1)}
      />
    </>
  );
}

// ---------------------------------------------------------------------------
// The state, the profile the Switcher feeds, Restart video
// ---------------------------------------------------------------------------

export interface VideoStateCardProps {
  snap: ServerObsSnapshot;
  profileName: (id: string) => string | null;
  fedStatus?: SessionStatus | null;
  onRestart: () => void | Promise<unknown>;
  onRetry: () => void;
  now?: number;
}

export function VideoStateCard({ snap, profileName, fedStatus = null, onRestart, onRetry, now = Date.now() }: VideoStateCardProps) {
  if (!snap.available) return null; // this server has no engine
  const status = snap.data;
  const subtitle = `${SERVER_OBS_PRODUCT}: the picture is put together on the server itself, in the ${SWITCHER}.`;
  if (!status) {
    return (
      <Card title={VIDEO_CAP} subtitle={subtitle}>
        {snap.error ? (
          <p className="small muted" role="alert">
            Couldn’t read the {VIDEO} status: {snap.error}{' '}
            <Button size="sm" onClick={onRetry}>
              Try again
            </Button>
          </p>
        ) : (
          <div className="row muted" role="status">
            <Spinner size="sm" /> Loading…
          </div>
        )}
      </Card>
    );
  }
  const ui = SERVER_OBS_STATE_UI[serverObsLoading(status, now) ? 'starting' : serverObsUiState(status, now)];
  const alert = serverObsAlert(status, now);
  const warning = serverObsWarning(status, now);
  return (
    <Card
      title={VIDEO_CAP}
      subtitle={subtitle}
      actions={
        <Badge tone={ui.tone} dot pulse={ui.pulse}>
          {ui.label}
        </Badge>
      }
    >
      <div className="stack">
        {snap.error && (
          <p className="small text-warn" role="status">
            Couldn’t refresh: {snap.error}. Showing the last known status.
          </p>
        )}
        <p className={cx('small', alert ? 'text-danger' : warning ? 'text-warn' : 'muted')} role={alert ? 'alert' : 'status'}>
          {serverObsHealth(status, now)}
        </p>
        {status.enabled && (
          <>
            <p className="small muted" data-testid="video-fed-profile">
              The {SWITCHER} feeds {profileWords(status.profileId, profileName)}’s landscape and vertical inputs.
            </p>
            <div className="row">
              <ConfirmButton size="sm" variant={alert ? 'primary' : 'secondary'} confirmLabel={restartQuestion(status, fedStatus)} onConfirm={onRestart}>
                Restart {VIDEO}
              </ConfirmButton>
              <a className={buttonClass('secondary', 'sm')} href={SERVER_OBS_PATH}>
                Open the {SWITCHER}
              </a>
            </div>
          </>
        )}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// The engine's settings
// ---------------------------------------------------------------------------

export interface VideoSettingsCardProps {
  /** The engine's status as the page has it (what is being sent now, the renderer); null while unknown. */
  status: ServerObsStatus | null;
  /** The engine's settings; null while they are not read (video not running, loading, or an error). */
  settings: VideoSettings | null;
  error: string | null;
  loading: boolean;
  onRetry: () => void;
  onSave: (change: VideoSettingsChange) => Promise<VideoSettingsSaved>;
  /** A save was refused: what the page holds may be old, read it again. */
  onStale: () => void;
  /** Tests: the form as it starts. */
  initialForm?: Partial<VideoForm>;
}

const TITLE = 'Picture, encoder, sound and recording';
export const RECORDING_NEXT = 'A change applies to the next recording.';
export const RECORDING_QUALITY_ADVANCED = 'The recording’s quality is set up in Advanced output mode, so it can’t be changed here.';

export function VideoSettingsCard({ status, settings, error, loading, onRetry, onSave, onStale, initialForm }: VideoSettingsCardProps) {
  const [form, setForm] = useState<VideoForm | null>(settings ? { ...videoForm(settings), ...initialForm } : null);
  const [saving, setSaving] = useState(false);
  const [switching, setSwitching] = useState(false);
  // The question shown before the vertical canvas goes off (null: not asked): the page's own when it
  // knows the vertical is sent, the server's when the server asked.
  const [askOff, setAskOff] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // New settings from the engine (first read, a restart, a read after a refused save): the form starts
  // from them, unless the person has changes in it that are not saved. Those are theirs to keep or Reset.
  const [seen, setSeen] = useState<VideoSettings | null>(settings);
  if (settings !== seen) {
    setSeen(settings);
    const edited = form !== null && seen !== null && videoChange(form, seen).groups.length > 0;
    if (!settings) setForm(null);
    else if (!edited) setForm({ ...videoForm(settings), ...(seen === null ? initialForm : {}) });
  }

  if (!settings || !form) {
    const off = status !== null && status.state !== 'running';
    return (
      <Card title={TITLE} subtitle={`What ${VIDEO} draws and sends.`}>
        {off ? (
          <p className="small muted" role="status">
            These settings are read from {VIDEO} while it runs. {status.state === 'starting' ? `${VIDEO_CAP} is starting.` : `${VIDEO_CAP} is not running.`}
          </p>
        ) : error === VIDEO_SETTINGS_TOO_OLD ? (
          // An engine from before these settings: a fact, with what comes next. Trying again changes nothing.
          <p className="small muted" role="status" data-testid="video-settings-too-old">
            {VIDEO_SETTINGS_TOO_OLD} {VIDEO_SETTINGS_LATER}
          </p>
        ) : error ? (
          <p className="small text-warn" role="alert">
            Couldn’t read the {VIDEO} settings: {error}{' '}
            <Button size="sm" onClick={onRetry} loading={loading}>
              Try again
            </Button>
          </p>
        ) : (
          <div className="row muted" role="status">
            <Spinner size="sm" /> Reading the {VIDEO} settings…
          </div>
        )}
      </Card>
    );
  }

  // What is being sent and recorded, as the status says it now (read every 5 s); else as it was when the settings were read.
  const live = status?.state === 'running' ? status.health : undefined;
  const sending = live
    ? { landscape: outputSending(live.outputs.landscape), vertical: outputSending(live.outputs.vertical), recording: live.record ? live.record.active : settings.sending.recording }
    : settings.sending;
  const errors = videoFormErrors(form, settings);
  const { change, groups } = videoChange(form, settings);
  const blocked = stopNeeded(groups, settings, sending);
  const dirty = groups.length > 0;
  const invalid = Object.keys(errors).length > 0;
  const advanced = settings.encoder.mode === 'advanced';
  const x264 = settings.encoder.id === 'x264' || settings.encoder.id === 'obs_x264';
  const set = (patch: Partial<VideoForm>): void => {
    setForm({ ...form, ...patch });
    setFormError(null);
  };
  const reset = (): void => {
    setForm(videoForm(settings));
    setFormError(null);
  };

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!dirty || invalid || blocked.length > 0 || saving) return;
    setSaving(true);
    setFormError(null);
    try {
      const saved = await onSave(change);
      // Saved: the form is the engine's settings again (its own reading of them, when it gave one).
      setForm(saved.settings ? videoForm(saved.settings) : form);
      setNote(saved.restartNeeded ? SOUND_AFTER_RESTART : null);
      toast.success(`${VIDEO_CAP} settings saved.`);
    } catch (err) {
      // The engine's own words: which change needs the show stopped, or which value it won't take.
      setFormError(`${errorMessage(err)} Nothing was changed.`);
      onStale();
    } finally {
      setSaving(false);
    }
  };

  const vertical = settings.vertical;
  const recording = settings.recording;
  // `asked`: the person saw the question and said yes. Without it the server asks when the vertical
  // is being sent, even where this page did not know (a show that started a moment ago).
  const switchVertical = async (enabled: boolean, asked = false): Promise<void> => {
    setAskOff(null);
    setSwitching(true);
    try {
      await onSave({ vertical: { enabled }, ...(asked ? { confirm: true } : {}) });
      toast.success(enabled ? 'The vertical canvas is on.' : 'The vertical canvas is off.');
    } catch (err) {
      if (isApiError(err, 409, VERTICAL_OFF_CONFIRM_CODE)) setAskOff(errorMessage(err) || VERTICAL_OFF_QUESTION);
      else toast.error(errorMessage(err));
      onStale();
    } finally {
      setSwitching(false);
    }
  };
  const health = status?.state === 'running' ? (status.health ?? null) : null;
  // Without a graphics card: the engine's own warning while the canvas is on, else what Relay knows of it.
  const verticalNote = vertical ? vertical.warning || bothFormatsWarning(health) || supportedSetupNote(health) : null;
  const locked = lockedNote(settings, sending);

  return (
    <Card title={TITLE} subtitle={`What ${VIDEO} draws and sends. Saved in ${VIDEO} itself.`}>
      <form className="stack" onSubmit={(e) => void submit(e)} noValidate aria-label={`${VIDEO_CAP} settings`}>
        {locked && (
          <p className="alert alert-warn small" role="status" data-testid="video-locked">
            {locked}
          </p>
        )}
        <fieldset className="stack-sm video-group">
          <legend>Picture</legend>
          <div className="video-pair">
            <Field label="Canvas width" error={errors.baseWidth}>
              <TextInput className="number-input" inputMode="numeric" autoComplete="off" value={form.baseWidth} onValueChange={(v) => set({ baseWidth: digits(v) })} disabled={saving} />
            </Field>
            <Field label="Canvas height" error={errors.baseHeight}>
              <TextInput className="number-input" inputMode="numeric" autoComplete="off" value={form.baseHeight} onValueChange={(v) => set({ baseHeight: digits(v) })} disabled={saving} />
            </Field>
          </div>
          <div className="video-pair">
            <Field label="Output width" error={errors.outputWidth} help="The size that is sent. Smaller than the canvas means the picture is scaled down.">
              <TextInput className="number-input" inputMode="numeric" autoComplete="off" value={form.outputWidth} onValueChange={(v) => set({ outputWidth: digits(v) })} disabled={saving} />
            </Field>
            <Field label="Output height" error={errors.outputHeight}>
              <TextInput className="number-input" inputMode="numeric" autoComplete="off" value={form.outputHeight} onValueChange={(v) => set({ outputHeight: digits(v) })} disabled={saving} />
            </Field>
          </div>
          <Field label="Frame rate">
            <Select options={fpsOptions(settings.video)} value={form.fps} onValueChange={(fps) => set({ fps })} disabled={saving} />
          </Field>
        </fieldset>

        <fieldset className="stack-sm video-group">
          <legend>Encoder</legend>
          <dl className="kv">
            <dt>Encoder</dt>
            <dd>{encoderName(settings.encoder.id)}</dd>
            {settings.encoder.keyframeSec !== null && (
              <>
                <dt>Keyframes</dt>
                <dd>Every {settings.encoder.keyframeSec} s</dd>
              </>
            )}
          </dl>
          {advanced ? (
            <p className="small muted" role="status">
              The encoder is set up in Advanced output mode, so its bitrate and preset can’t be changed here.
            </p>
          ) : (
            <div className="video-pair">
              <Field label="Bitrate (kbps)" error={errors.bitrateKbps} help="6000 or less suits every platform for landscape.">
                <TextInput className="number-input" inputMode="numeric" autoComplete="off" value={form.bitrateKbps} onValueChange={(v) => set({ bitrateKbps: digits(v) })} disabled={saving} />
              </Field>
              {x264 && (
                <Field label="Preset" help="Faster presets use less CPU for a little less quality.">
                  <Select options={withCurrent(PRESET_OPTIONS, form.preset)} value={form.preset} onValueChange={(preset) => set({ preset })} disabled={saving} />
                </Field>
              )}
            </div>
          )}
        </fieldset>

        <fieldset className="stack-sm video-group">
          <legend>Sound</legend>
          <div className="video-pair">
            <Field label="Sample rate">
              <Select options={withCurrent(SAMPLE_RATE_OPTIONS, form.sampleRate, (v) => `${v} Hz`)} value={form.sampleRate} onValueChange={(sampleRate) => set({ sampleRate })} disabled={saving} />
            </Field>
            <Field label="Channels">
              <Select options={withCurrent(CHANNEL_OPTIONS, form.channels, (v) => `${v} channels`)} value={form.channels} onValueChange={(channels) => set({ channels })} disabled={saving} />
            </Field>
          </div>
          <p className="small muted">A change to the sound applies after Restart {VIDEO}.</p>
        </fieldset>

        {recording && (
          <fieldset className="stack-sm video-group">
            <legend>Recording</legend>
            <div className="video-pair">
              <Field label="Recording format">
                <Select options={withCurrent(recording.formats, form.recFormat)} value={form.recFormat} onValueChange={(recFormat) => set({ recFormat })} disabled={saving} />
              </Field>
              {recording.quality !== null && (
                <Field label="Recording quality">
                  <Select options={withCurrent(recording.qualities, form.recQuality)} value={form.recQuality} onValueChange={(recQuality) => set({ recQuality })} disabled={saving} />
                </Field>
              )}
            </div>
            <p className="small muted" data-testid="video-recording-note">
              {RECORDING_NEXT}
              {recording.quality === null ? ` ${RECORDING_QUALITY_ADVANCED}` : ''}
            </p>
          </fieldset>
        )}

        {vertical && (
          <fieldset className="stack-sm video-group">
            <legend>Vertical canvas</legend>
            <Toggle
              checked={vertical.enabled}
              onChange={(on) => (!on && sending.vertical ? setAskOff(VERTICAL_OFF_QUESTION) : void switchVertical(on))}
              busy={switching}
              disabled={saving}
              label="Vertical canvas"
              aria-describedby="video-vertical-help"
            />
            <p id="video-vertical-help" className="small muted">
              {vertical.enabled ? `On: the ${SWITCHER} draws a vertical picture of its own.` : `Off: the ${SWITCHER} draws the landscape picture only.`} The switch applies at once.
            </p>
            {askOff && (
              <div
                className="alert alert-warn"
                role="alertdialog"
                aria-label="Confirm turning off the vertical canvas"
                aria-describedby="video-vertical-off-question"
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setAskOff(null);
                }}
              >
                <p id="video-vertical-off-question">{askOff}</p>
                <div className="row">
                  <Button size="sm" variant="danger" loading={switching} onClick={() => void switchVertical(false, true)}>
                    Turn off
                  </Button>
                  {/* Focus goes to the safe answer: Enter or Space on arrival changes nothing. */}
                  <Button size="sm" variant="ghost" autoFocus onClick={() => setAskOff(null)}>
                    Cancel
                  </Button>
                </div>
              </div>
            )}
            {verticalNote && (
              <p className="small text-warn" role="status" data-testid="video-vertical-note">
                {verticalNote}
              </p>
            )}
            <div className="video-pair">
              <Field label="Vertical width" error={errors.verticalWidth}>
                <TextInput className="number-input" inputMode="numeric" autoComplete="off" value={form.verticalWidth} onValueChange={(v) => set({ verticalWidth: digits(v) })} disabled={saving} />
              </Field>
              <Field label="Vertical height" error={errors.verticalHeight}>
                <TextInput className="number-input" inputMode="numeric" autoComplete="off" value={form.verticalHeight} onValueChange={(v) => set({ verticalHeight: digits(v) })} disabled={saving} />
              </Field>
            </div>
          </fieldset>
        )}

        {blocked.length > 0 && (
          <div className="alert alert-warn" role="alert" data-testid="video-stop-needed">
            {blocked.map((line) => (
              <p key={line}>{line}</p>
            ))}
            <p className="small">Nothing is saved until then, and nothing here stops the show or the recording.</p>
          </div>
        )}
        {/* Once the page says itself what needs the show stopped, the refused save has nothing to add. */}
        {formError && blocked.length === 0 && (
          <div className="alert alert-danger" role="alert" data-testid="video-save-error">
            {formError}
          </div>
        )}
        {note && (
          <p className="alert small" role="status" data-testid="video-restart-note">
            {note}
          </p>
        )}
        <div className="form-actions">
          <Button type="submit" variant="primary" loading={saving} disabled={!dirty || invalid || blocked.length > 0}>
            Save
          </Button>
          <Button type="button" variant="ghost" onClick={reset} disabled={!dirty || saving}>
            Reset
          </Button>
        </div>
      </form>
    </Card>
  );
}
