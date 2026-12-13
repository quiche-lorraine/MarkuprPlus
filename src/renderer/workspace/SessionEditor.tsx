/**
 * SessionEditor - the review editor of a saved session, in the workspace.
 *
 * Holds its own draft, so several sessions can be reopened one after the
 * other, and writes each save back into the session folder.
 */

import React, { useCallback, useEffect, useState } from 'react';
import type { ReviewSession, SessionReportContent } from '../../shared/types';
import { SessionReview } from '../components/SessionReview';
import {
  createReviewDraft,
  hasSameReviewSessionKey,
  reviewDraftReducer,
  type ReviewDraftAction,
  type ReviewDraftState,
} from '../reviewDraftState';

export interface SessionEditorProps {
  report: SessionReportContent & { review: ReviewSession };
  /** Called after a save, so the report and the list can be read again. */
  onSaved: () => void;
  onCopyReportPath: () => void;
  onOpenFolder: () => void;
  onClose: () => void;
}

export function SessionEditor({
  report,
  onSaved,
  onCopyReportPath,
  onOpenFolder,
  onClose,
}: SessionEditorProps): React.ReactElement {
  const [draft, setDraft] = useState<ReviewDraftState>(() => createReviewDraft(report.review));

  // A newly selected session starts a new draft; the same session reloaded
  // after a save keeps the edits in progress.
  useEffect(() => {
    setDraft((current) => (hasSameReviewSessionKey(current.session, report.review)
      ? reviewDraftReducer(current, { type: 'sync-session', session: report.review })
      : createReviewDraft(report.review)));
  }, [report.review]);

  const dispatch = useCallback((action: ReviewDraftAction) => {
    setDraft((current) => reviewDraftReducer(current, action));
  }, []);

  const handleSave = useCallback(async (
    session: ReviewSession,
    sessionKey: string,
    revision: number,
  ) => {
    dispatch({ type: 'save-started', sessionKey, revision });
    try {
      const result = await window.markuprx.output.save(session, report.folder);
      if (!result.success) {
        throw new Error(result.error || 'Unable to save review changes.');
      }
      dispatch({ type: 'save-succeeded', sessionKey, revision });
      onSaved();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to save review.';
      dispatch({ type: 'save-failed', sessionKey, revision, message });
    }
  }, [dispatch, onSaved, report.folder]);

  return (
    <div className="ws-editor">
      <SessionReview
        draft={draft}
        onDraftAction={dispatch}
        onSave={handleSave}
        onCopy={onCopyReportPath}
        onOpenFolder={onOpenFolder}
        onClose={onClose}
        backLabel="Back to the report"
      />
    </div>
  );
}

export default SessionEditor;
