/**
 * Pure helpers for the workspace session list.
 */

import { normalizeSessionStatus, type SessionStatus } from '../../shared/sessionStatus';
import type { RemoteSessionState } from '../../shared/feedbackService';

export type SessionStatusFilter = SessionStatus | 'all';

export interface WorkspaceSessionSummary {
  id: string;
  startTime: number;
  endTime: number;
  itemCount: number;
  screenshotCount: number;
  sourceName: string;
  folder: string;
  transcriptionPreview?: string;
  /** Missing on sessions listed by an older main process; reads as `triage`. */
  status?: SessionStatus;
  /** Copy of the session on the feedback service, when it was sent. */
  remote?: RemoteSessionState | null;
}

/**
 * Newest first, then keeps the sessions with the given status (all of them for
 * `all`) whose name or preview match the query.
 */
export function filterSessions<T extends WorkspaceSessionSummary>(
  sessions: T[],
  query: string,
  status: SessionStatusFilter = 'all',
): T[] {
  const needle = query.trim().toLocaleLowerCase();
  return [...sessions]
    .sort((a, b) => b.startTime - a.startTime)
    .filter((session) => status === 'all' || normalizeSessionStatus(session.status) === status)
    .filter((session) => !needle
      || session.sourceName.toLocaleLowerCase().includes(needle)
      || (session.transcriptionPreview ?? '').toLocaleLowerCase().includes(needle));
}

/** Number of sessions per status, sessions without one counted as `triage`. */
export function countSessionsByStatus(sessions: WorkspaceSessionSummary[]): Record<SessionStatus, number> {
  const counts: Record<SessionStatus, number> = { triage: 0, todo: 0, in_progress: 0, done: 0, ignored: 0 };
  for (const session of sessions) counts[normalizeSessionStatus(session.status)] += 1;
  return counts;
}

/** Keeps the current selection when it still exists, else selects the newest session. */
export function resolveSelection(sessions: WorkspaceSessionSummary[], selectedId: string | null): string | null {
  if (selectedId && sessions.some((session) => session.id === selectedId)) return selectedId;
  return sessions[0]?.id ?? null;
}

export function formatSessionDuration(startTime: number, endTime: number): string {
  const totalSeconds = Math.max(0, Math.round((endTime - startTime) / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}
