// Relay Max: the Video chip in Relay's header (docs/relay-pro/ONE-APP.md, "New in Relay for
// Max"). One of five words, for everyone, on every page: Running, Starting, Restarting, Stopped
// or Problem. For an admin it opens Settings › Health and logs, where the rest is. Nothing is
// shown while video is switched off, and nothing in Relay Pro (AppShell draws it in Relay Max only).
//
// It reads the same shared status as every other part (state/server-obs.ts): one request every
// 5 s for the whole page, none while the tab is hidden, none while video is off.

import { VIDEO_CHIP_HREF } from '@shared/shell';
import { VIDEO_CAP } from '@shared/words';
import { Link } from '../router';
import { useAuth } from '../state/auth';
import { useServerObs, videoChip, type VideoChipUi } from '../state/server-obs';
import { useServerObsOn } from '../state/shell';
import { StatusDot } from './StatusDot';
import { cx } from './utils';

export const VIDEO_CHIP_TO = VIDEO_CHIP_HREF;

export function VideoChipView({ ui, isAdmin }: { ui: VideoChipUi | null; isAdmin: boolean }) {
  if (!ui) return null;
  const said = `${VIDEO_CAP}: ${ui.label}`;
  const className = cx('live-pill', 'video-chip', ui.quiet && 'is-quiet', ui.tone === 'danger' && 'is-danger', ui.tone === 'warn' && 'is-warn');
  const body = (
    <>
      <StatusDot tone={ui.tone} pulse={ui.pulse} />
      <span className="video-chip-name">{VIDEO_CAP}</span>
      <span className="video-chip-state">{ui.label}</span>
    </>
  );
  return isAdmin ? (
    <Link to={VIDEO_CHIP_TO} className={className} title={`${said}. Open Health and logs`} aria-label={said}>
      {body}
    </Link>
  ) : (
    <span className={className} title={said} role="status" aria-label={said}>
      {body}
    </span>
  );
}

export function VideoChip() {
  const on = useServerObsOn();
  const snap = useServerObs(on);
  const { isAdmin } = useAuth();
  return <VideoChipView ui={on ? videoChip(snap.data) : null} isAdmin={isAdmin} />;
}
