/**
 * Output IPC Handlers
 *
 * Registers IPC handlers for session output operations:
 * save, clipboard, session history, export, and deletion.
 */

import { app, clipboard, ipcMain, shell } from 'electron';
import * as fs from 'fs/promises';
import { join, basename, resolve } from 'path';
import { sessionController } from '../SessionController';
import {
  adaptSessionForReview,
  exportService,
  fileManager,
  outputManager,
  clipboardService,
  generateDocumentForFileManager,
} from '../output';
import {
  runReviewExportInPrivateDirectory,
  sanitizeReviewExportOptions,
  trustedReviewExportSession,
} from '../output/ReviewExportRequest';
import { updateSavedReviewSession } from '../output/SavedReviewUpdater';
import { isInsideDirectory, readSessionReport } from '../output/SessionReportReader';
import { writeAgentExport, type AgentExportSession } from '../output/AgentExport';
import { retranscribeSession } from '../output/SessionRetranscriber';
import { regenerateSessionReport } from '../output/SessionReportRegenerator';
import { getProviderConfigStore } from '../providers';
import { DEFAULT_PROFILE_ID, findProfile, profileInstructions } from '../../shared/reportProfiles';
import type { ReportFormat } from '../../shared/providerConfig';
import { isRetranscriptionEngine, transcribeSessionAudio } from '../transcription/SessionAudioTranscriber';
import { writeSessionStatus } from '../output/SessionStatusStore';
import { isSessionStatus, normalizeSessionStatus, SESSION_STATUS_LABELS, type SessionStatus } from '../../shared/sessionStatus';
import { getElectronTestReviewSaveDelay } from '../e2e/ElectronTestHarness';
import { processSession as aiProcessSession } from '../ai';
import {
  IPC_CHANNELS,
  type AgentExportResult,
  type AnalysisProvider,
  isAnalysisProvider,
  type ReportRegenerationResult,
  type RetranscriptionResult,
  type ReviewSession,
  type ReviewExportResult,
  type SaveResult,
  type SessionReportContent,
} from '../../shared/types';
import type { IpcContext } from './types';
import { getFeedbackSync } from '../feedbackService';
import { parseRemoteSessionState, type RemoteSessionState } from '../../shared/feedbackService';

// =============================================================================
// Session History Types and Helpers
// =============================================================================

interface ListedSessionMetadata {
  sessionId: string;
  startTime: number;
  endTime?: number;
  itemCount: number;
  screenshotCount: number;
  source?: {
    id: string;
    name?: string;
  };
  status?: unknown;
  remote?: unknown;
}

interface SessionHistoryItem {
  id: string;
  startTime: number;
  endTime: number;
  itemCount: number;
  screenshotCount: number;
  sourceName: string;
  firstThumbnail?: string;
  folder: string;
  transcriptionPreview?: string;
  status: SessionStatus;
  remote: RemoteSessionState | null;
}

async function waitForElectronTestReviewSaveDelay(): Promise<void> {
  const delayMs = getElectronTestReviewSaveDelay({
    requested: process.env.MARKUPRX_E2E === '1',
    isPackaged: app.isPackaged,
    value: process.env.MARKUPRX_E2E_REVIEW_SAVE_DELAY_MS,
  });

  if (delayMs > 0) {
    await new Promise<void>((resolveDelay) => {
      setTimeout(resolveDelay, delayMs);
    });
  }
}

function extractPreviewFromMarkdown(content: string): string | undefined {
  const blockMatch = content.match(/#### Feedback\s*\n> ([\s\S]*?)(?:\n\n|\n---|$)/);
  const fallbackLine = content.split('\n').find((line) => line.startsWith('> '));
  const rawPreview = blockMatch?.[1] || fallbackLine?.replace(/^>\s*/, '');

  if (!rawPreview) {
    return undefined;
  }

  const singleLine = rawPreview.replace(/\n>\s*/g, ' ').replace(/\s+/g, ' ').trim();
  return singleLine.slice(0, 220);
}

async function resolveSessionThumbnail(sessionDir: string): Promise<string | undefined> {
  const screenshotsDir = join(sessionDir, 'screenshots');

  try {
    const files = await fs.readdir(screenshotsDir);
    const firstImage = files
      .filter((file) => /\.(png|jpe?g|webp)$/i.test(file))
      .sort()[0];

    if (!firstImage) {
      return undefined;
    }

    return join(screenshotsDir, firstImage);
  } catch {
    return undefined;
  }
}

async function buildSessionHistoryItem(
  dir: string,
  metadata: ListedSessionMetadata
): Promise<SessionHistoryItem> {
  const markdownPath = join(dir, 'feedback-report.md');

  let transcriptionPreview: string | undefined;
  try {
    const markdown = await fs.readFile(markdownPath, 'utf-8');
    transcriptionPreview = extractPreviewFromMarkdown(markdown);
  } catch {
    transcriptionPreview = undefined;
  }

  return {
    id: metadata.sessionId,
    startTime: metadata.startTime,
    endTime: metadata.endTime || metadata.startTime,
    itemCount: metadata.itemCount || 0,
    screenshotCount: metadata.screenshotCount || 0,
    sourceName: metadata.source?.name || 'Feedback Session',
    firstThumbnail: await resolveSessionThumbnail(dir),
    folder: dir,
    transcriptionPreview,
    status: normalizeSessionStatus(metadata.status),
    remote: parseRemoteSessionState(metadata.remote),
  };
}

export async function listSessionHistoryItems(): Promise<SessionHistoryItem[]> {
  const sessions = await fileManager.listSessions();
  const items = await Promise.all(
    sessions.map(({ dir, metadata }) =>
      buildSessionHistoryItem(dir, metadata as ListedSessionMetadata)
    )
  );
  return items.sort((a, b) => b.startTime - a.startTime);
}

// On Windows a file another process still holds (the player, an antivirus scan)
// makes rm fail with EBUSY or EPERM for a moment: retry before giving up.
const REMOVE_SESSION_FOLDER = { recursive: true, force: true, maxRetries: 5, retryDelay: 200 } as const;

async function getSessionHistoryItem(sessionId: string): Promise<SessionHistoryItem | null> {
  const sessions = await listSessionHistoryItems();
  return sessions.find((session) => session.id === sessionId) || null;
}

async function getSavedSessionDirectory(sessionId: string): Promise<string | null> {
  const sessions = await fileManager.listSessions();
  return sessions.find(({ metadata }) => metadata.sessionId === sessionId)?.dir ?? null;
}

async function exportSessionFolders(sessionIds: string[]): Promise<string> {
  const sessions = await listSessionHistoryItems();
  const selected = sessions.filter((session) => sessionIds.includes(session.id));

  if (!selected.length) {
    throw new Error('No matching sessions found. Make sure the selected sessions still exist in your session history.');
  }

  const exportRoot = join(fileManager.getOutputDirectory(), 'exports');
  const bundleDir = join(exportRoot, `bundle-${Date.now()}`);
  await fs.mkdir(bundleDir, { recursive: true });

  for (const session of selected) {
    const destination = join(bundleDir, basename(session.folder));
    await fs.cp(session.folder, destination, { recursive: true });
  }

  return bundleDir;
}

const MAX_AGENT_EXPORT_SESSIONS = 200;

async function exportSessionsForAgent(sessionIds: unknown): Promise<AgentExportResult> {
  if (
    !Array.isArray(sessionIds)
    || sessionIds.length === 0
    || sessionIds.length > MAX_AGENT_EXPORT_SESSIONS
    || sessionIds.some((id) => typeof id !== 'string' || id.length === 0)
  ) {
    return { success: false, error: 'Invalid session IDs' };
  }
  const requested = new Set(sessionIds as string[]);
  const outputDirectory = fileManager.getOutputDirectory();
  const selected = (await listSessionHistoryItems())
    .filter((session) => requested.has(session.id))
    .filter((session) => isInsideDirectory(session.folder, outputDirectory))
    .sort((a, b) => a.startTime - b.startTime);
  if (!selected.length) {
    return { success: false, error: 'None of the selected sessions exist anymore.' };
  }

  const sessions: AgentExportSession[] = [];
  for (const session of selected) {
    const report = await readSessionReport(session.id, session.folder, outputDirectory);
    sessions.push({
      id: session.id,
      sourceName: session.sourceName,
      startTime: session.startTime,
      endTime: session.endTime,
      status: SESSION_STATUS_LABELS[session.status],
      folder: session.folder,
      reportPath: report.reportPath,
      markdown: report.markdown,
      screenshots: report.screenshots,
    });
  }

  const path = await writeAgentExport(outputDirectory, sessions);
  clipboard.writeText(path);
  return { success: true, path, sessionCount: sessions.length, skipped: requested.size - sessions.length };
}

// =============================================================================
// IPC Registration
// =============================================================================

export function registerOutputHandlers(ctx: IpcContext): void {
  const { getSettingsManager } = ctx;

  ipcMain.handle(IPC_CHANNELS.OUTPUT_SAVE, async (
    _,
    reviewSession?: ReviewSession,
    savedSessionDir?: string,
  ): Promise<SaveResult> => {
    try {
      if (reviewSession !== undefined || savedSessionDir !== undefined) {
        if (!reviewSession || typeof savedSessionDir !== 'string') {
          return { success: false, error: 'A review session and saved report folder are required.' };
        }
        await waitForElectronTestReviewSaveDelay();
        return await updateSavedReviewSession(
          reviewSession,
          savedSessionDir,
          fileManager.getOutputDirectory(),
        );
      }

      const session = sessionController.getSession();
      if (!session) {
        return { success: false, error: 'No session to save' };
      }

      const settingsManager = getSettingsManager();
      const { document } = settingsManager
        ? await aiProcessSession(session, {
            settingsManager,
            projectName: session.metadata?.sourceName || 'Feedback Session',
            screenshotDir: './screenshots',
          })
        : {
            document: generateDocumentForFileManager(session, {
              projectName: session.metadata?.sourceName || 'Feedback Session',
              screenshotDir: './screenshots',
            }),
          };

      const result = await fileManager.saveSession(session, document);
      return {
        success: result.success,
        path: result.sessionDir,
        error: result.error,
      };
    } catch (error) {
      console.error('[Main] Failed to save session:', error);
      return { success: false, error: (error as Error).message };
    }
  });

  ipcMain.handle(IPC_CHANNELS.OUTPUT_COPY_CLIPBOARD, async (): Promise<boolean> => {
    try {
      const session = sessionController.getSession();
      if (!session) {
        console.warn('[Main] No session to copy');
        return false;
      }

      return await outputManager.copySessionSummary(session);
    } catch (error) {
      console.error('[Main] Failed to copy to clipboard:', error);
      return false;
    }
  });

  ipcMain.handle(
    IPC_CHANNELS.OUTPUT_EXPORT,
    async (_, rendererSession: unknown, rendererOptions: unknown): Promise<ReviewExportResult> => {
      try {
        const options = sanitizeReviewExportOptions(rendererOptions);
        const controllerSession = sessionController.getSession();
        const mainOwnedReview = controllerSession
          ? adaptSessionForReview(controllerSession)
          : null;
        const session = await trustedReviewExportSession(
          rendererSession as ReviewSession,
          {
            mainOwnedSession: mainOwnedReview,
            sessionDirectory: null,
            resolveSessionDirectory: () => getSavedSessionDirectory(mainOwnedReview?.id ?? ''),
            outputRoot: fileManager.getOutputDirectory(),
            format: options.format,
            includeImages: options.includeImages,
          },
        );
        const result = await runReviewExportInPrivateDirectory(
          fileManager.getOutputDirectory(),
          session,
          options,
          async (outputPath) => {
            const exportOptions = {
              ...options,
              outputPath,
              ...(options.format === 'markdown' ? { screenshotDir: './assets' } : {}),
            };
            return exportService.export(session, exportOptions);
          },
        );
        if (!result.success) {
          return {
            success: false,
            status: 'error',
            error: result.error || 'Unable to export the feedback session.',
          };
        }
        return {
          success: true,
          status: 'success',
          path: result.outputPath,
          format: result.format,
          ...(result.fileSize === undefined ? {} : { fileSize: result.fileSize }),
        };
      } catch (error) {
        console.error('[Main] Failed to export review session:', error);
        return {
          success: false,
          status: 'error',
          error: error instanceof Error ? error.message : 'Unable to export the feedback session.',
        };
      }
    },
  );

  ipcMain.handle(IPC_CHANNELS.OUTPUT_OPEN_FOLDER, async (_, sessionDir?: unknown) => {
    try {
      if (sessionDir !== undefined && typeof sessionDir !== 'string') {
        return { success: false, error: 'Invalid directory path' };
      }
      const baseDir = fileManager.getOutputDirectory();
      const dir = sessionDir || baseDir;
      // Path containment: only allow opening paths within the output directory
      const resolved = resolve(dir);
      if (sessionDir && !resolved.startsWith(resolve(baseDir))) {
        return { success: false, error: 'Invalid directory path' };
      }
      await shell.openPath(resolved);
      return { success: true };
    } catch (error) {
      console.error('[Main] Failed to open folder:', error);
      return { success: false, error: 'Failed to open folder' };
    }
  });

  ipcMain.handle(IPC_CHANNELS.OUTPUT_LIST_SESSIONS, async () => {
    try {
      return await listSessionHistoryItems();
    } catch (error) {
      console.error('[Main] Failed to list sessions:', error);
      return [];
    }
  });

  ipcMain.handle(IPC_CHANNELS.OUTPUT_GET_SESSION_METADATA, async (_, sessionId: string) => {
    try {
      return await getSessionHistoryItem(sessionId);
    } catch (error) {
      console.error('[Main] Failed to get session metadata:', error);
      return null;
    }
  });

  ipcMain.handle(
    IPC_CHANNELS.OUTPUT_READ_SESSION_REPORT,
    async (_, sessionId: unknown): Promise<SessionReportContent | null> => {
      if (typeof sessionId !== 'string' || sessionId.length === 0) {
        return null;
      }
      try {
        const session = await getSessionHistoryItem(sessionId);
        if (!session) {
          return null;
        }
        return await readSessionReport(session.id, session.folder, fileManager.getOutputDirectory());
      } catch (error) {
        console.error('[Main] Failed to read session report:', error);
        return null;
      }
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.OUTPUT_SET_SESSION_STATUS,
    async (_, sessionId: unknown, status: unknown): Promise<{ success: boolean; error?: string }> => {
      if (typeof sessionId !== 'string' || sessionId.length === 0) {
        return { success: false, error: 'Invalid session ID' };
      }
      if (!isSessionStatus(status)) {
        return { success: false, error: 'Invalid session status' };
      }
      try {
        const dir = await getSavedSessionDirectory(sessionId);
        if (!dir) {
          return { success: false, error: 'Session not found' };
        }
        if (!resolve(dir).startsWith(resolve(fileManager.getOutputDirectory()))) {
          return { success: false, error: 'Invalid session path' };
        }
        await writeSessionStatus(dir, status);
        // A session already on the feedback service sends the change there too.
        void getFeedbackSync()?.pushStatus(dir, status).catch((error: unknown) => {
          console.warn('[Main] Status kept locally; it will be sent at the next sync:', error);
        });
        return { success: true };
      } catch (error) {
        console.error('[Main] Failed to set session status:', error);
        return { success: false, error: 'Failed to save the session status' };
      }
    },
  );

  ipcMain.handle(IPC_CHANNELS.OUTPUT_DELETE_SESSION, async (_, sessionId: string) => {
    try {
      if (typeof sessionId !== 'string' || sessionId.length === 0) {
        return { success: false, error: 'Invalid session ID' };
      }
      const session = await getSessionHistoryItem(sessionId);
      if (!session) {
        return { success: false, error: 'Session not found' };
      }
      // Path containment: only delete folders within the output directory
      const baseDir = fileManager.getOutputDirectory();
      if (!resolve(session.folder).startsWith(resolve(baseDir))) {
        return { success: false, error: 'Invalid session path' };
      }

      await fs.rm(session.folder, REMOVE_SESSION_FOLDER);
      ctx.getWorkspaceWindow?.()?.webContents.send(IPC_CHANNELS.WORKSPACE_SESSIONS_CHANGED, {});
      return { success: true };
    } catch (error) {
      console.error('[Main] Failed to delete session:', error);
      return { success: false, error: 'Failed to delete session' };
    }
  });

  ipcMain.handle(IPC_CHANNELS.OUTPUT_DELETE_SESSIONS, async (_, sessionIds: string[]) => {
    if (!Array.isArray(sessionIds)) {
      return { success: false, deleted: [], failed: [] };
    }

    const deleted: string[] = [];
    const failed: string[] = [];
    const baseDir = fileManager.getOutputDirectory();

    for (const sessionId of sessionIds) {
      try {
        if (typeof sessionId !== 'string' || sessionId.length === 0) {
          failed.push(String(sessionId));
          continue;
        }

        const session = await getSessionHistoryItem(sessionId);
        if (!session) {
          failed.push(sessionId);
          continue;
        }

        // Path containment: only delete folders within the output directory
        if (!resolve(session.folder).startsWith(resolve(baseDir))) {
          failed.push(sessionId);
          continue;
        }

        await fs.rm(session.folder, REMOVE_SESSION_FOLDER);
        deleted.push(sessionId);
      } catch {
        failed.push(sessionId);
      }
    }

    if (deleted.length > 0) {
      ctx.getWorkspaceWindow?.()?.webContents.send(IPC_CHANNELS.WORKSPACE_SESSIONS_CHANGED, {});
    }
    return {
      success: failed.length === 0,
      deleted,
      failed,
    };
  });

  const ALLOWED_EXPORT_FORMATS = new Set(['markdown', 'json', 'pdf']);

  ipcMain.handle(
    IPC_CHANNELS.OUTPUT_EXPORT_SESSION,
    async (_, sessionId: unknown, format: unknown = 'markdown') => {
      try {
        if (typeof sessionId !== 'string' || sessionId.length === 0) {
          return { success: false, error: 'Invalid session ID' };
        }
        const safeFormat = typeof format === 'string' && ALLOWED_EXPORT_FORMATS.has(format) ? format : 'markdown';
        console.log(`[Main] Exporting session ${sessionId} as ${safeFormat}`);
        const exportPath = await exportSessionFolders([sessionId]);
        return { success: true, path: exportPath };
      } catch (error) {
        console.error('[Main] Failed to export session:', error);
        return { success: false, error: 'Failed to export session' };
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.OUTPUT_EXPORT_SESSIONS,
    async (_, sessionIds: unknown, format: unknown = 'markdown') => {
      try {
        if (!Array.isArray(sessionIds) || sessionIds.some((id) => typeof id !== 'string')) {
          return { success: false, error: 'Invalid session IDs' };
        }
        const safeFormat = typeof format === 'string' && ALLOWED_EXPORT_FORMATS.has(format) ? format : 'markdown';
        console.log(`[Main] Exporting ${sessionIds.length} sessions as ${safeFormat}`);
        const exportPath = await exportSessionFolders(sessionIds as string[]);
        return { success: true, path: exportPath };
      } catch (error) {
        console.error('[Main] Failed to export sessions:', error);
        return { success: false, error: 'Failed to export sessions' };
      }
    }
  );

  ipcMain.handle(IPC_CHANNELS.OUTPUT_EXPORT_FOR_AGENT, async (_, sessionIds: unknown): Promise<AgentExportResult> => {
    try {
      return await exportSessionsForAgent(sessionIds);
    } catch (error) {
      console.error('[Main] Failed to export sessions for an agent:', error);
      return { success: false, error: 'Failed to export the sessions for an agent' };
    }
  });

  const retranscribing = new Set<string>();
  ipcMain.handle(
    IPC_CHANNELS.OUTPUT_RETRANSCRIBE_SESSION,
    async (_, sessionId: unknown, engine: unknown): Promise<RetranscriptionResult> => {
      if (typeof sessionId !== 'string' || sessionId.length === 0) {
        return { success: false, error: 'Invalid session ID' };
      }
      if (!isRetranscriptionEngine(engine)) {
        return { success: false, error: 'Choose a Whisper model or a provider.' };
      }
      if (!['idle', 'complete', 'error'].includes(sessionController.getState())) {
        return { success: false, error: 'Finish the current recording before transcribing a session again.' };
      }
      if (retranscribing.has(sessionId)) {
        return { success: false, error: 'This session is already being transcribed again.' };
      }
      retranscribing.add(sessionId);
      try {
        const session = await getSessionHistoryItem(sessionId);
        if (!session) {
          return { success: false, error: 'Session not found' };
        }
        const result = await retranscribeSession(session.folder, {
          outputRoot: fileManager.getOutputDirectory(),
          transcribe: (audio) => transcribeSessionAudio(engine, audio),
        });
        if (result.success) {
          ctx.getWorkspaceWindow?.()?.webContents.send(
            IPC_CHANNELS.WORKSPACE_SESSIONS_CHANGED,
            { sessionId },
          );
        }
        return result;
      } catch (error) {
        console.error('[Main] Failed to transcribe the session again:', error);
        return { success: false, error: 'Failed to transcribe the session again.' };
      } finally {
        retranscribing.delete(sessionId);
      }
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.OUTPUT_REGENERATE_REPORT,
    async (_, sessionId: unknown, request: unknown): Promise<ReportRegenerationResult> => {
      if (typeof sessionId !== 'string' || sessionId.length === 0) {
        return { success: false, error: 'Invalid session ID' };
      }
      const choice = parseReportRegenerationRequest(request);
      if ('error' in choice) {
        return { success: false, error: choice.error };
      }
      const settingsManager = getSettingsManager();
      if (!settingsManager) {
        return { success: false, error: 'Settings are not ready yet.' };
      }
      if (!['idle', 'complete', 'error'].includes(sessionController.getState())) {
        return { success: false, error: 'Finish the current recording before writing a report again.' };
      }
      if (retranscribing.has(sessionId)) {
        return { success: false, error: 'This session is already being processed again.' };
      }
      retranscribing.add(sessionId);
      try {
        const session = await getSessionHistoryItem(sessionId);
        if (!session) {
          return { success: false, error: 'Session not found' };
        }
        const result = await regenerateSessionReport(session.folder, choice, {
          outputRoot: fileManager.getOutputDirectory(),
          analyze: (rebuilt) => aiProcessSession(rebuilt, {
            settingsManager,
            projectName: rebuilt.metadata?.sourceName || 'Feedback Session',
            screenshotDir: './screenshots',
            selection: { provider: choice.provider, modelId: choice.model },
          }),
        });
        if (result.success) {
          ctx.getWorkspaceWindow?.()?.webContents.send(
            IPC_CHANNELS.WORKSPACE_SESSIONS_CHANGED,
            { sessionId },
          );
        }
        return result;
      } catch (error) {
        console.error('[Main] Failed to write the report again:', error);
        return { success: false, error: 'Failed to write the report again.' };
      } finally {
        retranscribing.delete(sessionId);
      }
    },
  );

  // Legacy clipboard handler
  ipcMain.handle(IPC_CHANNELS.COPY_TO_CLIPBOARD, async (_, text: string) => {
    const success = await clipboardService.copyWithNotification(text);
    return { success };
  });
}

const MAX_MODEL_LENGTH = 200;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

/** Validate the workspace's choice and resolve its profile from providers.json. */
export function parseReportRegenerationRequest(request: unknown):
  | { error: string }
  | {
      provider: AnalysisProvider;
      model: string | null;
      profile: string;
      instructions: { prompt: string; language: string };
      format: ReportFormat;
    } {
  if (!request || typeof request !== 'object') {
    return { error: 'Choose a provider for the report.' };
  }
  const { provider, model, profileId } = request as Record<string, unknown>;
  if (!isAnalysisProvider(provider)) {
    return { error: 'Choose a provider for the report.' };
  }
  if (model !== undefined && model !== null
    && (typeof model !== 'string' || model.length > MAX_MODEL_LENGTH || CONTROL_CHARACTERS.test(model))) {
    return { error: 'The model name is not valid.' };
  }
  const trimmedModel = typeof model === 'string' && model.trim() ? model.trim() : null;
  if (profileId !== undefined && profileId !== null && typeof profileId !== 'string') {
    return { error: 'The report profile is not valid.' };
  }
  // Without a profile, the default one applies, as for a new session.
  const config = getProviderConfigStore().getState().config;
  const profile = findProfile(config, profileId || DEFAULT_PROFILE_ID);
  if (!profile) {
    return { error: 'This report profile no longer exists in providers.json.' };
  }
  return {
    provider,
    model: trimmedModel,
    profile: profile.name,
    instructions: profileInstructions(profile, config),
    format: profile.format,
  };
}

