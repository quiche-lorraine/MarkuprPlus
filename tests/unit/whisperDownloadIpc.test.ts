import { BrowserWindow, ipcMain } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '../../src/shared/types';
import { registerWindowHandlers } from '../../src/main/ipc/windowHandlers';

const { models, whisper } = vi.hoisted(() => ({
  models: {
    onProgress: vi.fn(), onComplete: vi.fn(), onError: vi.fn(),
    hasAnyModel: vi.fn(() => false),
    isModelDownloaded: vi.fn(() => false),
    getDefaultModel: vi.fn(() => 'tiny'),
    getModelInfo: vi.fn(() => ({ sizeMB: 75 })),
    getDownloadStatus: vi.fn(() => ({ model: 'tiny', isDownloading: true, percent: 42, error: null })),
    downloadModel: vi.fn(),
    isDownloading: vi.fn(() => false),
    deleteModel: vi.fn(),
    getModelPath: vi.fn((model: string) => `/models/${model}.bin`),
  },
  whisper: { setModelPath: vi.fn(), refreshModels: vi.fn(), getActiveModelPath: vi.fn(() => '') },
}));
vi.mock('../../src/main/transcription/ModelDownloadManager', () => ({
  DEFAULT_DOWNLOAD_MODEL: 'tiny', modelDownloadManager: models,
}));
vi.mock('../../src/main/transcription/WhisperService', () => ({ whisperService: whisper }));
vi.mock('../../src/main/transcription/TierManager', () => ({ tierManager: {} }));

describe('Whisper download IPC notifications', () => {
  let window: BrowserWindow;
  beforeEach(() => {
    vi.clearAllMocks();
    window = new BrowserWindow();
    registerWindowHandlers({
      getMainWindow: () => window,
      getPopover: () => null,
      getWindowsTaskbar: () => null,
    });
  });

  it('activates models and forwards completion without a renderer-initiated download', () => {
    models.onComplete.mock.calls[0][0]({ success: true, model: 'tiny', path: '/models/ggml-tiny.bin' });
    expect(whisper.refreshModels).toHaveBeenCalled();
    expect(whisper.setModelPath).not.toHaveBeenCalled();
    expect(window.webContents.send).toHaveBeenCalledWith(IPC_CHANNELS.WHISPER_DOWNLOAD_COMPLETE, {
      model: 'tiny', path: '/models/ggml-tiny.bin',
    });
    expect(models.downloadModel).not.toHaveBeenCalled();
  });

  it('forwards background progress and errors to the current window', () => {
    const progress = { model: 'tiny', percent: 42 };
    models.onProgress.mock.calls[0][0](progress);
    models.onError.mock.calls[0][0](new Error('offline'), 'tiny');
    expect(window.webContents.send).toHaveBeenCalledWith(IPC_CHANNELS.WHISPER_DOWNLOAD_PROGRESS, progress);
    expect(window.webContents.send).toHaveBeenCalledWith(IPC_CHANNELS.WHISPER_DOWNLOAD_ERROR, {
      model: 'tiny', error: 'offline',
    });
  });

  it('includes in-progress status for settings opened after the download started', () => {
    const handler = vi.mocked(ipcMain.handle).mock.calls.find(([channel]) => channel === IPC_CHANNELS.WHISPER_CHECK_MODEL)?.[1];
    if (!handler) throw new Error('Missing Whisper model check handler');
    expect(Reflect.apply(handler, undefined, [])).toMatchObject({
      recommendedModel: 'tiny',
      downloadStatus: { model: 'tiny', isDownloading: true, percent: 42, error: null },
    });
  });

  function handlerFor(channel: string) {
    const handler = vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channel)?.[1];
    if (!handler) throw new Error(`Missing handler for ${channel}`);
    return (...args: unknown[]) => Reflect.apply(handler, undefined, [{}, ...args]);
  }

  it('deletes a downloaded model and falls back to the best remaining one', () => {
    expect(handlerFor(IPC_CHANNELS.WHISPER_DELETE_MODEL)('small')).toEqual({ success: true });
    expect(models.deleteModel).toHaveBeenCalledWith('small');
    expect(whisper.refreshModels).toHaveBeenCalled();
  });

  it('refuses to delete an unknown model or one being downloaded', () => {
    expect(handlerFor(IPC_CHANNELS.WHISPER_DELETE_MODEL)('../../etc')).toMatchObject({ success: false });
    models.isDownloading.mockReturnValueOnce(true);
    expect(handlerFor(IPC_CHANNELS.WHISPER_DELETE_MODEL)('base')).toMatchObject({ success: false });
    expect(models.deleteModel).not.toHaveBeenCalled();
  });

  it('reports the model transcriptions use as the default model', () => {
    models.hasAnyModel.mockReturnValueOnce(true);
    models.isModelDownloaded.mockReturnValue(true);
    whisper.getActiveModelPath.mockReturnValueOnce('/models/base.bin');
    expect(Reflect.apply(
      vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === IPC_CHANNELS.WHISPER_CHECK_MODEL)![1],
      undefined,
      [],
    )).toMatchObject({ defaultModel: 'base' });
    models.isModelDownloaded.mockReturnValue(false);
  });

  it('does not send events to a destroyed window during shutdown', () => {
    vi.mocked(window.isDestroyed).mockReturnValue(true);
    models.onError.mock.calls[0][0](new Error('cancelled'), 'tiny');
    expect(window.webContents.send).not.toHaveBeenCalled();
  });
});
