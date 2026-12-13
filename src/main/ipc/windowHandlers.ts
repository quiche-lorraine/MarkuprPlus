/**
 * Window IPC Handlers
 *
 * Registers IPC handlers for window control, popover management,
 * app version, Windows taskbar, transcription tiers, and Whisper model management.
 */

import { ipcMain, app, BrowserWindow } from 'electron';
import { tierManager } from '../transcription/TierManager';
import { DEFAULT_DOWNLOAD_MODEL, modelDownloadManager } from '../transcription/ModelDownloadManager';
import { whisperService } from '../transcription/WhisperService';
import type { WhisperModel } from '../transcription/types';
import { POPOVER_SIZES } from '../windows';
import {
  IPC_CHANNELS,
  LOCAL_WHISPER_MODELS,
  type TranscriptionTier as UiTranscriptionTier,
  type TranscriptionTierStatus,
} from '../../shared/types';
import { parseWorkspaceNavigation } from '../../shared/workspaceNavigation';
import type { IpcContext } from './types';

/** Fields of a settings-updated notice that are passed between windows. */
function sanitizeSettingsNotice(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null) return {};
  const notice: Record<string, string> = {};
  for (const key of ['type', 'provider', 'key'] as const) {
    const field = (value as Record<string, unknown>)[key];
    if (typeof field === 'string' && field.length <= 100) notice[key] = field;
  }
  return notice;
}

export function registerWindowHandlers(
  ctx: Pick<
    IpcContext,
    | 'getMainWindow'
    | 'getPopover'
    | 'getWindowsTaskbar'
    | 'openWorkspace'
    | 'takeWorkspaceNavigation'
    | 'getWorkspaceWindow'
  >,
): void {
  const {
    getMainWindow,
    getPopover,
    getWindowsTaskbar,
    openWorkspace,
    takeWorkspaceNavigation,
    getWorkspaceWindow,
  } = ctx;

  // Settings live in the workspace, so model downloads report to both windows.
  const sendDownloadEvent = (channel: string, payload: unknown): void => {
    for (const window of [getMainWindow(), getWorkspaceWindow?.() ?? null]) {
      if (window && !window.isDestroyed()) window.webContents.send(channel, payload);
    }
  };
  // Startup downloads have no invoking renderer, so observe the manager globally.
  modelDownloadManager.onProgress((progress) => {
    sendDownloadEvent(IPC_CHANNELS.WHISPER_DOWNLOAD_PROGRESS, progress);
  });
  modelDownloadManager.onComplete((result) => {
    // Re-read the models so the default choice (or the best model) is used.
    if (result.success) whisperService.refreshModels();
    sendDownloadEvent(IPC_CHANNELS.WHISPER_DOWNLOAD_COMPLETE, { model: result.model, path: result.path });
  });
  modelDownloadManager.onError((error, model) => {
    sendDownloadEvent(IPC_CHANNELS.WHISPER_DOWNLOAD_ERROR, { model, error: error.message });
  });

  // -------------------------------------------------------------------------
  // App Version
  // -------------------------------------------------------------------------

  ipcMain.handle(IPC_CHANNELS.APP_VERSION, () => {
    return app.getVersion();
  });

  // -------------------------------------------------------------------------
  // Window Control
  // -------------------------------------------------------------------------

  ipcMain.handle(IPC_CHANNELS.WINDOW_MINIMIZE, () => {
    getMainWindow()?.minimize();
    return { success: true };
  });

  ipcMain.handle(IPC_CHANNELS.WINDOW_HIDE, () => {
    const popover = getPopover();
    if (popover) {
      popover.hide();
    } else {
      getMainWindow()?.hide();
    }
    return { success: true };
  });

  ipcMain.handle(IPC_CHANNELS.WINDOW_CLOSE, () => {
    getMainWindow()?.close();
    return { success: true };
  });

  ipcMain.handle(IPC_CHANNELS.WINDOW_OPEN_WORKSPACE, (_event, rawNavigation?: unknown) => {
    if (!openWorkspace) {
      return { success: false };
    }
    const navigation = rawNavigation === undefined ? null : parseWorkspaceNavigation(rawNavigation);
    if (rawNavigation !== undefined && !navigation) {
      return { success: false, error: 'Invalid workspace navigation' };
    }
    openWorkspace(navigation ?? undefined);
    return { success: true };
  });

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_TAKE_PENDING_NAVIGATION, () => (
    takeWorkspaceNavigation?.() ?? null
  ));

  // A window changed settings: tell the other windows so they reload them.
  ipcMain.on(IPC_CHANNELS.SETTINGS_BROADCAST, (event, rawNotice: unknown) => {
    const notice = sanitizeSettingsNotice(rawNotice);
    for (const window of BrowserWindow.getAllWindows()) {
      if (window.isDestroyed() || window.webContents === event.sender) continue;
      window.webContents.send(IPC_CHANNELS.SETTINGS_UPDATED_ELSEWHERE, notice);
    }
  });

  // -------------------------------------------------------------------------
  // Popover Control (Menu Bar Mode)
  // -------------------------------------------------------------------------

  ipcMain.handle(IPC_CHANNELS.POPOVER_RESIZE, (_, width: unknown, height: unknown) => {
    if (typeof width !== 'number' || typeof height !== 'number' ||
        width < 100 || width > 2000 || height < 50 || height > 2000 ||
        !Number.isFinite(width) || !Number.isFinite(height)) {
      return { success: false, error: 'Invalid dimensions' };
    }
    const popover = getPopover();
    if (popover) {
      popover.resize(Math.round(width), Math.round(height));
      return { success: true };
    }
    return { success: false, error: 'Popover not initialized' };
  });

  ipcMain.handle(IPC_CHANNELS.POPOVER_RESIZE_TO_STATE, (_, state: unknown) => {
    if (typeof state !== 'string' || !Object.prototype.hasOwnProperty.call(POPOVER_SIZES, state)) {
      return { success: false, error: 'Invalid popover state' };
    }
    const popover = getPopover();
    if (popover) {
      popover.resizeToState(state as keyof typeof POPOVER_SIZES);
      return { success: true };
    }
    return { success: false, error: 'Popover not initialized' };
  });

  ipcMain.handle(IPC_CHANNELS.POPOVER_SHOW, () => {
    getPopover()?.show();
    return { success: true };
  });

  ipcMain.handle(IPC_CHANNELS.POPOVER_HIDE, () => {
    getPopover()?.hide();
    return { success: true };
  });

  ipcMain.handle(IPC_CHANNELS.POPOVER_TOGGLE, () => {
    getPopover()?.toggle();
    return { success: true };
  });

  // -------------------------------------------------------------------------
  // Windows Taskbar (Windows-specific)
  // -------------------------------------------------------------------------

  ipcMain.handle(
    IPC_CHANNELS.TASKBAR_SET_PROGRESS,
    (_, progress: unknown) => {
      if (typeof progress !== 'number' || !Number.isFinite(progress)) {
        return { success: false, error: 'Invalid progress value' };
      }
      getWindowsTaskbar()?.setProgress(Math.max(0, Math.min(1, progress)));
      return { success: true };
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.TASKBAR_FLASH_FRAME,
    (_, count?: unknown) => {
      const sanitizedCount = typeof count === 'number' && Number.isFinite(count) && count > 0
        ? Math.min(Math.floor(count), 10)
        : undefined;
      getWindowsTaskbar()?.flashFrame(sanitizedCount);
      return { success: true };
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.TASKBAR_SET_OVERLAY,
    (_, state: unknown) => {
      const allowedStates = new Set(['recording', 'processing', 'none']);
      if (typeof state !== 'string' || !allowedStates.has(state)) {
        return { success: false, error: 'Invalid overlay state' };
      }
      getWindowsTaskbar()?.setOverlayIcon(state as 'recording' | 'processing' | 'none');
      return { success: true };
    }
  );

  // -------------------------------------------------------------------------
  // Transcription Tier Control
  // -------------------------------------------------------------------------

  ipcMain.handle(
    IPC_CHANNELS.TRANSCRIPTION_GET_TIER_STATUSES,
    async (): Promise<TranscriptionTierStatus[]> => {
      const statuses = await tierManager.getTierStatuses();

      return statuses.map((status) => {
        if (tierManager.tierProvidesTranscription(status.tier)) {
          return status;
        }

        return {
          ...status,
          available: false,
          reason: 'Not supported for narrated feedback reports',
        };
      });
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.TRANSCRIPTION_GET_CURRENT_TIER,
    async (): Promise<UiTranscriptionTier | null> => {
      const preferred = tierManager.getPreferredTier();
      if (preferred !== 'auto') {
        return preferred;
      }

      const active = tierManager.getCurrentTier();
      if (active) {
        return active;
      }

      const best = await tierManager.selectBestTier();
      if (tierManager.tierProvidesTranscription(best)) {
        return best;
      }

      return null;
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.TRANSCRIPTION_SET_TIER,
    (_, tier: UiTranscriptionTier): { success: boolean; error?: string } => {
      try {
        const validTiers = new Set(['auto', 'whisper', 'timer-only']);
        if (!validTiers.has(tier)) {
          return { success: false, error: `Tier "${tier}" is no longer supported.` };
        }
        tierManager.setPreferredTier(tier as 'auto' | 'whisper' | 'timer-only');
        return { success: true };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to set transcription tier.',
        };
      }
    }
  );

  // -------------------------------------------------------------------------
  // Whisper Model Channels
  // -------------------------------------------------------------------------

  ipcMain.handle(IPC_CHANNELS.WHISPER_CHECK_MODEL, () => {
    const hasAnyModel = modelDownloadManager.hasAnyModel();
    const downloadedModels: string[] = [];
    const models: readonly WhisperModel[] = LOCAL_WHISPER_MODELS;

    for (const model of models) {
      if (modelDownloadManager.isModelDownloaded(model)) {
        downloadedModels.push(model);
      }
    }

    // The model transcriptions actually use: the chosen default, or the best one.
    const activeModelPath = hasAnyModel ? whisperService.getActiveModelPath() : null;
    const defaultModel = hasAnyModel
      ? models.find((model) => modelDownloadManager.getModelPath(model) === activeModelPath)
        ?? modelDownloadManager.getDefaultModel()
      : null;
    const recommendedModel = DEFAULT_DOWNLOAD_MODEL;
    const recommendedInfo = modelDownloadManager.getModelInfo(recommendedModel);

    return {
      hasAnyModel,
      defaultModel,
      downloadedModels,
      recommendedModel,
      recommendedModelSizeMB: recommendedInfo.sizeMB,
      downloadStatus: modelDownloadManager.getDownloadStatus(recommendedModel),
    };
  });

  ipcMain.handle(IPC_CHANNELS.WHISPER_HAS_TRANSCRIPTION_CAPABILITY, async () => {
    return tierManager.hasTranscriptionCapability();
  });

  ipcMain.handle(IPC_CHANNELS.WHISPER_GET_AVAILABLE_MODELS, () => {
    const models = modelDownloadManager.getAvailableModels();
    const activeModelPath = whisperService.getActiveModelPath();
    return models.map((info) => {
      const model = info.name as WhisperModel;
      const isDownloaded = modelDownloadManager.isModelDownloaded(model);
      const status = modelDownloadManager.getDownloadStatus(model);
      return {
        name: info.name,
        filename: info.filename,
        sizeMB: info.sizeMB,
        ramRequired: info.ramRequired,
        quality: info.quality,
        isDownloaded,
        isActive: isDownloaded && modelDownloadManager.getModelPath(model) === activeModelPath,
        isDownloading: status?.isDownloading ?? false,
        downloadPercent: status?.percent ?? null,
      };
    });
  });

  const ALLOWED_WHISPER_MODELS = new Set<string>(LOCAL_WHISPER_MODELS);

  ipcMain.handle(IPC_CHANNELS.WHISPER_DOWNLOAD_MODEL, async (_, model: unknown) => {
    if (typeof model !== 'string' || !ALLOWED_WHISPER_MODELS.has(model)) {
      return { success: false, error: 'Invalid model name' };
    }
    try {
      const result = await modelDownloadManager.downloadModel(model as WhisperModel);
      return { success: result.success };
    } catch (error) {
      console.error('[Main] Failed to download Whisper model:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  });

  ipcMain.handle(IPC_CHANNELS.WHISPER_CANCEL_DOWNLOAD, (_, model: unknown) => {
    if (typeof model !== 'string' || !ALLOWED_WHISPER_MODELS.has(model)) {
      return { success: false, error: 'Invalid model name' };
    }
    modelDownloadManager.cancelDownload(model as WhisperModel);
    return { success: true };
  });

  ipcMain.handle(IPC_CHANNELS.WHISPER_DELETE_MODEL, (_, model: unknown) => {
    if (typeof model !== 'string' || !ALLOWED_WHISPER_MODELS.has(model)) {
      return { success: false, error: 'Invalid model name' };
    }
    if (modelDownloadManager.isDownloading(model as WhisperModel)) {
      return { success: false, error: 'This model is being downloaded. Cancel the download first.' };
    }
    try {
      modelDownloadManager.deleteModel(model as WhisperModel);
      // A deleted default falls back to the best model still downloaded.
      whisperService.refreshModels();
      return { success: true };
    } catch (error) {
      console.error('[Main] Failed to delete Whisper model:', error);
      return { success: false, error: 'Failed to delete the model' };
    }
  });
}
