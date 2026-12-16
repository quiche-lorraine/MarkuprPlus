/**
 * IPC for the hosted feedback service: token, connection test, sending a
 * session and syncing statuses.
 *
 * The token never goes back to the renderer: it can only be set, checked for
 * and deleted.
 */

import { ipcMain } from 'electron';
import { IPC_CHANNELS } from '../../shared/types';
import type {
  FeedbackServiceConnectionResult,
  FeedbackServiceSyncResult,
  FeedbackServiceUploadResult,
} from '../../shared/feedbackService';
import { FEEDBACK_SERVICE_SECRET, getFeedbackSync } from '../feedbackService';
import { fileManager } from '../output';
import { isInsideDirectory } from '../output/SessionReportReader';
import type { IpcContext } from './types';

const MAX_TOKEN_LENGTH = 512;

async function findSessionDirectory(sessionId: string): Promise<string | null> {
  const sessions = await fileManager.listSessions();
  const dir = sessions.find(({ metadata }) => metadata.sessionId === sessionId)?.dir ?? null;
  return dir && isInsideDirectory(dir, fileManager.getOutputDirectory()) ? dir : null;
}

export function registerFeedbackServiceHandlers(ctx: IpcContext): void {
  ipcMain.handle(IPC_CHANNELS.FEEDBACK_SERVICE_SET_TOKEN, async (_, token: unknown): Promise<boolean> => {
    const settings = ctx.getSettingsManager();
    if (!settings || typeof token !== 'string') {
      return false;
    }
    const trimmed = token.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_TOKEN_LENGTH || /\s/.test(trimmed)) {
      return false;
    }
    await settings.setApiKey(FEEDBACK_SERVICE_SECRET, trimmed);
    return true;
  });

  ipcMain.handle(IPC_CHANNELS.FEEDBACK_SERVICE_HAS_TOKEN, async (): Promise<boolean> => {
    return (await ctx.getSettingsManager()?.hasApiKey(FEEDBACK_SERVICE_SECRET)) ?? false;
  });

  ipcMain.handle(IPC_CHANNELS.FEEDBACK_SERVICE_DELETE_TOKEN, async (): Promise<boolean> => {
    const settings = ctx.getSettingsManager();
    if (!settings) {
      return false;
    }
    await settings.deleteApiKey(FEEDBACK_SERVICE_SECRET);
    return true;
  });

  ipcMain.handle(
    IPC_CHANNELS.FEEDBACK_SERVICE_TEST,
    async (_, url: unknown, token: unknown): Promise<FeedbackServiceConnectionResult> => {
      const sync = getFeedbackSync();
      if (!sync) {
        return { ok: false, error: 'The feedback service is not ready yet.' };
      }
      return sync.testConnection(
        typeof url === 'string' ? url : undefined,
        typeof token === 'string' && token.trim().length > 0 ? token.trim() : undefined,
      );
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.FEEDBACK_SERVICE_UPLOAD_SESSION,
    async (_, sessionId: unknown): Promise<FeedbackServiceUploadResult> => {
      const sync = getFeedbackSync();
      if (!sync) {
        return { ok: false, error: 'The feedback service is not ready yet.' };
      }
      if (typeof sessionId !== 'string' || sessionId.length === 0) {
        return { ok: false, error: 'Invalid session ID' };
      }
      const dir = await findSessionDirectory(sessionId);
      if (!dir) {
        return { ok: false, error: 'Session not found' };
      }
      return sync.uploadSession(dir);
    },
  );

  ipcMain.handle(IPC_CHANNELS.FEEDBACK_SERVICE_SYNC, async (): Promise<FeedbackServiceSyncResult> => {
    const sync = getFeedbackSync();
    if (!sync) {
      return { ok: false, error: 'The feedback service is not ready yet.' };
    }
    return sync.sync();
  });
}
