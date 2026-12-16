/**
 * Keeps saved sessions in step with the hosted feedback service:
 * sends sessions, sends local status changes, and reads back the statuses,
 * notes and pull request links set on the service (by an agent or the web
 * interface).
 *
 * The service is the source of truth for the status once it has a session.
 * What this app knows about the service's copy is stored under `remote` in
 * the session's metadata.json.
 */

import * as fs from 'fs/promises';
import { normalizeSessionStatus } from '../../shared/sessionStatus';
import type { SessionStatus } from '../../shared/sessionStatus';
import { parseRemoteSessionState } from '../../shared/feedbackService';
import type {
  FeedbackServiceConnectionResult,
  FeedbackServiceSyncResult,
  FeedbackServiceUploadResult,
  RemoteSessionState,
  RemoteSessionView,
} from '../../shared/feedbackService';
import { readSessionMetadata, updateSessionMetadata } from '../output/SessionStatusStore';
import { FeedbackServiceClient, FeedbackServiceError } from './FeedbackServiceClient';
import { normalizeServiceUrl } from '../../shared/feedbackService';
import type { FetchLike } from './FeedbackServiceClient';
import { buildSessionUpload } from './SessionPayloadBuilder';

/** Most pages read in one sync, to bound a sync against a misbehaving server. */
const MAX_PAGES = 50;

export interface FeedbackSyncDeps {
  getServiceUrl: () => string;
  getToken: () => Promise<string | null>;
  getLastSync: () => string;
  setLastSync: (value: string) => void;
  listSessions: () => Promise<Array<{ dir: string; metadata: { sessionId?: unknown } }>>;
  appVersion: string;
  fetchImpl?: FetchLike;
  /** Called after local sessions changed, so open windows can refresh. */
  onSessionsChanged?: () => void;
}

function errorMessage(error: unknown): string {
  if (error instanceof FeedbackServiceError || error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function remoteFromView(view: RemoteSessionView, uploadedAt: string): RemoteSessionState {
  return {
    uploadedAt,
    statusUpdatedAt: view.statusUpdatedAt,
    statusNote: view.statusNote,
    pullRequestUrl: view.pullRequestUrl,
  };
}

export class FeedbackSync {
  private running: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: FeedbackSyncDeps) {}

  /** Runs `task` after any task already running, so writes never interleave. */
  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const next = this.running.then(task, task);
    this.running = next.catch(() => undefined);
    return next;
  }

  /** True when an address and a token are set. */
  async isConfigured(): Promise<boolean> {
    return normalizeServiceUrl(this.deps.getServiceUrl()) !== null && Boolean(await this.deps.getToken());
  }

  private async client(): Promise<FeedbackServiceClient> {
    const url = normalizeServiceUrl(this.deps.getServiceUrl());
    if (!url) {
      throw new Error('Set the address of the feedback service first.');
    }
    const token = await this.deps.getToken();
    if (!token) {
      throw new Error('Add an API token for the feedback service first.');
    }
    return new FeedbackServiceClient(url, token, this.deps.fetchImpl);
  }

  /** Checks an address and token, or the saved ones when omitted. */
  async testConnection(url?: string, token?: string): Promise<FeedbackServiceConnectionResult> {
    try {
      const base = normalizeServiceUrl(url ?? this.deps.getServiceUrl());
      if (!base) {
        return { ok: false, error: 'Enter an https address, for example https://qa.example.com.' };
      }
      const secret = token ?? (await this.deps.getToken());
      if (!secret) {
        return { ok: false, error: 'Add an API token for the feedback service first.' };
      }
      const me = await new FeedbackServiceClient(base, secret, this.deps.fetchImpl).me();
      return { ok: true, login: me.login };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  /** Sends a session and the screenshots the service does not have yet. */
  uploadSession(sessionDir: string): Promise<FeedbackServiceUploadResult> {
    return this.serialize(async () => {
      try {
        const client = await this.client();
        const { payload, files } = await buildSessionUpload(sessionDir, this.deps.appVersion);
        let view = await client.putSession(payload);
        let uploaded = 0;
        for (const name of view.missingScreenshots ?? []) {
          const path = files.get(name);
          const entry = payload.screenshots.find((shot) => shot.name === name);
          if (!path || !entry) {
            continue;
          }
          await client.putScreenshot(payload.sessionId, name, await fs.readFile(path), entry.contentType);
          uploaded += 1;
        }
        const metadata = await readSessionMetadata(sessionDir);
        const previous = parseRemoteSessionState(metadata.remote);
        // A status changed here while the session was not on the service yet
        // was sent as `initialStatus` only on the first upload: send it now.
        const localStatus = normalizeSessionStatus(metadata.status);
        if (previous?.pendingStatus && localStatus !== view.status) {
          const result = await client.putStatus(payload.sessionId, {
            status: localStatus,
            expectedStatusUpdatedAt: previous.statusUpdatedAt ?? view.statusUpdatedAt,
          });
          view = result.view;
        }
        const remote = remoteFromView(view, new Date().toISOString());
        await updateSessionMetadata(sessionDir, { status: view.status, remote });
        this.deps.onSessionsChanged?.();
        return { ok: true, uploadedScreenshots: uploaded, remote };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    });
  }

  /**
   * Called after the status of a session changed here. Sessions not on the
   * service are left alone. When the service cannot be reached, the change is
   * marked pending and sent at the next sync.
   */
  pushStatus(sessionDir: string, status: SessionStatus): Promise<void> {
    return this.serialize(async () => {
      const metadata = await readSessionMetadata(sessionDir);
      const remote = parseRemoteSessionState(metadata.remote);
      if (!remote || typeof metadata.sessionId !== 'string') {
        return;
      }
      await this.sendStatus(sessionDir, metadata.sessionId, status, remote);
    });
  }

  private async sendStatus(
    sessionDir: string,
    sessionId: string,
    status: SessionStatus,
    remote: RemoteSessionState,
  ): Promise<void> {
    try {
      const client = await this.client();
      const result = await client.putStatus(sessionId, {
        status,
        expectedStatusUpdatedAt: remote.statusUpdatedAt,
      });
      // On a conflict the service's state wins, as the contract says.
      await updateSessionMetadata(sessionDir, {
        status: result.view.status,
        remote: remoteFromView(result.view, remote.uploadedAt),
      });
      if (result.conflict) {
        this.deps.onSessionsChanged?.();
      }
    } catch (error) {
      if (error instanceof FeedbackServiceError && error.status === 404) {
        // The session was deleted on the service: forget the link.
        await updateSessionMetadata(sessionDir, { remote: null });
        this.deps.onSessionsChanged?.();
        return;
      }
      await updateSessionMetadata(sessionDir, { remote: { ...remote, pendingStatus: true } });
      throw error;
    }
  }

  /** Sends pending local changes, then reads what changed on the service. */
  sync(): Promise<FeedbackServiceSyncResult> {
    return this.serialize(async () => {
      try {
        const client = await this.client();
        const sessions = await this.deps.listSessions();
        const byId = new Map<string, string>();
        for (const { dir, metadata } of sessions) {
          if (typeof metadata.sessionId === 'string') {
            byId.set(metadata.sessionId, dir);
          }
        }

        for (const [sessionId, dir] of byId) {
          const metadata = await readSessionMetadata(dir).catch(() => null);
          const remote = metadata ? parseRemoteSessionState(metadata.remote) : null;
          if (metadata && remote?.pendingStatus) {
            // One session the service refuses must not stop the others.
            await this.sendStatus(dir, sessionId, normalizeSessionStatus(metadata.status), remote).catch((error: unknown) => {
              console.warn(`[FeedbackSync] Could not send the status of ${sessionId}:`, errorMessage(error));
            });
          }
        }

        let updated = 0;
        let lastSeen = this.deps.getLastSync();
        let page = await client.changedStatuses({ since: lastSeen });
        for (let count = 0; count < MAX_PAGES; count += 1) {
          for (const view of page.sessions) {
            lastSeen = view.statusUpdatedAt;
            const dir = byId.get(view.sessionId);
            if (dir && (await this.applyView(dir, view))) {
              updated += 1;
            }
          }
          if (!page.cursor) {
            break;
          }
          page = await client.changedStatuses({ cursor: page.cursor });
        }
        if (lastSeen) {
          this.deps.setLastSync(lastSeen);
        }
        if (updated > 0) {
          this.deps.onSessionsChanged?.();
        }
        return { ok: true, updated };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    });
  }

  /** Writes the service's state into a local session; true when it changed. */
  private async applyView(sessionDir: string, view: RemoteSessionView): Promise<boolean> {
    const metadata = await readSessionMetadata(sessionDir).catch(() => null);
    if (!metadata) {
      return false;
    }
    const previous = parseRemoteSessionState(metadata.remote);
    if (previous?.pendingStatus) {
      // A local change still waits to be sent; the next sync settles it.
      return false;
    }
    const remote = remoteFromView(view, previous?.uploadedAt ?? view.contentUpdatedAt);
    const unchanged = previous !== null
      && normalizeSessionStatus(metadata.status) === view.status
      && previous.statusUpdatedAt === remote.statusUpdatedAt
      && previous.statusNote === remote.statusNote
      && previous.pullRequestUrl === remote.pullRequestUrl;
    if (unchanged) {
      return false;
    }
    await updateSessionMetadata(sessionDir, { status: view.status, remote });
    return true;
  }
}
