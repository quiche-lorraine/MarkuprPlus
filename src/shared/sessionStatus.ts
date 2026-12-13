/**
 * Workflow status of a saved session, as the workspace window shows it.
 *
 * Stored in the session's metadata.json under `status`. Sessions saved before
 * statuses existed have none and read as `triage`.
 */

export const SESSION_STATUSES = ['triage', 'todo', 'in_progress', 'done', 'ignored'] as const;

export type SessionStatus = typeof SESSION_STATUSES[number];

export const DEFAULT_SESSION_STATUS: SessionStatus = 'triage';

export const SESSION_STATUS_LABELS: Record<SessionStatus, string> = {
  triage: 'To triage',
  todo: 'To do',
  in_progress: 'In progress',
  done: 'Done',
  ignored: 'Ignored',
};

export function isSessionStatus(value: unknown): value is SessionStatus {
  return typeof value === 'string' && (SESSION_STATUSES as readonly string[]).includes(value);
}

/** Reads a stored value, falling back to `triage` when it is missing or unknown. */
export function normalizeSessionStatus(value: unknown): SessionStatus {
  return isSessionStatus(value) ? value : DEFAULT_SESSION_STATUS;
}
