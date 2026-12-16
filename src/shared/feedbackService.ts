/**
 * Types shared by the main process and the renderer for the hosted feedback
 * service (qa-assistant-web). The wire format is described in that service's
 * docs/feedback-format.md.
 */

import type { SessionStatus } from './sessionStatus';

/** What the session's metadata.json keeps about its copy on the service. */
export interface RemoteSessionState {
  /** When this app last sent the session. */
  uploadedAt: string;
  /** The service's `statusUpdatedAt` as last seen; sent back to detect conflicts. */
  statusUpdatedAt: string | null;
  statusNote: string | null;
  pullRequestUrl: string | null;
  /** A local status change that has not reached the service yet. */
  pendingStatus?: boolean;
}

/** The service's view of a session, as its API returns it. */
export interface RemoteSessionView {
  sessionId: string;
  status: SessionStatus;
  statusNote: string | null;
  pullRequestUrl: string | null;
  statusUpdatedAt: string;
  contentUpdatedAt: string;
  missingScreenshots?: string[];
}

export interface FeedbackServiceConnectionResult {
  ok: boolean;
  /** GitHub login of the account the token belongs to. */
  login?: string;
  error?: string;
}

export interface FeedbackServiceUploadResult {
  ok: boolean;
  /** Screenshots sent during this upload. */
  uploadedScreenshots?: number;
  remote?: RemoteSessionState;
  error?: string;
}

export interface FeedbackServiceSyncResult {
  ok: boolean;
  /** Local sessions whose status, note or link changed. */
  updated?: number;
  error?: string;
}

/** Reads the `remote` field of a session's metadata, or null. */
export function parseRemoteSessionState(value: unknown): RemoteSessionState | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.uploadedAt !== 'string') {
    return null;
  }
  const text = (field: unknown): string | null => (typeof field === 'string' && field.length > 0 ? field : null);
  return {
    uploadedAt: record.uploadedAt,
    statusUpdatedAt: text(record.statusUpdatedAt),
    statusNote: text(record.statusNote),
    pullRequestUrl: text(record.pullRequestUrl),
    ...(record.pendingStatus === true ? { pendingStatus: true } : {}),
  };
}

/**
 * Returns the service address without a trailing slash, or null when it is not
 * usable: only https, or http to this computer, with no credentials, query or hash.
 */
export function normalizeServiceUrl(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    return null;
  }
  if (url.username || url.password || url.search || url.hash) {
    return null;
  }
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}
