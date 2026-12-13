/**
 * SessionsView - the workspace's main view
 *
 * Session list on the left, the selected session in the center.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PUBLIC_BRAND_NAME } from '../../shared/publicBrand';
import type { SessionReportContent } from '../../shared/types';
import { localPathToFileUrl } from './fileUrl';
import { SessionEditor } from './SessionEditor';
import {
  filterSessions,
  formatSessionDuration,
  resolveSelection,
  type WorkspaceSessionSummary,
} from './sessionList';
import './workspace.css';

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
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [report, setReport] = useState<SessionReportContent | null>(null);
  const [reportState, setReportState] = useState<LoadState>('ready');
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [reportRevision, setReportRevision] = useState(0);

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
    const unsubscribe = window.markuprx.workspace.onSessionsChanged(() => {
      void refreshSessions();
    });
    const onFocus = () => { void refreshSessions(); };
    window.addEventListener('focus', onFocus);
    return () => {
      unsubscribe();
      window.removeEventListener('focus', onFocus);
    };
  }, [refreshSessions]);

  const visibleSessions = useMemo(() => filterSessions(sessions, query), [sessions, query]);

  // A requested session may not be listed yet (it may have just finished), so
  // it waits here until a refresh brings it in.
  const pendingSelection = useRef<string | null>(null);

  useEffect(() => {
    if (!selectionRequest) return;
    pendingSelection.current = selectionRequest.sessionId;
    setQuery('');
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

  const handleSaved = useCallback(() => {
    setReportRevision((revision) => revision + 1);
    void refreshSessions();
  }, [refreshSessions]);

  const editableReport = report?.review ? { ...report, review: report.review } : null;

  return (
    <div className="ws-sessions">
      <aside className="ws-sidebar" aria-label="Sessions">
        <header className="ws-sidebar__header">
          <div>
            <p className="ws-eyebrow">{PUBLIC_BRAND_NAME}</p>
            <h1 className="ws-sidebar__title">Sessions</h1>
          </div>
          <button
            type="button"
            className="ws-btn ws-btn--quiet"
            onClick={() => { void refreshSessions(); }}
            title="Refresh"
          >
            Refresh
          </button>
        </header>
        <input
          className="ws-search"
          type="search"
          placeholder="Search sessions"
          aria-label="Search sessions"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <nav className="ws-list">
          {listState === 'loading' && <p className="ws-muted ws-pad">Loading sessions…</p>}
          {listState === 'error' && <p className="ws-error ws-pad">Unable to load sessions.</p>}
          {listState === 'ready' && visibleSessions.length === 0 && (
            <p className="ws-muted ws-pad">
              {sessions.length === 0 ? 'No sessions yet. Record one from the small window.' : 'No session matches this search.'}
            </p>
          )}
          {visibleSessions.map((session) => (
            <button
              key={session.id}
              type="button"
              className={`ws-list__item${session.id === selectedId ? ' is-selected' : ''}`}
              aria-current={session.id === selectedId ? 'true' : undefined}
              onClick={() => setSelectedId(session.id)}
            >
              <span className="ws-list__name">{session.sourceName}</span>
              <span className="ws-list__meta">
                {new Date(session.startTime).toLocaleString()} · {formatSessionDuration(session.startTime, session.endTime)}
              </span>
              <span className="ws-list__meta">
                {session.itemCount} items · {session.screenshotCount} screenshots
              </span>
            </button>
          ))}
        </nav>
      </aside>

      <main className="ws-main">
        {!selected && listState === 'ready' && (
          <div className="ws-empty">
            <p className="ws-muted">Select a session to see its report.</p>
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
              <div>
                <h2 className="ws-main__title">{selected.sourceName}</h2>
                <p className="ws-muted">
                  {new Date(selected.startTime).toLocaleString()} · {formatSessionDuration(selected.startTime, selected.endTime)}
                  {' · '}{selected.itemCount} items · {selected.screenshotCount} screenshots
                </p>
              </div>
              <div className="ws-actions">
                {notice && <span className="ws-notice" role="status">{notice}</span>}
                <button
                  type="button"
                  className="ws-btn ws-btn--primary"
                  onClick={() => setEditing(true)}
                  disabled={!editableReport}
                  title={report && !report.review
                    ? 'This session was saved before editing was available.'
                    : 'Edit the feedback items of this session'}
                >
                  Edit
                </button>
                <button type="button" className="ws-btn" onClick={() => { void copyReportPath(); }} disabled={!report}>
                  Copy Report Path
                </button>
                <button type="button" className="ws-btn" onClick={() => { void openFolder(); }}>
                  Open Folder
                </button>
              </div>
            </header>

            {reportState === 'loading' && <p className="ws-muted ws-pad">Loading report…</p>}
            {reportState === 'error' && <p className="ws-error ws-pad">Unable to read this session.</p>}

            {reportState === 'ready' && report && (
              <div className="ws-main__body" tabIndex={0} role="region" aria-label="Session report">
                {report.screenshots.length > 0 && (
                  <section className="ws-section" aria-label="Screenshots">
                    <h3 className="ws-section__title">Screenshots</h3>
                    <div className="ws-shots">
                      {report.screenshots.map((shot) => (
                        <img key={shot} className="ws-shots__img" src={localPathToFileUrl(shot)} alt="" loading="lazy" />
                      ))}
                    </div>
                  </section>
                )}
                <section className="ws-section" aria-label="Report">
                  <h3 className="ws-section__title">Report</h3>
                  {report.markdown === null
                    ? <p className="ws-muted">This session has no report file.</p>
                    : <pre className="ws-report">{report.markdown}</pre>}
                </section>
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}

export default SessionsView;
