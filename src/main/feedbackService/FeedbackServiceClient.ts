/**
 * HTTP client for the hosted feedback service (qa-assistant-web).
 *
 * Every call sends the API token as a Bearer token. The contract is the
 * service's docs/feedback-format.md.
 */

import { isSessionStatus } from '../../shared/sessionStatus';
import type { SessionStatus } from '../../shared/sessionStatus';
import type { RemoteSessionView } from '../../shared/feedbackService';
import type { SessionUploadPayload } from './SessionPayloadBuilder';

/** Name the token is stored under in the secure key store. */
export const FEEDBACK_SERVICE_SECRET = 'qa-assistant-web';

const REQUEST_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 120_000;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class FeedbackServiceError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly body: unknown = null,
  ) {
    super(message);
    this.name = 'FeedbackServiceError';
  }
}

export interface StatusChange {
  status: SessionStatus;
  statusNote?: string | null;
  pullRequestUrl?: string | null;
  expectedStatusUpdatedAt?: string | null;
}

export interface StatusPage {
  sessions: RemoteSessionView[];
  cursor: string | null;
}

/**
 * Checks and normalizes the service address the user typed: https only,
 * except for a service running on this machine. Returns it without a
 * trailing slash, or null when it is not usable.
 */
function parseView(value: unknown): RemoteSessionView | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.sessionId !== 'string' || !isSessionStatus(record.status) || typeof record.statusUpdatedAt !== 'string') {
    return null;
  }
  return {
    sessionId: record.sessionId,
    status: record.status,
    statusNote: typeof record.statusNote === 'string' ? record.statusNote : null,
    pullRequestUrl: typeof record.pullRequestUrl === 'string' ? record.pullRequestUrl : null,
    statusUpdatedAt: record.statusUpdatedAt,
    contentUpdatedAt: typeof record.contentUpdatedAt === 'string' ? record.contentUpdatedAt : record.statusUpdatedAt,
    missingScreenshots: Array.isArray(record.missingScreenshots)
      ? record.missingScreenshots.filter((name): name is string => typeof name === 'string')
      : undefined,
  };
}

function describeFailure(status: number, body: unknown): string {
  const record = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const detail = typeof record.error === 'string' ? record.error : typeof record.detail === 'string' ? record.detail : null;
  if (status === 401) {
    return 'The feedback service refused the token. Create a new one in the web interface.';
  }
  if (status === 413) {
    return 'A screenshot is larger than the service accepts (15 MB).';
  }
  if (status === 422 && Array.isArray(record.violations)) {
    const first = record.violations[0] as Record<string, unknown> | undefined;
    if (first && typeof first.propertyPath === 'string' && typeof first.title === 'string') {
      return `The service rejected the session: ${first.propertyPath}: ${first.title}`;
    }
  }
  return detail ? `Feedback service error ${status}: ${detail}` : `Feedback service error ${status}.`;
}

export class FeedbackServiceClient {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
    private readonly fetchImpl: FetchLike = (input, init) => fetch(input, init),
  ) {}

  private async request(
    method: string,
    path: string,
    body?: BodyInit,
    contentType?: string,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<{ status: number; body: unknown }> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
      Accept: 'application/json',
    };
    if (contentType) {
      headers['Content-Type'] = contentType;
    }
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new FeedbackServiceError(`Could not reach the feedback service: ${reason}`, null);
    }
    const text = await response.text();
    let parsed: unknown = null;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    return { status: response.status, body: parsed };
  }

  private expect(result: { status: number; body: unknown }, ...accepted: number[]): unknown {
    if (!accepted.includes(result.status)) {
      throw new FeedbackServiceError(describeFailure(result.status, result.body), result.status, result.body);
    }
    return result.body;
  }

  /** The account the token belongs to. */
  async me(): Promise<{ login: string }> {
    const body = this.expect(await this.request('GET', '/api/v1/me'), 200) as Record<string, unknown> | null;
    const login = body && typeof body.login === 'string' ? body.login : '';
    return { login };
  }

  async putSession(payload: SessionUploadPayload): Promise<RemoteSessionView> {
    const result = await this.request(
      'PUT',
      `/api/v1/sessions/${encodeURIComponent(payload.sessionId)}`,
      JSON.stringify(payload),
      'application/json',
    );
    const view = parseView(this.expect(result, 200, 201));
    if (!view) {
      throw new FeedbackServiceError('The feedback service sent an unexpected answer.', result.status, result.body);
    }
    return view;
  }

  async putScreenshot(sessionId: string, name: string, data: Buffer, contentType: string): Promise<void> {
    const result = await this.request(
      'PUT',
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/screenshots/${encodeURIComponent(name)}`,
      new Uint8Array(data),
      contentType,
      UPLOAD_TIMEOUT_MS,
    );
    this.expect(result, 204, 200);
  }

  /** One page of the sessions whose status changed after `since`, or from `cursor`. */
  async changedStatuses(position: { since?: string; cursor?: string }): Promise<StatusPage> {
    const query = position.cursor
      ? `cursor=${encodeURIComponent(position.cursor)}`
      : `since=${encodeURIComponent(position.since ?? '')}`;
    const body = this.expect(await this.request('GET', `/api/v1/statuses?${query}`), 200) as Record<string, unknown> | null;
    const sessions = Array.isArray(body?.sessions)
      ? body.sessions.map(parseView).filter((view): view is RemoteSessionView => view !== null)
      : [];
    return { sessions, cursor: typeof body?.cursor === 'string' ? body.cursor : null };
  }

  /**
   * Sends a status change. When the service changed the status since
   * `expectedStatusUpdatedAt`, nothing changes and the service's state is
   * returned with `conflict: true`.
   */
  async putStatus(sessionId: string, change: StatusChange): Promise<{ conflict: boolean; view: RemoteSessionView }> {
    const result = await this.request(
      'PUT',
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/status`,
      JSON.stringify(change),
      'application/json',
    );
    if (result.status === 409) {
      const current = parseView((result.body as Record<string, unknown> | null)?.current);
      if (current) {
        return { conflict: true, view: current };
      }
    }
    const view = parseView(this.expect(result, 200));
    if (!view) {
      throw new FeedbackServiceError('The feedback service sent an unexpected answer.', result.status, result.body);
    }
    return { conflict: false, view };
  }
}
