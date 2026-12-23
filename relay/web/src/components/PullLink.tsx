import { useState } from 'react';
import { mediaSourceWhy, mediaSourceSettings, mediaSourceSettingsText, type PullLinkState } from '@shared/pull-links';
import { api, type PullLinkTarget } from '../api';
import { errorMessage } from '../state/errors';
import { useApi } from '../state/hooks';
import { Badge } from './Badge';
import { Button } from './Button';
import { ConfirmDialogButton } from './ConfirmDialog';
import { usePoll } from './GuestRoutes';
import { toast } from './Toast';
import { SrtLatencyNote, SrtUnavailable } from './SrtInfo';
import { Toggle } from './Toggle';
import { maskSrtUrl } from '@shared/srt';
import { copyText } from './utils';
import { IS_MAX } from '../edition';

/** How often the reader count is refreshed while the panel is on screen. */
export const PULL_POLL_MS = 3_000;

/** "2 of 2 watching" / "Nobody watching". */
export function readersText(s: Pick<PullLinkState, 'readers' | 'maxReaders'>): string {
  return s.readers === 0 ? 'Nobody watching' : `${s.readers} of ${s.maxReaders} watching`;
}

/** The three steps, with the link, for someone setting up OBS. */
export function pullStepsText(label: string, url: string): string {
  return [
    `Pull link for ${label} (keep it private: anyone with it can watch):`,
    url,
    IS_MAX ? 'A video program on another computer: add a media source, untick "Local File" and paste the link into "Input".' : 'OBS: Sources → + (Add) → Media Source → untick "Local File" → paste the link into "Input".',
    ...mediaSourceSettingsText('rtmp'),
    'VLC: Media → Open Network Stream → paste the link (VLC keeps about 1 s of network caching).',
  ].join('\n');
}

/** The SRT pull link with the OBS Media Source steps (lower delay than RTMP). */
export function srtPullStepsText(label: string, url: string): string {
  return [
    `${IS_MAX ? 'Pull' : 'SRT pull'} link for ${label} (${IS_MAX ? '' : 'lower delay; '}keep it private: anyone with it can watch):`,
    url,
    IS_MAX
      ? 'A video program on another computer: add a media source, untick "Local File", paste the link into "Input" and set "Input Format" to mpegts.'
      : 'OBS: Sources → + (Add) → Media Source → untick "Local File" → paste the link into "Input" → set "Input Format" to mpegts.',
    ...mediaSourceSettingsText('srt'),
    'latency= is in microseconds: 500000 (500 ms) suits the internet and can go lower on a good link (e.g. 300000); on the same LAN as Relay 150000 is enough.',
  ].join('\n');
}

/**
 * The OBS Media Source settings for a pull link, ready to copy, with the one-line why
 * (docs/PULL-LINK.md: measured with the real MediaMTX + FFmpeg).
 */
export function MediaSourceSettings({ kind, onCopy }: { kind: 'rtmp' | 'srt'; onCopy?: (text: string, what: string) => void }) {
  return (
    <div className="stack-sm media-source-settings" role="group" aria-label={kind === 'srt' ? 'Media Source settings for the SRT pull link' : 'Media Source settings for the pull link'}>
      <span className="small">
        <strong>Media Source settings (low delay)</strong> · <span className="muted">{mediaSourceWhy()}</span>
      </span>
      <dl className="small media-source-list">
        {mediaSourceSettings(kind).map((s) => (
          <div key={s.label} className="row">
            <dt>{s.label}</dt>
            <dd>
              {s.copy ? <code>{s.value}</code> : s.value}
              {s.copy && onCopy && (
                <Button size="sm" variant="ghost" onClick={() => onCopy(s.value, s.label)} aria-label={`Copy ${s.label}`}>
                  Copy
                </Button>
              )}
            </dd>
          </div>
        ))}
      </dl>
      <span className="small muted">After the feed is up, right-click the source → Restart, so it joins close to live.</span>
    </div>
  );
}

/** "Check your delay": the five-minute clock test from docs/PULL-LINK.md, in short. */
export function CheckYourDelay() {
  return (
    <details className="small check-delay">
      <summary>Check your delay (5 minutes)</summary>
      <ol className="pull-link-steps">
        <li>
          {IS_MAX
            ? 'Put a clock with tenths of a second in the picture (e.g. a web page with an online stopwatch).'
            : 'On the sending OBS, add a clock with tenths of a second to the canvas (e.g. a Browser Source with an online stopwatch).'}
        </li>
        <li>
          On the receiving machine, open the same pull link twice: in the Media Source with the settings above, and in{' '}
          <code>ffplay -fflags nobuffer -flags low_delay -framedrop "&lt;pull link&gt;"</code> (or VLC).
        </li>
        <li>Take one phone photo showing the sending {IS_MAX ? 'screen' : "OBS's preview"} and the receiving screen, and compare the clocks.</li>
      </ol>
      <p>
        ffplay close (under 1 s) but the Media Source seconds behind: the Media Source is buffering; restart it after the feed is up, or use a VLC Video
        Source. Both seconds behind: the delay is before Relay (the {IS_MAX ? "sender's" : "sending OBS's"} encoder or upload): try 1 s keyframes, no B-frames, a wired connection.
        Relay itself adds about 0 ms (measured).
      </p>
    </details>
  );
}

/**
 * "Pull link (OBS, VLC)" (docs/GUEST-FEEDS.md → Pull link): a plain RTMP address to paste into an OBS
 * Media Source or VLC, with its own read key. Admins switch it on/off, copy it and rotate the key;
 * everyone sees whether it's on and how many players are reading.
 */
/** What a new pull link does, for the dialog that asks first (`readers`: who is watching through it now). */
export function rotatePullLinkConsequence(readers: number): string {
  const watching = readers > 0 ? `${readers === 1 ? 'Whoever is watching through it now is' : `The ${readers} watching through it now are`} disconnected, and the` : 'The';
  return `${watching} old link stops working for good: everyone who had it needs the new one.`;
}

export function PullLinkPanel({ profileId, target, label, isAdmin }: { profileId: string; target: PullLinkTarget; label: string; isAdmin: boolean }) {
  const key = 'slot' in target ? `slot:${target.slot}` : `feed:${target.feed}`;
  const admin = useApi(() => (isAdmin ? api.pullLink(profileId, target) : Promise.resolve(null)), [profileId, key, isAdmin]);
  const all = useApi(() => (isAdmin ? Promise.resolve(null) : api.pullLinks(profileId)), [profileId, isAdmin]);
  usePoll(isAdmin ? admin.reload : all.reload, PULL_POLL_MS);
  const [busy, setBusy] = useState<string | null>(null);

  const state: PullLinkState | null | undefined = isAdmin
    ? admin.data
    : all.data
      ? 'slot' in target
        ? all.data.guestFeeds[target.slot]
        : all.data.feeds[target.feed]
      : undefined;
  if (!state) return null;
  if (!isAdmin && !state.enabled) return null;

  const info = admin.data;
  const run = async (what: string, fn: () => Promise<void>) => {
    setBusy(what);
    try {
      await fn();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };
  /** The same for what a dialog asked first: a failure is the dialog's to show (ConfirmDialogButton). */
  const confirmed = async (what: string, fn: () => Promise<void>) => {
    setBusy(what);
    try {
      await fn();
    } finally {
      setBusy(null);
    }
  };
  const copy = (text: string, what: string) =>
    run(`copy-${what}`, async () => {
      if (await copyText(text)) toast.success(`${what} copied. Keep it private: anyone with the link can watch.`);
      else toast.error("Couldn't copy here. Use HTTPS, or a browser that allows copying.");
    });
  /** A Media Source setting (no secret in it). */
  const copySetting = (text: string, what: string) =>
    void copyText(text).then((ok) => (ok ? toast.success(`${what} copied.`) : toast.error("Couldn't copy here. Use HTTPS, or a browser that allows copying.")));

  const masked = info?.url ? `${info.serverUrl}?key=••••••••` : null;
  const rotate = (
    <ConfirmDialogButton
      size="sm"
      variant="ghost"
      question={`New pull link for ${label}?`}
      consequence={rotatePullLinkConsequence(state.readers)}
      confirmLabel="Make a new link"
      onConfirm={() =>
        confirmed('rotate', async () => {
          await api.rotatePullLink(profileId, target);
          toast.warn('New pull link. The old one stopped working; copy the new one.');
          admin.reload();
        })
      }
    >
      Rotate key
    </ConfirmDialogButton>
  );

  return (
    <div className="pull-link" aria-label={`Pull link for ${label}`} role="group">
      <div className="row">
        <strong className="small">{IS_MAX ? 'Pull link (a video program on another computer)' : 'Pull link (OBS, VLC)'}</strong>
        {isAdmin && state.maxReaders > 0 && (
          <Toggle
            size="sm"
            checked={state.enabled}
            busy={busy === 'toggle'}
            aria-label={`Pull link for ${label}`}
            onChange={(on) =>
              void run('toggle', async () => {
                await api.setPullLink(profileId, target, on);
                admin.reload();
              })
            }
          />
        )}
        {state.enabled && (
          <Badge tone={state.readers > 0 ? 'success' : 'neutral'} dot pulse={state.readers > 0}>
            {readersText(state)}
          </Badge>
        )}
      </div>
      {isAdmin && state.maxReaders === 0 && <span className="small muted">Pull links are turned off on this server (PULL_LINK_MAX_READERS=0).</span>}
      {isAdmin && info?.url && (
        <>
          {/* Relay Max's RTMP port is never published (relay-max docs/GUIDE.md): from another device there is only the SRT link. */}
          {!IS_MAX && (
            <>
              <code className="small pull-link-url" title="The key is hidden here; Copy link copies the whole link.">
                {masked}
              </code>
              <div className="row">
                <Button size="sm" variant="primary" onClick={() => void copy(info.url!, 'Link')} loading={busy === 'copy-Link'}>
                  Copy link
                </Button>
                <Button size="sm" onClick={() => void copy(pullStepsText(label, info.url!), 'Link and steps')} loading={busy === 'copy-Link and steps'}>
                  Copy with steps
                </Button>
                {rotate}
              </div>
              <ol className="small pull-link-steps">
                <li>In OBS: Sources → + (Add) → Media Source.</li>
                <li>Untick “Local File”.</li>
                <li>Paste the link into “Input”, and set the rest as below. (VLC: Media → Open Network Stream.)</li>
              </ol>
              <MediaSourceSettings kind="rtmp" onCopy={copySetting} />
            </>
          )}
          <div className="stack-sm pull-link-srt" role="group" aria-label={`SRT pull link for ${label}`}>
            {!IS_MAX && <strong className="small">Lower delay: SRT pull link</strong>}
            {info.srtUrl ? (
              <>
                <code className="small pull-link-url" title="The key is hidden here; Copy SRT link copies the whole link.">
                  {maskSrtUrl(info.srtUrl)}
                </code>
                <div className="row">
                  <Button size="sm" variant="primary" onClick={() => void copy(info.srtUrl!, 'SRT link')} loading={busy === 'copy-SRT link'}>
                    Copy SRT link
                  </Button>
                  <Button size="sm" onClick={() => void copy(srtPullStepsText(label, info.srtUrl!), 'SRT link and steps')} loading={busy === 'copy-SRT link and steps'}>
                    Copy with steps
                  </Button>
                  {IS_MAX && rotate}
                </div>
                <ol className="small pull-link-steps">
                  <li>{IS_MAX ? 'In a video program on another computer: add a media source, untick “Local File”.' : 'In OBS: Sources → + (Add) → Media Source, untick “Local File”.'}</li>
                  <li>Paste the SRT link into “Input”.</li>
                  <li>Set “Input Format” to <code>mpegts</code>, and the rest as below.</li>
                </ol>
                <MediaSourceSettings kind="srt" onCopy={copySetting} />
                <SrtLatencyNote srt={info.srt} />
              </>
            ) : (
              <SrtUnavailable srt={info.srt} />
            )}
          </div>
          <CheckYourDelay />
          <span className="small text-warn">Anyone with this link can watch. Keep it private; rotate the key or switch it off to cut everyone off.</span>
        </>
      )}
    </div>
  );
}
