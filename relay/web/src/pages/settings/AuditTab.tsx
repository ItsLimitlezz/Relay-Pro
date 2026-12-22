import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { EmptyState } from '../../components/EmptyState';
import { formatDateTime } from '../../components/format';
import { Spinner } from '../../components/Spinner';
import { toast } from '../../components/Toast';
import { errorMessage } from '../../state/errors';
import {
  AUDIT_FILTERS,
  AUDIT_SOURCE_LABEL,
  fetchStudioAudit,
  loadAudit,
  loadOlderAudit,
  mergeAudit,
  type AuditFetchers,
  type AuditFilter,
  type AuditState,
} from './audit-merge';
import { AUDIT_PAGE_SIZE } from './settings-helpers';

const FETCHERS: AuditFetchers = { relay: (limit, before) => api.audit(limit, before), studio: (limit, cursor) => fetchStudioAudit(limit, cursor) };

export interface AuditViewProps {
  /** What was read of the two logs; undefined until the first answer. */
  state: AuditState | undefined;
  /** Why the first load failed, when it did. */
  error: string | null;
  loading: boolean;
  filter: AuditFilter;
  onFilter: (next: AuditFilter) => void;
  loadingMore: boolean;
  onLoadMore: () => void;
  onRefresh: () => void;
}

/**
 * The audit log as drawn: Relay's entries and the Studio's (overlays and shows) in one list,
 * newest first. Everything from either log is drawn as text.
 */
export function AuditView({ state, error, loading, filter, onFilter, loadingMore, onLoadMore, onRefresh }: AuditViewProps) {
  let body;
  if (!state) {
    body = error ? (
      <EmptyState
        title="Couldn't load the audit log"
        description={error}
        action={
          <Button onClick={onRefresh} loading={loading}>
            Try again
          </Button>
        }
      />
    ) : (
      <div className="row muted list-empty">
        <Spinner size="sm" /> Loading…
      </div>
    );
  } else {
    const view = mergeAudit(state, filter);
    const more = view.waiting.length > 0;
    const showWhere = filter === 'all';
    body = (
      <>
        <div className="chips" role="group" aria-label="Show" style={{ padding: '0 16px 10px', flexWrap: 'wrap' }}>
          {AUDIT_FILTERS.map((f) => (
            <button key={f.id} type="button" className="chip is-text" aria-pressed={filter === f.id} onClick={() => onFilter(f.id)}>
              {f.label}
            </button>
          ))}
        </div>
        {state.studioUnreadable && filter !== 'relay' && (
          <p className="muted small" role="status" style={{ margin: 0, padding: '0 16px 10px' }}>
            {state.studio.rows.length > 0
              ? "Older overlays and shows entries can't be read right now."
              : "The overlays and shows entries can't be read right now."}
          </p>
        )}
        {view.rows.length === 0 ? (
          <p className="list-empty">{more ? 'Nothing to show yet.' : 'Nothing recorded yet.'}</p>
        ) : (
          <div className="table-wrap">
            <table className="data-table is-stacked">
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  {showWhere && <th scope="col">Where</th>}
                  <th scope="col">User</th>
                  <th scope="col">Action</th>
                  <th scope="col">Detail</th>
                  <th scope="col">IP</th>
                </tr>
              </thead>
              <tbody>
                {view.rows.map((r) => (
                  <tr key={r.key}>
                    <td className="nowrap">{formatDateTime(r.ts, '—')}</td>
                    {showWhere && (
                      <td data-label="Where" className="muted small nowrap">
                        {AUDIT_SOURCE_LABEL[r.source]}
                      </td>
                    )}
                    <td data-label="User">{r.who ?? <span className="faint">system</span>}</td>
                    <td data-label="Action" className={r.plain ? undefined : 'cell-mono'}>
                      {r.action}
                    </td>
                    <td data-label="Detail" className="cell-wrap">
                      {r.detail}
                    </td>
                    <td data-label="IP" className="cell-mono">
                      {r.ip ?? '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {more && (
          <div className="row" style={{ justifyContent: 'center', padding: 14 }}>
            <Button onClick={onLoadMore} loading={loadingMore}>
              Load more
            </Button>
          </div>
        )}
      </>
    );
  }

  return (
    <Card
      title="Audit log"
      subtitle="Sign-ins, account and destination changes, go-live actions and settings changes, and what was done to overlays and shows. Newest first."
      actions={
        <Button size="sm" variant="ghost" onClick={onRefresh} loading={loading && !!state}>
          Refresh
        </Button>
      }
      flush
    >
      <div style={{ marginTop: 10 }}>{body}</div>
    </Card>
  );
}

export function AuditTab() {
  const [state, setState] = useState<AuditState | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [filter, setFilter] = useState<AuditFilter>('all');
  // Each load from the top starts a new run: an answer of an earlier run (or after leaving) is dropped.
  const run = useRef(0);

  const refresh = useCallback(() => {
    const mine = ++run.current;
    setLoading(true);
    setLoadingMore(false);
    loadAudit(FETCHERS, AUDIT_PAGE_SIZE).then(
      (next) => {
        if (run.current !== mine) return;
        setState(next);
        setError(null);
        setLoading(false);
      },
      (err: unknown) => {
        if (run.current !== mine) return;
        setError(errorMessage(err));
        setLoading(false);
      },
    );
  }, []);

  useEffect(() => {
    refresh();
    return () => {
      run.current++;
    };
  }, [refresh]);

  const loadMore = async () => {
    if (!state || loadingMore) return;
    const mine = run.current;
    setLoadingMore(true);
    const out = await loadOlderAudit(state, filter, FETCHERS, AUDIT_PAGE_SIZE);
    if (run.current !== mine) return;
    setState(out.state);
    if (out.error !== undefined) toast.error(errorMessage(out.error));
    setLoadingMore(false);
  };

  return (
    <AuditView
      state={state}
      error={error}
      loading={loading}
      filter={filter}
      onFilter={setFilter}
      loadingMore={loadingMore}
      onLoadMore={() => void loadMore()}
      onRefresh={refresh}
    />
  );
}
