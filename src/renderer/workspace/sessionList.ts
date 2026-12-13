/**
 * Pure helpers for the workspace session list.
 */

export interface WorkspaceSessionSummary {
  id: string;
  startTime: number;
  endTime: number;
  itemCount: number;
  screenshotCount: number;
  sourceName: string;
  folder: string;
  transcriptionPreview?: string;
}

/** Newest first, then keeps the sessions whose name or preview match the query. */
export function filterSessions<T extends WorkspaceSessionSummary>(sessions: T[], query: string): T[] {
  const needle = query.trim().toLocaleLowerCase();
  const sorted = [...sessions].sort((a, b) => b.startTime - a.startTime);
  if (!needle) return sorted;
  return sorted.filter((session) =>
    session.sourceName.toLocaleLowerCase().includes(needle)
    || (session.transcriptionPreview ?? '').toLocaleLowerCase().includes(needle));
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
