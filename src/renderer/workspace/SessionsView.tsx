/**
 * SessionsView - the workspace's main view
 *
 * Session list on the left, the selected session in the center.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SessionReportContent } from '../../shared/types';
import {
  normalizeSessionStatus,
  SESSION_STATUS_LABELS,
  SESSION_STATUSES,
  isSessionStatus,
  type SessionStatus,
} from '../../shared/sessionStatus';
import { localPathToFileUrl } from './fileUrl';
import { renderReportMarkdown } from './reportMarkdown';
import { Icon } from './icons';
import { SessionEditor } from './SessionEditor';
import { RetranscribeSection } from './RetranscribeSection';
import { RegenerateReportSection } from './RegenerateReportSection';
import { FeedbackServiceSection } from './FeedbackServiceSection';
import { ConfirmDialog } from './ConfirmDialog';
import {
  countSessionsByStatus,
  filterSessions,
  formatSessionDuration,
  resolveSelection,
  type SessionStatusFilter,
  type WorkspaceSessionSummary,
} from './sessionList';
import './workspace.css';

function countOf(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function formatSessionDate(startTime: number): string {
  return new Date(startTime).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

type LoadState = 'loading' | 'ready' | 'error';

export interface SessionSelectionRequest {
  sessionId: string;
  /** Changes on every request, so asking twice for one session still applies. */
  nonce: number;
}

export interface SessionsViewProps {
  /** A session to select, e.g. one picked in History or just finished. */
  selectionRequest?: SessionSelectionRequest | null;
}

export function SessionsView({ selectionRequest = null }: SessionsViewProps): React.ReactElement {
  const [sessions, setSessions] = useState<WorkspaceSessionSummary[]>([]);
  const [listState, setListState] = useState<LoadState>('loading');
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<SessionStatusFilter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [report, setReport] = useState<SessionReportContent | null>(null);
  const [reportState, setReportState] = useState<LoadState>('ready');
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [reportRevision, setReportRevision] = useState(0);
  const [showRawReport, setShowRawReport] = useState(false);
  const [checkedIds, setCheckedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [exporting, setExporting] = useState(false);
  const [serviceConfigured, setServiceConfigured] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<string[] | null>(null);

  // The feedback service actions show only once an address and a token are set.
  const checkServiceConfigured = useCallback(async () => {
    try {
      const [url, hasToken] = await Promise.all([
        window.markuprx.settings.get('feedbackServiceUrl'),
        window.markuprx.feedbackService.hasToken(),
      ]);
      setServiceConfigured(typeof url === 'string' && url.trim().length > 0 && hasToken);
    } catch {
      setServiceConfigured(false);
    }
  }, []);

  const refreshSessions = useCallback(async () => {
    try {
      const listed = await window.markuprx.output.listSessions();
      setSessions(listed);
      setListState('ready');
    } catch (error) {
      console.error('[Workspace] Failed to list sessions:', error);
      setListState('error');
    }
  }, []);

  useEffect(() => {
    void refreshSessions();
    void checkServiceConfigured();
    const unsubscribe = window.markuprx.workspace.onSessionsChanged(() => {
      void refreshSessions();
    });
    const onFocus = () => {
      void refreshSessions();
      void checkServiceConfigured();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      unsubscribe();
      window.removeEventListener('focus', onFocus);
    };
  }, [refreshSessions, checkServiceConfigured]);

  const visibleSessions = useMemo(
    () => filterSessions(sessions, query, statusFilter),
    [sessions, query, statusFilter],
  );
  const statusCounts = useMemo(() => countSessionsByStatus(sessions), [sessions]);

  // Sessions deleted elsewhere drop out of the export selection.
  useEffect(() => {
    setCheckedIds((current) => {
      const existing = new Set(sessions.map((session) => session.id));
      const kept = [...current].filter((id) => existing.has(id));
      return kept.length === current.size ? current : new Set(kept);
    });
  }, [sessions]);

  const toggleChecked = useCallback((sessionId: string) => {
    setCheckedIds((current) => {
      const next = new Set(current);
      if (next.has(sessionId)) next.delete(sessionId);
      else next.add(sessionId);
      return next;
    });
  }, []);

  // A requested session may not be listed yet (it may have just finished), so
  // it waits here until a refresh brings it in.
  const pendingSelection = useRef<string | null>(null);

  useEffect(() => {
    if (!selectionRequest) return;
    pendingSelection.current = selectionRequest.sessionId;
    setQuery('');
    setStatusFilter('all');
    void refreshSessions();
  }, [selectionRequest, refreshSessions]);

  useEffect(() => {
    const pending = pendingSelection.current;
    if (pending && visibleSessions.some((session) => session.id === pending)) {
      pendingSelection.current = null;
      setSelectedId(pending);
      return;
    }
    setSelectedId((current) => resolveSelection(visibleSessions, current));
  }, [visibleSessions]);

  useEffect(() => {
    setEditing(false);
    setReportRevision(0);
  }, [selectedId]);

  useEffect(() => {
    if (!selectedId) {
      setReport(null);
      return;
    }
    let cancelled = false;
    if (reportRevision === 0) setReportState('loading');
    window.markuprx.output.readSessionReport(selectedId)
      .then((content) => {
        if (cancelled) return;
        setReport(content);
        setReportState(content ? 'ready' : 'error');
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        console.error('[Workspace] Failed to read session report:', error);
        setReport(null);
        setReportState('error');
      });
    return () => { cancelled = true; };
  }, [selectedId, reportRevision]);

  const selected = sessions.find((session) => session.id === selectedId) ?? null;

  const showNotice = useCallback((message: string) => {
    setNotice(message);
    window.setTimeout(() => setNotice(null), 2500);
  }, []);

  const openFolder = useCallback(async () => {
    if (!selected) return;
    const result = await window.markuprx.output.openFolder(selected.folder);
    if (!result.success) showNotice(result.error ?? 'Unable to open the folder.');
  }, [selected, showNotice]);

  const copyReportPath = useCallback(async () => {
    if (!report) return;
    await window.markuprx.copyToClipboard(report.reportPath);
    showNotice('Report path copied');
  }, [report, showNotice]);

  const exportForAgent = useCallback(async (sessionIds: string[]) => {
    if (!sessionIds.length || exporting) return;
    setExporting(true);
    try {
      const result = await window.markuprx.output.exportForAgent(sessionIds);
      if (result.success) {
        const count = result.sessionCount ?? sessionIds.length;
        showNotice(`${count} session${count === 1 ? '' : 's'} exported for an agent · path copied`);
      } else {
        showNotice(result.error ?? 'Unable to export for an agent.');
      }
    } catch (error) {
      console.error('[Workspace] Agent export failed:', error);
      showNotice('Unable to export for an agent.');
    } finally {
      setExporting(false);
    }
  }, [exporting, showNotice]);

  // Deletes the session folders on this computer only; a copy sent to the
  // feedback service stays there.
  const confirmDelete = useCallback(async () => {
    const ids = pendingDelete ?? [];
    setPendingDelete(null);
    if (!ids.length) return;
    try {
      const result = await window.markuprx.output.deleteSessions(ids);
      setCheckedIds((current) => new Set([...current].filter((id) => !result.deleted.includes(id))));
      showNotice(result.failed.length === 0
        ? `${result.deleted.length} session${result.deleted.length === 1 ? '' : 's'} deleted`
        : `Unable to delete ${result.failed.length} session${result.failed.length === 1 ? '' : 's'}. Close any file it holds and try again.`);
    } catch (error) {
      console.error('[Workspace] Delete failed:', error);
      showNotice('Unable to delete the sessions.');
    } finally {
      void refreshSessions();
    }
  }, [pendingDelete, showNotice, refreshSessions]);

  const changeStatus = useCallback(async (status: SessionStatus) => {
    if (!selected) return;
    const sessionId = selected.id;
    const previous = normalizeSessionStatus(selected.status);
    setSessions((current) => current.map((session) =>
      session.id === sessionId ? { ...session, status } : session));
    const result = await window.markuprx.output.setSessionStatus(sessionId, status);
    if (!result.success) {
      setSessions((current) => current.map((session) =>
        session.id === sessionId ? { ...session, status: previous } : session));
      showNotice(result.error ?? 'Unable to save the status.');
    }
  }, [selected, showNotice]);

  const uploadSelected = useCallback(async () => {
    if (!selected || uploading) return;
    setUploading(true);
    try {
      const result = await window.markuprx.feedbackService.uploadSession(selected.id);
      if (result.ok) {
        showNotice('Session sent to the feedback service');
        void refreshSessions();
      } else {
        showNotice(result.error ?? 'Unable to send the session.');
      }
    } finally {
      setUploading(false);
    }
  }, [selected, uploading, showNotice, refreshSessions]);

  const syncStatuses = useCallback(async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      const result = await window.markuprx.feedbackService.sync();
      if (result.ok) {
        const count = result.updated ?? 0;
        showNotice(count === 0 ? 'Statuses are up to date' : `${count} session${count === 1 ? '' : 's'} updated from the service`);
        void refreshSessions();
      } else {
        showNotice(result.error ?? 'Unable to sync with the feedback service.');
      }
    } finally {
      setSyncing(false);
    }
  }, [syncing, showNotice, refreshSessions]);

  const handleSaved = useCallback(() => {
    setReportRevision((revision) => revision + 1);
    void refreshSessions();
  }, [refreshSessions]);

  const editableReport = report?.review ? { ...report, review: report.review } : null;
  const reportHtml = useMemo(
    () => (report?.markdown ? renderReportMarkdown(report.markdown, report.folder) : ''),
    [report?.markdown, report?.folder],
  );

  return (
    <div className="ws-sessions">
      <aside className="ws-sidebar" aria-label="Sessions">
        <header className="ws-sidebar__header">
          <h1 className="ws-sidebar__title">
            Sessions
            {listState === 'ready' && <span className="ws-count">{sessions.length}</span>}
          </h1>
          <button
            type="button"
            className="ws-btn ws-btn--icon ws-btn--quiet"
            onClick={() => { void refreshSessions(); }}
            aria-label="Refresh"
            title="Refresh"
          >
            <Icon name="refresh" />
          </button>
          {serviceConfigured && (
            <button
              type="button"
              className="ws-btn ws-btn--icon ws-btn--quiet"
              onClick={() => { void syncStatuses(); }}
              disabled={syncing}
              aria-label="Sync statuses with the feedback service"
              title="Sync statuses with the feedback service"
            >
              <Icon name="sync" />
            </button>
          )}
        </header>
        <label className="ws-field">
          <Icon name="search" />
          <input
            className="ws-field__input"
            type="search"
            placeholder="Search sessions"
            aria-label="Search sessions"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <select
          className="ws-select ws-status-filter"
          aria-label="Filter by status"
          value={statusFilter}
          onChange={(event) => {
            const value = event.target.value;
            setStatusFilter(isSessionStatus(value) ? value : 'all');
          }}
        >
          <option value="all">All statuses ({sessions.length})</option>
          {SESSION_STATUSES.map((status) => (
            <option key={status} value={status}>
              {SESSION_STATUS_LABELS[status]} ({statusCounts[status]})
            </option>
          ))}
        </select>
        <nav className="ws-list">
          {listState === 'loading' && <p className="ws-muted ws-pad">Loading sessions…</p>}
          {listState === 'error' && <p className="ws-error ws-pad">Unable to load sessions.</p>}
          {listState === 'ready' && visibleSessions.length === 0 && (
            <div className="ws-placeholder">
              <Icon name="empty" size={28} />
              <p>{sessions.length === 0 ? 'No sessions yet. Record one from the small window.' : 'No session matches these filters.'}</p>
            </div>
          )}
          {visibleSessions.map((session) => (
            <div key={session.id} className="ws-list__entry">
              <input
                type="checkbox"
                className="ws-list__check"
                aria-label={`Select ${session.sourceName} for export`}
                checked={checkedIds.has(session.id)}
                onChange={() => toggleChecked(session.id)}
              />
              <button
                type="button"
                className={`ws-list__item${session.id === selectedId ? ' is-selected' : ''}`}
                aria-current={session.id === selectedId ? 'true' : undefined}
                onClick={() => setSelectedId(session.id)}
              >
                <span className="ws-list__row">
                  <span className="ws-list__name">{session.sourceName}</span>
                  <span className={`ws-status ws-status--${normalizeSessionStatus(session.status)}`}>
                    {SESSION_STATUS_LABELS[normalizeSessionStatus(session.status)]}
                  </span>
                </span>
                <span className="ws-list__meta">
                  <span className="ws-meta"><Icon name="calendar" size={13} />{formatSessionDate(session.startTime)}</span>
                  <span className="ws-meta"><Icon name="clock" size={13} />{formatSessionDuration(session.startTime, session.endTime)}</span>
                </span>
                <span className="ws-list__meta">
                  <span className="ws-meta" title={countOf(session.itemCount, 'item')}>
                    <Icon name="items" size={13} />{countOf(session.itemCount, 'item')}
                  </span>
                  <span className="ws-meta" title={countOf(session.screenshotCount, 'screenshot')}>
                    <Icon name="image" size={13} />{countOf(session.screenshotCount, 'screenshot')}
                  </span>
                  {session.remote && (
                    <span className="ws-meta ws-meta--sent" title="Sent to the feedback service">
                      <Icon name="upload" size={13} />Sent
                    </span>
                  )}
                </span>
              </button>
            </div>
          ))}
        </nav>
        {checkedIds.size > 0 && (
          <footer className="ws-selection" aria-label="Export selection">
            <span className="ws-selection__count">{checkedIds.size} selected</span>
            <button type="button" className="ws-btn ws-btn--quiet ws-selection__clear" onClick={() => setCheckedIds(new Set())}>
              <Icon name="close" />
              <span>Clear</span>
            </button>
            <button
              type="button"
              className="ws-btn ws-btn--icon ws-btn--quiet"
              onClick={() => setPendingDelete([...checkedIds])}
              aria-label="Delete Selected"
              title="Delete Selected"
            >
              <Icon name="trash" />
            </button>
            <button
              type="button"
              className="ws-btn ws-btn--primary ws-selection__export"
              disabled={exporting}
              onClick={() => { void exportForAgent([...checkedIds]); }}
            >
              <Icon name="agent" />
              <span>Export for Agent</span>
            </button>
          </footer>
        )}
      </aside>

      <main className="ws-main">
        {!selected && listState === 'ready' && (
          <div className="ws-empty">
            <div className="ws-placeholder">
              <Icon name="report" size={32} />
              <p>Select a session to see its report.</p>
              {notice && <span className="ws-toast" role="status">{notice}</span>}
            </div>
          </div>
        )}

        {selected && editing && editableReport && (
          <SessionEditor
            report={editableReport}
            onSaved={handleSaved}
            onCopyReportPath={() => { void copyReportPath(); }}
            onOpenFolder={() => { void openFolder(); }}
            onClose={() => setEditing(false)}
          />
        )}

        {selected && !(editing && editableReport) && (
          <>
            <header className="ws-main__header">
              <div className="ws-main__heading">
                <h2 className="ws-main__title" title={selected.sourceName}>{selected.sourceName}</h2>
                <p className="ws-main__meta">
                  <span className="ws-meta"><Icon name="calendar" size={14} />{formatSessionDate(selected.startTime)}</span>
                  <span className="ws-meta"><Icon name="clock" size={14} />{formatSessionDuration(selected.startTime, selected.endTime)}</span>
                  <span className="ws-meta"><Icon name="items" size={14} />{countOf(selected.itemCount, 'item')}</span>
                  <span className="ws-meta"><Icon name="image" size={14} />{countOf(selected.screenshotCount, 'screenshot')}</span>
                </p>
              </div>
              <div className="ws-actions">
                {notice && <span className="ws-toast" role="status">{notice}</span>}
                <select
                  className={`ws-select ws-status-select ws-status-select--${normalizeSessionStatus(selected.status)}`}
                  aria-label="Session status"
                  value={normalizeSessionStatus(selected.status)}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (isSessionStatus(value)) void changeStatus(value);
                  }}
                >
                  {SESSION_STATUSES.map((status) => (
                    <option key={status} value={status}>{SESSION_STATUS_LABELS[status]}</option>
                  ))}
                </select>
                <button
                  type="button"
                  className="ws-btn ws-btn--primary"
                  onClick={() => setEditing(true)}
                  disabled={!editableReport}
                  title={report && !report.review
                    ? 'This session was saved before editing was available.'
                    : 'Edit the feedback items of this session'}
                >
                  <Icon name="edit" />
                  <span>Edit</span>
                </button>
                <span className="ws-actions__divider" aria-hidden="true" />
                <button type="button" className="ws-btn" onClick={() => { void copyReportPath(); }} disabled={!report}>
                  <Icon name="copy" />
                  <span>Copy Report Path</span>
                </button>
                <button
                  type="button"
                  className="ws-btn"
                  disabled={exporting}
                  onClick={() => { void exportForAgent([selected.id]); }}
                  title="Write this session in one Markdown file for an AI agent and copy its path"
                >
                  <Icon name="agent" />
                  <span>Export for Agent</span>
                </button>
                <button type="button" className="ws-btn" onClick={() => { void openFolder(); }}>
                  <Icon name="folder" />
                  <span>Open Folder</span>
                </button>
                <button type="button" className="ws-btn" onClick={() => setPendingDelete([selected.id])}>
                  <Icon name="trash" />
                  <span>Delete</span>
                </button>
                {serviceConfigured && (
                  <button
                    type="button"
                    className="ws-btn"
                    disabled={uploading}
                    onClick={() => { void uploadSelected(); }}
                    title={selected.remote
                      ? 'Send this session again to the feedback service; its status there is kept'
                      : 'Send this session to the feedback service, without the video'}
                  >
                    <Icon name="upload" />
                    <span>{uploading ? 'Sending…' : selected.remote ? 'Send Again' : 'Send'}</span>
                  </button>
                )}
              </div>
            </header>

            {reportState === 'loading' && <p className="ws-muted ws-pad">Loading report…</p>}
            {reportState === 'error' && <p className="ws-error ws-pad">Unable to read this session.</p>}

            {reportState === 'ready' && report && (
              <div className="ws-main__body" tabIndex={0} role="region" aria-label="Session report">
                {selected.remote && <FeedbackServiceSection remote={selected.remote} />}
                <RetranscribeSection sessionId={selected.id} report={report} onDone={handleSaved} />
                <RegenerateReportSection sessionId={selected.id} report={report} onDone={handleSaved} />
                {report.screenshots.length > 0 && (
                  <section className="ws-section" aria-label="Screenshots">
                    <h3 className="ws-section__title"><Icon name="image" />Screenshots</h3>
                    <div className="ws-shots">
                      {report.screenshots.map((shot) => (
                        <img key={shot} className="ws-shots__img" src={localPathToFileUrl(shot)} alt="" loading="lazy" />
                      ))}
                    </div>
                  </section>
                )}
                <section className="ws-section" aria-label="Report file">
                  <div className="ws-section__head">
                    <h3 className="ws-section__title"><Icon name="report" />Report File</h3>
                    {report.markdown !== null && (
                      <div className="ws-segmented" role="group" aria-label="Report view">
                        <button
                          type="button"
                          className="ws-segmented__btn"
                          aria-pressed={!showRawReport}
                          onClick={() => setShowRawReport(false)}
                        >
                          Formatted
                        </button>
                        <button
                          type="button"
                          className="ws-segmented__btn"
                          aria-pressed={showRawReport}
                          onClick={() => setShowRawReport(true)}
                        >
                          Markdown
                        </button>
                      </div>
                    )}
                  </div>
                  {report.markdown === null && <p className="ws-muted">This session has no report file.</p>}
                  {report.markdown !== null && showRawReport && (
                    <pre className="ws-report" translate="no">{report.markdown}</pre>
                  )}
                  {report.markdown !== null && !showRawReport && (
                    <div
                      className="ws-report-doc"
                      translate="no"
                      role="document"
                      aria-label="Formatted report"
                      dangerouslySetInnerHTML={{ __html: reportHtml }}
                    />
                  )}
                </section>
              </div>
            )}
          </>
        )}
      </main>
      {pendingDelete && (
        <ConfirmDialog
          title={pendingDelete.length === 1 ? 'Delete this session?' : `Delete ${pendingDelete.length} sessions?`}
          message="The report, screenshots, recording and audio are removed from this computer. A copy sent to the feedback service stays there."
          confirmLabel="Delete"
          onConfirm={() => { void confirmDelete(); }}
          onCancel={() => setPendingDelete(null)}
        />
      )}
    </div>
  );
}

export default SessionsView;
