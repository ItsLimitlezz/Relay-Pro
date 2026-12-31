import { useEffect } from 'react';
import { REPO_URL, sourceUrl } from '@shared/shell';
import type { TranscodeCapabilities } from '@shared/api';
import type { StudioStatusResponse } from '@shared/studio-status';
import { EDITION, IS_MAX, PRODUCT_NAME } from '../../edition';
import { api } from '../../api';
import { Badge } from '../../components/Badge';
import { Card } from '../../components/Card';
import { useApi } from '../../state/hooks';
import { transcodeSummary } from './settings-helpers';
import { STUDIO_STATUS_POLL_MS, studioStatusLine, studioStatusSettling } from './studio-status';

/** Docs in the repository, shown as links (REPO_URL). */
export const DOC_LINKS: { path: string; label: string }[] = [
  { path: 'README.md', label: 'Overview and quick start' },
  { path: 'relay/docs/INSTALL-TRUENAS.md', label: 'Installing on TrueNAS' },
  ...(IS_MAX ? [] : [{ path: 'relay/docs/OBS-SETUP.md', label: 'OBS setup (landscape + Aitum Vertical)' }]),
  { path: 'relay/docs/PLATFORMS.md', label: 'Platform notes and developer apps' },
  { path: 'relay/docs/SECURITY.md', label: 'Security, HTTPS and port forwarding' },
  { path: 'relay/docs/ARCHITECTURE.md', label: 'How it works' },
];

/** While the startup probe runs, ask again this often. */
const PROBING_POLL_MS = 3000;

export function AboutTab({ version }: { version: string | null }) {
  return (
    <Card title={PRODUCT_NAME} subtitle={`Self-hosted multistreaming, overlays and shows: one ${IS_MAX ? 'screen' : 'OBS'}, every platform.`}>
      <div className="stack">
        <dl className="kv kv-start">
          <dt>Version</dt>
          <dd className="mono">{version ?? '—'}</dd>
          <dt>License</dt>
          <dd>
            AGPL-3.0 ·{' '}
            <a href={sourceUrl(EDITION)} target="_blank" rel="noreferrer">
              Source code
            </a>
          </dd>
          <dt>Transcoding</dt>
          <dd>
            <TranscodeCapabilitiesLine />
          </dd>
          <dt>Overlays and shows</dt>
          <dd>
            <StudioStatusRow />
          </dd>
        </dl>
        <div className="stack-sm">
          <h3>Documentation</h3>
          <p className="muted small">On GitHub:</p>
          <ul className="steps">
            {DOC_LINKS.map((d) => (
              <li key={d.path}>
                <a href={`${REPO_URL}/blob/main/${d.path}`} target="_blank" rel="noreferrer">
                  {d.label}
                </a>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Card>
  );
}

/** Loads the capability probe result (polling while it is still running) and shows it. */
function TranscodeCapabilitiesLine() {
  const caps = useApi(() => api.transcodeCapabilities(), []);
  const probing = caps.data?.state === 'probing';
  const { reload } = caps;
  useEffect(() => {
    if (!probing) return;
    const timer = setTimeout(reload, PROBING_POLL_MS);
    return () => clearTimeout(timer);
  }, [probing, caps.data, reload]);
  return <TranscodeCapabilitiesView caps={caps.data ?? null} error={caps.error} />;
}

/** Read-only: "Supported encoders — H.264: … · HEVC: … · AV1: …". */
export function TranscodeCapabilitiesView({ caps, error }: { caps: TranscodeCapabilities | null; error: string | null }) {
  const text = caps ? transcodeSummary(caps) : error ? `Couldn't check: ${error}` : 'Checking which encoders work…';
  return (
    <div className="stack-sm">
      <span>
        Supported encoders — <span className="mono">{text}</span>
      </span>
      {caps?.state === 'ready' && (
        <span className="muted small">
          Tested on this machine at startup ({caps.cpu.cores} CPU threads). Transcoding is set up in Settings → Transcoding and per destination.
        </span>
      )}
    </div>
  );
}

/** Loads the Studio's state (asking again while it starts or restarts) and shows it. */
function StudioStatusRow() {
  const studio = useApi(() => api.studioStatus(), []);
  const settling = studioStatusSettling(studio.data);
  const { reload } = studio;
  useEffect(() => {
    if (!settling) return;
    const timer = setTimeout(reload, STUDIO_STATUS_POLL_MS);
    return () => clearTimeout(timer);
  }, [settling, studio.data, reload]);
  return <StudioStatusView status={studio.data ?? null} error={studio.error} />;
}

/** Read-only: whether the overlays and shows run, and what to do when they don't. */
export function StudioStatusView({ status, error }: { status: StudioStatusResponse | null; error: string | null }) {
  if (!status) return <span className="muted">{error ? `Couldn't check: ${error}` : 'Checking…'}</span>;
  const line = studioStatusLine(status);
  return (
    <div className="stack-sm" data-testid="studio-status">
      <span>
        <Badge tone={line.tone} dot>
          {line.label}
        </Badge>
      </span>
      {line.detail && <span className="muted small">{line.detail}</span>}
    </div>
  );
}
