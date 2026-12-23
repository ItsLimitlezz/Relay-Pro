// Relay Max, Settings › Health and logs (docs/relay-pro/ONE-APP.md, "New in Relay for Max"):
// one place for the server's own health and its logs. The Video group is what the dashboard card
// used to be (state, numbers, outputs, Restart video) with the engine's new numbers; the log
// view is Relay's own log and the video engine's, side by side under one switch, with addresses,
// keys and tokens masked by the server before they get here.
//
// Admins only (Settings is), and Relay Max only: Relay Pro has no such tab (SettingsPage.tsx).

import { useState } from 'react';
import { SYSTEM_LOGS_TAIL, type SystemLogsResponse } from '@shared/server-obs';
import { VIDEO, VIDEO_CAP } from '@shared/words';
import { api } from '../../api';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { ServerObsCard } from '../../components/ServerObsCard';
import { Spinner } from '../../components/Spinner';
import { Tabs } from '../../components/Tabs';
import { PRODUCT_NAME } from '../../edition';
import { useApi } from '../../state/hooks';

export type LogSource = 'relay' | 'video';
const SOURCES: { id: LogSource; label: string }[] = [
  { id: 'relay', label: 'Relay' },
  { id: 'video', label: VIDEO_CAP },
];
export const LOGS_MASKED_NOTE = 'Addresses, keys and tokens are masked.';

/** The lines of one log as text, or why there are none. */
export function logText(data: SystemLogsResponse, source: LogSource): { text: string; empty: string | null } {
  if (source === 'video') {
    if (data.video === null) return { text: '', empty: data.videoError ?? `The ${VIDEO} log can’t be read right now.` };
    return data.video.length > 0 ? { text: data.video.join('\n'), empty: null } : { text: '', empty: `The ${VIDEO} log is empty.` };
  }
  return data.relay.length > 0 ? { text: data.relay.join('\n'), empty: null } : { text: '', empty: 'Nothing has been logged since Relay started.' };
}

export interface LogsCardViewProps {
  data: SystemLogsResponse | undefined;
  error: string | null;
  loading: boolean;
  source: LogSource;
  onSource: (source: LogSource) => void;
  onRefresh: () => void;
}

export function LogsCardView({ data, error, loading, source, onSource, onRefresh }: LogsCardViewProps) {
  const shown = data ? logText(data, source) : null;
  return (
    <Card
      className="logs-card"
      title="Logs"
      subtitle={`The last ${SYSTEM_LOGS_TAIL} lines of ${PRODUCT_NAME}’s own log and of the ${VIDEO} log. ${LOGS_MASKED_NOTE}`}
      actions={
        <Button size="sm" variant="secondary" onClick={onRefresh} loading={loading && !!data}>
          Refresh
        </Button>
      }
    >
      <div className="stack">
        <Tabs tabs={SOURCES} value={source} onChange={(id) => onSource(id as LogSource)} idPrefix="logs" aria-label="Which log" />
        {error && (
          <p className="small text-warn" role="status">
            Couldn’t read the logs: {error}
          </p>
        )}
        {!data && !error && (
          <p className="muted" role="status">
            <Spinner size="sm" /> Reading the logs…
          </p>
        )}
        {shown &&
          (shown.empty ? (
            <p className="muted" role="status">
              {shown.empty}
            </p>
          ) : (
            <pre className="log-view" tabIndex={0} aria-label={source === 'video' ? `${VIDEO_CAP} log` : 'Relay log'}>
              {shown.text}
            </pre>
          ))}
      </div>
    </Card>
  );
}

function LogsCard() {
  const logs = useApi(() => api.systemLogs(), []);
  const [source, setSource] = useState<LogSource>('relay');
  return <LogsCardView data={logs.data} error={logs.error} loading={logs.loading} source={source} onSource={setSource} onRefresh={logs.reload} />;
}

export function HealthTab() {
  return (
    <>
      <ServerObsCard />
      <LogsCard />
    </>
  );
}
