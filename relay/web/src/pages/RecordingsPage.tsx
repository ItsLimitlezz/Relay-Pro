// The Recordings page (Relay Max, item V): what Record on the dashboard has recorded, for admins
// and operators. Name, date, length and size of each file, Download, and for an admin Delete
// (asked first: it is for good). The disk's free space is on top, with a warning when it runs low.
//
// The files are the video engine's; Relay lists them and passes a download through without
// keeping it (GET/DELETE /api/system/recordings…). A download is a plain link, so the browser
// saves it itself, shows its own progress and can resume.

import { useState } from 'react';
import { RECORDINGS_LATER, RECORDINGS_TOO_OLD, recordingsLowSpace, type Recording, type RecordingsResponse } from '@shared/recordings';
import { SWITCHER, VIDEO } from '@shared/words';
import { api } from '../api';
import { Badge } from '../components/Badge';
import { Button, buttonClass } from '../components/Button';
import { Card } from '../components/Card';
import { ConfirmDialogButton } from '../components/ConfirmDialog';
import { EmptyState } from '../components/EmptyState';
import { formatDateTime, formatDuration, plural } from '../components/format';
import { usePoll } from '../components/GuestRoutes';
import { Spinner } from '../components/Spinner';
import { toast } from '../components/Toast';
import { formatBytes } from '../state/assets';
import { useAuth } from '../state/auth';
import { useApi } from '../state/hooks';
import './settings/admin.css';

/** How often the list is read again while the page is open: a recording that was just stopped shows up by itself. */
export const RECORDINGS_POLL_MS = 10_000;

/** Where a recording is downloaded from: its name as one path segment. */
export function recordingHref(name: string): string {
  return `/api/system/recordings/${encodeURIComponent(name)}`;
}

/** "1:02:03" or "02:03"; a dash when the engine could not read the length. */
export function recordingLength(r: Pick<Recording, 'duration' | 'recording'>): string {
  if (r.recording) return 'Recording…';
  return r.duration === null ? '—' : formatDuration(r.duration);
}

/** "12.4 GB free of 250 GB", or what is known of it. */
export function freeSpaceText(list: Pick<RecordingsResponse, 'freeBytes' | 'totalBytes'>): string | null {
  if (list.freeBytes === null) return null;
  return list.totalBytes === null ? `${formatBytes(list.freeBytes)} free` : `${formatBytes(list.freeBytes)} free of ${formatBytes(list.totalBytes)}`;
}

export const LOW_SPACE_TEXT = 'The disk is nearly full. A recording stops when there is no room left: download what you want to keep, then delete it here.';
/** What deleting a recording does, for the dialog that asks first. */
export const DELETE_RECORDING_CONSEQUENCE = 'The file is deleted from this server for good. Download it first if you want to keep it.';

export default function RecordingsPage() {
  const { isAdmin } = useAuth();
  const list = useApi(() => api.recordings(), []);
  usePoll(() => {
    if (document.visibilityState !== 'hidden') list.reload();
  }, RECORDINGS_POLL_MS);
  const [deleting, setDeleting] = useState<string | null>(null);
  const remove = async (name: string): Promise<void> => {
    setDeleting(name);
    // Asked in a dialog first, and a failure is shown there (ConfirmDialogButton).
    try {
      await api.deleteRecording(name);
      toast.success('Recording deleted.');
    } finally {
      setDeleting(null);
      list.reload();
    }
  };
  return <RecordingsView list={list.data ?? null} error={list.error} loading={list.loading} isAdmin={isAdmin} deleting={deleting} onReload={list.reload} onDelete={remove} />;
}

export interface RecordingsViewProps {
  list: RecordingsResponse | null;
  error: string | null;
  loading: boolean;
  isAdmin: boolean;
  /** The recording being deleted right now. */
  deleting: string | null;
  onReload: () => void;
  /** Rejects when the recording couldn't be deleted: the dialog that asked shows why. */
  onDelete: (name: string) => Promise<void>;
}

export function RecordingsView({ list, error, loading, isAdmin, deleting, onReload, onDelete }: RecordingsViewProps) {
  const free = list ? freeSpaceText(list) : null;
  const low = list ? recordingsLowSpace(list.freeBytes) : false;
  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Recordings</h1>
          <p>What Record on the dashboard has recorded, kept on this server.</p>
        </div>
        <Button size="sm" onClick={onReload} loading={loading && list !== null}>
          Refresh
        </Button>
      </div>
      {low && (
        <div className="alert alert-warn" role="alert" data-testid="recordings-low-space">
          <strong>{free}.</strong> {LOW_SPACE_TEXT}
        </div>
      )}
      <Card
        className="recordings-card"
        title={list ? plural(list.recordings.length, 'recording') : 'Recordings'}
        subtitle={free && !low ? <span data-testid="recordings-free">{free}</span> : undefined}
        flush={!!list && list.recordings.length > 0}
      >
        {!list ? (
          error === RECORDINGS_TOO_OLD ? (
            // An engine from before it could list its recordings: a fact, with what comes next. Trying again changes nothing.
            <EmptyState title={`Not with this version of ${VIDEO}`} description={`${RECORDINGS_TOO_OLD} ${RECORDINGS_LATER}`} />
          ) : error ? (
            <EmptyState
              title="Couldn’t read the recordings"
              description={error}
              action={
                <Button onClick={onReload} loading={loading}>
                  Try again
                </Button>
              }
            />
          ) : (
            <div className="row muted" role="status">
              <Spinner size="sm" /> Reading the recordings…
            </div>
          )
        ) : (
          <>
            {/* The last list, empty or not, is said to be the last one: "No recordings yet" alone would claim it is current. */}
            {error && (
              <p className="small text-warn recordings-stale" role="status" data-testid="recordings-stale">
                Couldn’t refresh: {error.replace(/\.$/, '')}. Showing the last list.
              </p>
            )}
            {list.recordings.length === 0 ? (
              <EmptyState title="No recordings yet" description={`Press Record on the dashboard to record what the ${SWITCHER} sends. The recording is listed here once it is stopped.`} />
            ) : (
              <ul className="item-list recordings-list" aria-label="Recordings">
                {list.recordings.map((r) => (
                  <li key={r.name} className="item-row recording-row" data-testid="recording-row">
                    <div className="item-main">
                      <div className="item-text">
                        <div className="item-title">
                          <span className="recording-name">{r.name}</span>
                          {r.recording && (
                            <Badge tone="live" dot pulse>
                              Recording
                            </Badge>
                          )}
                        </div>
                        <div className="item-sub">
                          <span>{formatDateTime(r.created, 'Date unknown')}</span>
                          <span>{recordingLength(r)}</span>
                          <span>{formatBytes(r.size)}</span>
                        </div>
                      </div>
                    </div>
                    <div className="item-actions">
                      {r.recording ? (
                        <span className="small muted">Stop the recording to download it.</span>
                      ) : (
                        <>
                          <a className={buttonClass('secondary', 'sm')} href={recordingHref(r.name)} download={r.name}>
                            Download
                          </a>
                          {isAdmin && (
                            <ConfirmDialogButton
                              size="sm"
                              variant="danger"
                              aria-label={`Delete ${r.name}`}
                              question={`Delete "${r.name}"?`}
                              consequence={DELETE_RECORDING_CONSEQUENCE}
                              confirmLabel="Delete recording"
                              disabled={deleting !== null && deleting !== r.name}
                              onConfirm={() => onDelete(r.name)}
                            >
                              Delete
                            </ConfirmDialogButton>
                          )}
                        </>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Card>
      <p className="small muted">
        Recordings are made by {VIDEO} on this server and stay here until an administrator deletes them.
      </p>
    </div>
  );
}
