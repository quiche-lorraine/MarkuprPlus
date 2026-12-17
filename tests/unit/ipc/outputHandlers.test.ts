import { describe, it, expect, vi, beforeEach } from 'vitest';

const handlers = new Map<string, (...args: unknown[]) => unknown>();
vi.mock('electron', () => ({
  app: { isPackaged: false },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler);
    }),
  },
  shell: { openPath: vi.fn(async () => '') },
  clipboard: { writeText: vi.fn() },
}));

vi.mock('../../../src/main/SessionController', () => ({
  sessionController: {
    getSession: vi.fn(() => null),
    getState: vi.fn(() => 'idle'),
  },
}));

vi.mock('../../../src/main/output/SessionRetranscriber', () => ({
  retranscribeSession: vi.fn(async () => ({ success: true, itemCount: 3 })),
}));

vi.mock('../../../src/main/output/SessionReportRegenerator', () => ({
  regenerateSessionReport: vi.fn(async () => ({
    success: true,
    record: { provider: 'Ollama', model: 'llama3', profile: 'Playtest', at: '2026-12-13T12:00:00.000Z' },
  })),
}));

vi.mock('../../../src/main/providers', () => ({
  getProviderConfigStore: () => ({
    getState: () => ({
      path: '/tmp/providers.json',
      issues: [],
      config: {
        version: 1,
        transcriptionProviders: [],
        reportProviders: [],
        profiles: [{ id: 'playtest', name: 'Playtest', prompt: 'Group by screen.', format: 'markdown', language: 'fr' }],
      },
    }),
  }),
}));

vi.mock('../../../src/main/transcription/SessionAudioTranscriber', async () => {
  const actual = await vi.importActual<typeof import('../../../src/main/transcription/SessionAudioTranscriber')>(
    '../../../src/main/transcription/SessionAudioTranscriber',
  );
  return { ...actual, transcribeSessionAudio: vi.fn() };
});

vi.mock('../../../src/main/output', () => ({
  adaptSessionForReview: vi.fn((s: unknown) => s),
  exportService: {
    export: vi.fn(async () => ({
      success: true,
      outputPath: '/tmp/export/out.md',
      format: 'markdown',
    })),
  },
  fileManager: {
    listSessions: vi.fn(async () => []),
    getOutputDirectory: vi.fn(() => '/tmp/test-output'),
    saveSession: vi.fn(async () => ({ success: true, sessionDir: '/tmp/test-output/session-1' })),
  },
  outputManager: {
    copySessionSummary: vi.fn(async () => true),
  },
  clipboardService: {
    copyWithNotification: vi.fn(async () => true),
  },
  generateDocumentForFileManager: vi.fn(() => ({
    markdown: '# Test',
    screenshots: [],
  })),
}));

vi.mock('../../../src/main/output/ReviewExportRequest', () => ({
  sanitizeReviewExportOptions: vi.fn((input: unknown) => input),
  trustedReviewExportSession: vi.fn(async (session: unknown) => session),
  runReviewExportInPrivateDirectory: vi.fn(async () => ({
    success: true,
    outputPath: '/tmp/export/out.md',
    format: 'markdown',
  })),
}));

vi.mock('../../../src/main/output/SavedReviewUpdater', () => ({
  updateSavedReviewSession: vi.fn(async () => ({
    success: true,
    path: '/tmp/test-output/session-1',
  })),
}));

vi.mock('../../../src/main/output/SessionStatusStore', () => ({
  writeSessionStatus: vi.fn(async () => undefined),
}));

vi.mock('../../../src/main/output/AgentExport', () => ({
  writeAgentExport: vi.fn(async () => '/tmp/test-output/exports/agent-export.md'),
}));

vi.mock('../../../src/main/output/SessionReportReader', async () => {
  const actual = await vi.importActual<typeof import('../../../src/main/output/SessionReportReader')>(
    '../../../src/main/output/SessionReportReader',
  );
  return {
    ...actual,
    readSessionReport: vi.fn(async (id: string, folder: string) => ({
      id,
      folder,
      reportPath: `${folder}/feedback-report.md`,
      markdown: `# Report ${id}`,
      screenshots: [`${folder}/screenshots/fb-001.png`],
      review: null,
    })),
  };
});

vi.mock('../../../src/main/e2e/ElectronTestHarness', () => ({
  getElectronTestReviewSaveDelay: vi.fn(() => 0),
}));

vi.mock('../../../src/main/ai', () => ({
  processSession: vi.fn(async () => ({
    document: { markdown: '# AI processed', screenshots: [] },
  })),
}));

vi.mock('fs/promises', async () => {
  const actual = await vi.importActual<typeof import('fs/promises')>('fs/promises');
  return {
    ...actual,
    readFile: vi.fn(async () => ''),
    readdir: vi.fn(async () => []),
    rm: vi.fn(async () => undefined),
    mkdir: vi.fn(async () => undefined),
    cp: vi.fn(async () => undefined),
  };
});

import { registerOutputHandlers } from '../../../src/main/ipc/outputHandlers';
import { DEFAULT_REPORT_PROMPT } from '../../../src/shared/reportProfiles';
import { IPC_CHANNELS } from '../../../src/shared/types';
import { sessionController } from '../../../src/main/SessionController';
import { fileManager, outputManager } from '../../../src/main/output';
import { updateSavedReviewSession } from '../../../src/main/output/SavedReviewUpdater';
import { writeSessionStatus } from '../../../src/main/output/SessionStatusStore';
import {
  runReviewExportInPrivateDirectory,
  sanitizeReviewExportOptions,
} from '../../../src/main/output/ReviewExportRequest';
import { clipboard, shell } from 'electron';
import { writeAgentExport } from '../../../src/main/output/AgentExport';
import * as fs from 'fs/promises';
import type { IpcContext } from '../../../src/main/ipc/types';
import { retranscribeSession } from '../../../src/main/output/SessionRetranscriber';
import { regenerateSessionReport } from '../../../src/main/output/SessionReportRegenerator';
import { processSession } from '../../../src/main/ai';

function makeCtx(): IpcContext {
  return {
    getMainWindow: () => null,
    getPopover: () => null,
    getSettingsManager: () => ({ get: vi.fn() } as never),
    getWindowsTaskbar: () => null,
    getHasCompletedOnboarding: () => true,
    setHasCompletedOnboarding: vi.fn(),
  };
}

describe('registerOutputHandlers', () => {
  beforeEach(() => {
    handlers.clear();
    vi.clearAllMocks();
    registerOutputHandlers(makeCtx());
  });

  it('registers all expected IPC channels', () => {
    expect(handlers.has(IPC_CHANNELS.OUTPUT_SAVE)).toBe(true);
    expect(handlers.has(IPC_CHANNELS.OUTPUT_COPY_CLIPBOARD)).toBe(true);
    expect(handlers.has(IPC_CHANNELS.OUTPUT_EXPORT)).toBe(true);
    expect(handlers.has(IPC_CHANNELS.OUTPUT_OPEN_FOLDER)).toBe(true);
    expect(handlers.has(IPC_CHANNELS.OUTPUT_LIST_SESSIONS)).toBe(true);
    expect(handlers.has(IPC_CHANNELS.OUTPUT_GET_SESSION_METADATA)).toBe(true);
    expect(handlers.has(IPC_CHANNELS.OUTPUT_DELETE_SESSION)).toBe(true);
    expect(handlers.has(IPC_CHANNELS.OUTPUT_DELETE_SESSIONS)).toBe(true);
    expect(handlers.has(IPC_CHANNELS.OUTPUT_EXPORT_SESSION)).toBe(true);
    expect(handlers.has(IPC_CHANNELS.OUTPUT_EXPORT_SESSIONS)).toBe(true);
    expect(handlers.has(IPC_CHANNELS.OUTPUT_EXPORT_FOR_AGENT)).toBe(true);
    expect(handlers.has(IPC_CHANNELS.COPY_TO_CLIPBOARD)).toBe(true);
  });

  describe('OUTPUT_SAVE', () => {
    it('returns error when no session and no review session', async () => {
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_SAVE)!({});
      expect(result).toEqual({ success: false, error: 'No session to save' });
    });

    it('returns error when review session provided without savedSessionDir', async () => {
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_SAVE)!({}, { id: 'review-1' }, undefined);
      expect(result).toEqual({ success: false, error: 'A review session and saved report folder are required.' });
    });

    it('returns error when savedSessionDir provided without review session', async () => {
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_SAVE)!({}, undefined, '/some/dir');
      expect(result).toEqual({ success: false, error: 'A review session and saved report folder are required.' });
    });

    it('delegates to updateSavedReviewSession for review saves', async () => {
      const reviewSession = { id: 'review-1', items: [] };
      const dir = '/tmp/test-output/session-1';
      await handlers.get(IPC_CHANNELS.OUTPUT_SAVE)!({}, reviewSession, dir);
      expect(updateSavedReviewSession).toHaveBeenCalledWith(reviewSession, dir, '/tmp/test-output');
    });

    it('saves active session with AI processing', async () => {
      vi.mocked(sessionController.getSession).mockReturnValueOnce({
        id: 'active-1',
        metadata: { sourceName: 'My App' },
      } as never);
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_SAVE)!({});
      expect(result).toMatchObject({ success: true });
    });

    it('catches thrown errors and returns failure', async () => {
      vi.mocked(sessionController.getSession).mockImplementationOnce(() => {
        throw new Error('session exploded');
      });
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_SAVE)!({});
      expect(result).toEqual({ success: false, error: 'session exploded' });
    });
  });

  describe('OUTPUT_COPY_CLIPBOARD', () => {
    it('returns false when no session', async () => {
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_COPY_CLIPBOARD)!({});
      expect(result).toBe(false);
    });

    it('copies session summary when session exists', async () => {
      vi.mocked(sessionController.getSession).mockReturnValueOnce({ id: 'sess-1' } as never);
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_COPY_CLIPBOARD)!({});
      expect(result).toBe(true);
      expect(outputManager.copySessionSummary).toHaveBeenCalled();
    });
  });

  describe('OUTPUT_OPEN_FOLDER', () => {
    it('opens the output directory when no sessionDir given', async () => {
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_OPEN_FOLDER)!({});
      expect(result).toEqual({ success: true });
      expect(shell.openPath).toHaveBeenCalled();
    });

    it('rejects non-string sessionDir', async () => {
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_OPEN_FOLDER)!({}, 42);
      expect(result).toEqual({ success: false, error: 'Invalid directory path' });
    });

    it('rejects paths outside output directory', async () => {
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_OPEN_FOLDER)!({}, '/etc/passwd');
      expect(result).toEqual({ success: false, error: 'Invalid directory path' });
    });

    it('opens a subdirectory within the output directory', async () => {
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_OPEN_FOLDER)!({}, '/tmp/test-output/session-1');
      expect(result).toEqual({ success: true });
    });
  });

  describe('OUTPUT_LIST_SESSIONS', () => {
    it('returns empty array when no sessions', async () => {
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_LIST_SESSIONS)!({});
      expect(result).toEqual([]);
    });

    it('returns sorted session history items', async () => {
      vi.mocked(fileManager.listSessions).mockResolvedValueOnce([
        {
          dir: '/tmp/test-output/session-a',
          metadata: { sessionId: 'a', startTime: 1000, endTime: 2000, itemCount: 1, screenshotCount: 0 },
        },
        {
          dir: '/tmp/test-output/session-b',
          metadata: { sessionId: 'b', startTime: 3000, endTime: 4000, itemCount: 2, screenshotCount: 1, source: { id: 's1', name: 'My App' }, status: 'done' },
        },
      ] as never);
      const result = (await handlers.get(IPC_CHANNELS.OUTPUT_LIST_SESSIONS)!({}) as Array<{ id: string; startTime: number; sourceName: string; status: string }>);
      expect(result).toHaveLength(2);
      expect(result[0].id).toBe('b');
      expect(result[0].sourceName).toBe('My App');
      expect(result[0].status).toBe('done');
      expect(result[1].id).toBe('a');
      expect(result[1].sourceName).toBe('Feedback Session');
      expect(result[1].status).toBe('triage');
    });

    it('returns empty array on error', async () => {
      vi.mocked(fileManager.listSessions).mockRejectedValueOnce(new Error('disk error'));
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_LIST_SESSIONS)!({});
      expect(result).toEqual([]);
    });
  });

  describe('OUTPUT_GET_SESSION_METADATA', () => {
    it('returns null when session not found', async () => {
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_GET_SESSION_METADATA)!({}, 'nonexistent');
      expect(result).toBeNull();
    });
  });

  describe('OUTPUT_SET_SESSION_STATUS', () => {
    it('rejects an invalid session ID or status', async () => {
      const handler = handlers.get(IPC_CHANNELS.OUTPUT_SET_SESSION_STATUS)!;
      expect(await handler({}, '', 'done')).toEqual({ success: false, error: 'Invalid session ID' });
      expect(await handler({}, 'a', 'archived')).toEqual({ success: false, error: 'Invalid session status' });
      expect(writeSessionStatus).not.toHaveBeenCalled();
    });

    it('returns an error when the session is not found', async () => {
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_SET_SESSION_STATUS)!({}, 'unknown-id', 'done');
      expect(result).toEqual({ success: false, error: 'Session not found' });
    });

    it('refuses a session folder outside the output directory', async () => {
      vi.mocked(fileManager.listSessions).mockResolvedValueOnce([
        { dir: '/elsewhere/session-x', metadata: { sessionId: 'x', startTime: 1, itemCount: 0, screenshotCount: 0 } },
      ] as never);
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_SET_SESSION_STATUS)!({}, 'x', 'done');
      expect(result).toEqual({ success: false, error: 'Invalid session path' });
      expect(writeSessionStatus).not.toHaveBeenCalled();
    });

    it('writes the status into the session folder', async () => {
      vi.mocked(fileManager.listSessions).mockResolvedValueOnce([
        { dir: '/tmp/test-output/session-s', metadata: { sessionId: 's', startTime: 1, itemCount: 0, screenshotCount: 0 } },
      ] as never);
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_SET_SESSION_STATUS)!({}, 's', 'in_progress');
      expect(result).toEqual({ success: true });
      expect(writeSessionStatus).toHaveBeenCalledWith('/tmp/test-output/session-s', 'in_progress');
    });

    it('reports a failed write', async () => {
      vi.mocked(fileManager.listSessions).mockResolvedValueOnce([
        { dir: '/tmp/test-output/session-s', metadata: { sessionId: 's', startTime: 1, itemCount: 0, screenshotCount: 0 } },
      ] as never);
      vi.mocked(writeSessionStatus).mockRejectedValueOnce(new Error('disk full'));
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_SET_SESSION_STATUS)!({}, 's', 'done');
      expect(result).toEqual({ success: false, error: 'Failed to save the session status' });
    });
  });

  describe('OUTPUT_EXPORT_FOR_AGENT', () => {
    const listed = [
      { dir: '/tmp/test-output/session-late', metadata: { sessionId: 'late', startTime: 20, itemCount: 1, screenshotCount: 1, source: { name: 'Late' } } },
      { dir: '/tmp/test-output/session-early', metadata: { sessionId: 'early', startTime: 10, itemCount: 1, screenshotCount: 1, source: { name: 'Early' }, status: 'done' } },
      { dir: '/elsewhere/session-out', metadata: { sessionId: 'out', startTime: 5, itemCount: 0, screenshotCount: 0 } },
    ];

    it('rejects invalid session IDs', async () => {
      const handler = handlers.get(IPC_CHANNELS.OUTPUT_EXPORT_FOR_AGENT)!;
      for (const ids of [undefined, [], [''], [1], 'a']) {
        expect(await handler({}, ids)).toEqual({ success: false, error: 'Invalid session IDs' });
      }
      expect(writeAgentExport).not.toHaveBeenCalled();
    });

    it('returns an error when no selected session exists', async () => {
      vi.mocked(fileManager.listSessions).mockResolvedValueOnce(listed as never);
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_EXPORT_FOR_AGENT)!({}, ['gone', 'out']);
      expect(result).toEqual({ success: false, error: 'None of the selected sessions exist anymore.' });
      expect(clipboard.writeText).not.toHaveBeenCalled();
    });

    it('writes the sessions in time order and copies the file path', async () => {
      vi.mocked(fileManager.listSessions).mockResolvedValueOnce(listed as never);
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_EXPORT_FOR_AGENT)!({}, ['late', 'early', 'gone']);
      expect(result).toEqual({
        success: true,
        path: '/tmp/test-output/exports/agent-export.md',
        sessionCount: 2,
        skipped: 1,
      });
      const [outputDir, sessions] = vi.mocked(writeAgentExport).mock.calls[0];
      expect(outputDir).toBe('/tmp/test-output');
      expect(sessions.map((session) => session.id)).toEqual(['early', 'late']);
      expect(sessions[0]).toMatchObject({
        sourceName: 'Early',
        status: 'Done',
        folder: '/tmp/test-output/session-early',
        markdown: '# Report early',
        screenshots: ['/tmp/test-output/session-early/screenshots/fb-001.png'],
      });
      expect(clipboard.writeText).toHaveBeenCalledWith('/tmp/test-output/exports/agent-export.md');
    });

    it('reports a failed write', async () => {
      vi.mocked(fileManager.listSessions).mockResolvedValueOnce(listed as never);
      vi.mocked(writeAgentExport).mockRejectedValueOnce(new Error('disk full'));
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_EXPORT_FOR_AGENT)!({}, ['early']);
      expect(result).toEqual({ success: false, error: 'Failed to export the sessions for an agent' });
      expect(clipboard.writeText).not.toHaveBeenCalled();
    });
  });

  describe('OUTPUT_DELETE_SESSION', () => {
    it('rejects empty session ID', async () => {
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_DELETE_SESSION)!({}, '');
      expect(result).toEqual({ success: false, error: 'Invalid session ID' });
    });

    it('rejects non-string session ID', async () => {
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_DELETE_SESSION)!({}, 123);
      expect(result).toEqual({ success: false, error: 'Invalid session ID' });
    });

    it('returns error when session not found', async () => {
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_DELETE_SESSION)!({}, 'unknown-id');
      expect(result).toEqual({ success: false, error: 'Session not found' });
    });

    it('deletes session within output directory', async () => {
      vi.mocked(fileManager.listSessions).mockResolvedValueOnce([
        {
          dir: '/tmp/test-output/session-del',
          metadata: { sessionId: 'del-1', startTime: 1000, itemCount: 0, screenshotCount: 0 },
        },
      ] as never);
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_DELETE_SESSION)!({}, 'del-1');
      expect(result).toEqual({ success: true });
      expect(fs.rm).toHaveBeenCalledWith('/tmp/test-output/session-del', { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    });
  });

  describe('OUTPUT_DELETE_SESSIONS', () => {
    it('rejects non-array input', async () => {
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_DELETE_SESSIONS)!({}, 'not-an-array');
      expect(result).toEqual({ success: false, deleted: [], failed: [] });
    });

    it('fails invalid session IDs', async () => {
      const result = (await handlers.get(IPC_CHANNELS.OUTPUT_DELETE_SESSIONS)!({}, ['', 'nonexistent'])) as {
        success: boolean;
        deleted: string[];
        failed: string[];
      };
      expect(result.success).toBe(false);
      expect(result.deleted).toEqual([]);
      expect(result.failed).toContain('');
      expect(result.failed).toContain('nonexistent');
    });
  });

  describe('OUTPUT_EXPORT_SESSION', () => {
    it('rejects empty session ID', async () => {
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_EXPORT_SESSION)!({}, '');
      expect(result).toEqual({ success: false, error: 'Invalid session ID' });
    });

    it('rejects non-string session ID', async () => {
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_EXPORT_SESSION)!({}, 42);
      expect(result).toEqual({ success: false, error: 'Invalid session ID' });
    });

    it('returns failure when no matching sessions', async () => {
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_EXPORT_SESSION)!({}, 'nonexistent');
      expect(result).toEqual({ success: false, error: 'Failed to export session' });
    });
  });

  describe('OUTPUT_EXPORT_SESSIONS', () => {
    it('rejects non-array session IDs', async () => {
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_EXPORT_SESSIONS)!({}, 'not-array');
      expect(result).toEqual({ success: false, error: 'Invalid session IDs' });
    });

    it('rejects array with non-string elements', async () => {
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_EXPORT_SESSIONS)!({}, [1, 2]);
      expect(result).toEqual({ success: false, error: 'Invalid session IDs' });
    });
  });

  describe('OUTPUT_EXPORT', () => {
    it('returns success from runReviewExportInPrivateDirectory', async () => {
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_EXPORT)!(
        {},
        { id: 'review-1', items: [] },
        { format: 'markdown', includeImages: true },
      );
      expect(result).toMatchObject({ success: true, status: 'success' });
    });

    it('returns error status on export failure', async () => {
      vi.mocked(runReviewExportInPrivateDirectory).mockResolvedValueOnce({
        success: false,
        error: 'format not supported',
      } as never);
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_EXPORT)!({}, { id: 'r1' }, { format: 'pdf' });
      expect(result).toMatchObject({ success: false, status: 'error' });
    });

    it('catches thrown errors', async () => {
      vi.mocked(sanitizeReviewExportOptions).mockImplementationOnce(() => {
        throw new Error('bad options');
      });
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_EXPORT)!({}, {}, {});
      expect(result).toMatchObject({ success: false, status: 'error', error: 'bad options' });
    });
  });

  describe('COPY_TO_CLIPBOARD', () => {
    it('delegates to clipboardService', async () => {
      const result = await handlers.get(IPC_CHANNELS.COPY_TO_CLIPBOARD)!({}, 'some text');
      expect(result).toEqual({ success: true });
    });
  });

  describe('session history with markdown preview', () => {
    it('extracts preview from feedback block', async () => {
      vi.mocked(fileManager.listSessions).mockResolvedValueOnce([
        {
          dir: '/tmp/test-output/session-preview',
          metadata: { sessionId: 'preview-test', startTime: 1000, itemCount: 0, screenshotCount: 0 },
        },
      ] as never);
      vi.mocked(fs.readFile).mockResolvedValueOnce(
        '#### Feedback\n> The button is misaligned on mobile\n\n---' as never,
      );
      vi.mocked(fs.readdir).mockResolvedValueOnce([] as never);
      const result = (await handlers.get(IPC_CHANNELS.OUTPUT_LIST_SESSIONS)!({}) as Array<{ transcriptionPreview: string }>);
      expect(result[0].transcriptionPreview).toBe('The button is misaligned on mobile');
    });

    it('falls back to first blockquote line', async () => {
      vi.mocked(fileManager.listSessions).mockResolvedValueOnce([
        {
          dir: '/tmp/test-output/session-fallback',
          metadata: { sessionId: 'fallback-test', startTime: 1000, itemCount: 0, screenshotCount: 0 },
        },
      ] as never);
      vi.mocked(fs.readFile).mockResolvedValueOnce(
        '# Report\n> Quick note about the UI\n' as never,
      );
      vi.mocked(fs.readdir).mockResolvedValueOnce([] as never);
      const result = (await handlers.get(IPC_CHANNELS.OUTPUT_LIST_SESSIONS)!({}) as Array<{ transcriptionPreview: string }>);
      expect(result[0].transcriptionPreview).toBe('Quick note about the UI');
    });

    it('resolves first thumbnail from screenshots directory', async () => {
      vi.mocked(fileManager.listSessions).mockResolvedValueOnce([
        {
          dir: '/tmp/test-output/session-thumb',
          metadata: { sessionId: 'thumb-test', startTime: 1000, itemCount: 0, screenshotCount: 1 },
        },
      ] as never);
      vi.mocked(fs.readFile).mockRejectedValueOnce(new Error('no file'));
      vi.mocked(fs.readdir).mockResolvedValueOnce(['screenshot-001.png', 'screenshot-002.png'] as never);
      const result = (await handlers.get(IPC_CHANNELS.OUTPUT_LIST_SESSIONS)!({}) as Array<{ firstThumbnail: string }>);
      expect(result[0].firstThumbnail).toContain('screenshot-001.png');
    });
  });

  describe('OUTPUT_RETRANSCRIBE_SESSION', () => {
    const engine = { kind: 'whisper', model: 'base' };
    const listed = [
      { dir: '/tmp/test-output/session-one', metadata: { sessionId: 'one', startTime: 10, itemCount: 1, screenshotCount: 0 } },
    ];

    it('rejects an invalid session ID or engine', async () => {
      const handler = handlers.get(IPC_CHANNELS.OUTPUT_RETRANSCRIBE_SESSION)!;
      expect(await handler({}, '', engine)).toEqual({ success: false, error: 'Invalid session ID' });
      for (const bad of [undefined, { kind: 'whisper', model: 'nope' }, { kind: 'provider', providerId: '' }]) {
        expect(await handler({}, 'one', bad)).toEqual({ success: false, error: 'Choose a Whisper model or a provider.' });
      }
      expect(retranscribeSession).not.toHaveBeenCalled();
    });

    it('refuses while a recording is in progress', async () => {
      vi.mocked(sessionController.getState).mockReturnValueOnce('recording' as never);
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_RETRANSCRIBE_SESSION)!({}, 'one', engine);
      expect(result).toEqual({
        success: false,
        error: 'Finish the current recording before transcribing a session again.',
      });
      expect(retranscribeSession).not.toHaveBeenCalled();
    });

    it('returns an error when the session does not exist', async () => {
      vi.mocked(fileManager.listSessions).mockResolvedValueOnce([] as never);
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_RETRANSCRIBE_SESSION)!({}, 'gone', engine);
      expect(result).toEqual({ success: false, error: 'Session not found' });
    });

    it('transcribes the session folder and notifies the workspace', async () => {
      vi.mocked(fileManager.listSessions).mockResolvedValueOnce(listed as never);
      const send = vi.fn();
      handlers.clear();
      registerOutputHandlers({
        ...makeCtx(),
        getWorkspaceWindow: () => ({ webContents: { send } }) as never,
      });
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_RETRANSCRIBE_SESSION)!({}, 'one', engine);
      expect(result).toEqual({ success: true, itemCount: 3 });
      expect(retranscribeSession).toHaveBeenCalledWith(
        '/tmp/test-output/session-one',
        expect.objectContaining({ outputRoot: '/tmp/test-output' }),
      );
      expect(send).toHaveBeenCalledWith(IPC_CHANNELS.WORKSPACE_SESSIONS_CHANGED, { sessionId: 'one' });
    });
  });

  describe('OUTPUT_REGENERATE_REPORT', () => {
    const listed = [
      { dir: '/tmp/test-output/session-one', metadata: { sessionId: 'one', startTime: 10, itemCount: 1, screenshotCount: 0 } },
    ];

    it('rejects an invalid session, provider, model or profile', async () => {
      const handler = handlers.get(IPC_CHANNELS.OUTPUT_REGENERATE_REPORT)!;
      expect(await handler({}, '', { provider: 'rules' })).toEqual({ success: false, error: 'Invalid session ID' });
      expect(await handler({}, 'one', { provider: 'nope' })).toEqual({ success: false, error: 'Choose a provider for the report.' });
      expect(await handler({}, 'one', null)).toEqual({ success: false, error: 'Choose a provider for the report.' });
      expect(await handler({}, 'one', { provider: 'ollama', model: 'a\nb' })).toEqual({ success: false, error: 'The model name is not valid.' });
      expect(await handler({}, 'one', { provider: 'ollama', model: 'x'.repeat(201) })).toEqual({ success: false, error: 'The model name is not valid.' });
      expect(await handler({}, 'one', { provider: 'ollama', profileId: 'gone' })).toEqual({
        success: false,
        error: 'This report profile no longer exists in providers.json.',
      });
      expect(regenerateSessionReport).not.toHaveBeenCalled();
    });

    it('refuses while a recording is in progress', async () => {
      vi.mocked(sessionController.getState).mockReturnValueOnce('recording' as never);
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_REGENERATE_REPORT)!({}, 'one', { provider: 'rules' });
      expect(result).toEqual({ success: false, error: 'Finish the current recording before writing a report again.' });
    });

    it('returns an error when the session does not exist', async () => {
      vi.mocked(fileManager.listSessions).mockResolvedValueOnce([] as never);
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_REGENERATE_REPORT)!({}, 'gone', { provider: 'rules' });
      expect(result).toEqual({ success: false, error: 'Session not found' });
    });

    it('writes the report with the chosen provider, model and profile', async () => {
      vi.mocked(fileManager.listSessions).mockResolvedValueOnce(listed as never);
      const send = vi.fn();
      handlers.clear();
      registerOutputHandlers({
        ...makeCtx(),
        getWorkspaceWindow: () => ({ webContents: { send } }) as never,
      });
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_REGENERATE_REPORT)!(
        {},
        'one',
        { provider: 'ollama', model: ' llama3 ', profileId: 'playtest' },
      );
      expect(result).toMatchObject({ success: true });
      const [folder, choice, deps] = vi.mocked(regenerateSessionReport).mock.calls[0];
      expect(folder).toBe('/tmp/test-output/session-one');
      expect(choice).toEqual({
        provider: 'ollama',
        model: 'llama3',
        profile: 'Playtest',
        instructions: { prompt: 'Group by screen.', language: 'fr' },
        format: 'markdown',
      });
      expect(deps.outputRoot).toBe('/tmp/test-output');
      await deps.analyze({ metadata: { sourceName: 'Checkout' } } as never);
      expect(processSession).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ selection: { provider: 'ollama', modelId: 'llama3' }, projectName: 'Checkout' }),
      );
      expect(send).toHaveBeenCalledWith(IPC_CHANNELS.WORKSPACE_SESSIONS_CHANGED, { sessionId: 'one' });
    });

    it('uses the default profile when none is chosen', async () => {
      vi.mocked(fileManager.listSessions).mockResolvedValueOnce(listed as never);
      const result = await handlers.get(IPC_CHANNELS.OUTPUT_REGENERATE_REPORT)!({}, 'one', { provider: 'rules' });
      expect(result).toMatchObject({ success: true });
      const [, choice] = vi.mocked(regenerateSessionReport).mock.calls[0];
      expect(choice).toEqual({
        provider: 'rules',
        model: null,
        profile: 'Default',
        instructions: { prompt: DEFAULT_REPORT_PROMPT, language: 'en' },
        format: 'markdown',
      });
    });
  });
});
