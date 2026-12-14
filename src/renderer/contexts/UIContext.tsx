/**
 * UIContext
 *
 * Manages UI navigation state, app settings, derived display values,
 * and navigation IPC listeners from the main process menu/tray.
 */

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AnalysisProviderStatus,
  AppSettings,
  HotkeyConfig,
  ReviewExportOptions,
  ReviewExportResult,
  ReviewSession,
  SessionState,
} from '../../shared/types';
import { DEFAULT_SETTINGS } from '../../shared/types';
import type { WorkspaceSettingsTab, WorkspaceView } from '../../shared/workspaceNavigation';
import { getAnalysisProviderViewState, type AnalysisProviderViewState } from '../components/settings/analysisProviderViewState';
import { useRecording } from './RecordingContext';
import { useProcessing } from './ProcessingContext';
import { resolveGlobalOverlayVisibility } from '../globalOverlayVisibility';

// ============================================================================
// Types
// ============================================================================

export interface UIContextValue {
  // Navigation: history, settings and shortcuts live in the workspace window.
  openWorkspaceView: (view: WorkspaceView, settingsTab?: WorkspaceSettingsTab) => void;

  // Dialog state
  showCountdown: boolean;
  setShowCountdown: (show: boolean) => void;
  showExportDialog: boolean;
  setShowExportDialog: (show: boolean) => void;
  isExportInFlight: boolean;

  // Settings
  settings: AppSettings | null;
  applyHotkeyConfig: (hotkeys: HotkeyConfig) => void;
  analysisProviderViewState: AnalysisProviderViewState;
  countdownDuration: number;

  // Derived state
  isHudMode: boolean;
  showRecordingStatus: boolean;
  showProcessingProgress: boolean;
  statusCopy: { title: string; detail: string };
  primaryActionLabel: string;
  primaryActionDisabled: boolean;
  pauseActionDisabled: boolean;
  manualCaptureDisabled: boolean;

  // Handlers
  handleExport: (
    session: ReviewSession,
    options: ReviewExportOptions,
  ) => Promise<ReviewExportResult>;
}

const UIContext = createContext<UIContextValue | null>(null);

export function useUI(): UIContextValue {
  const context = useContext(UIContext);
  if (!context) {
    throw new Error('useUI must be used within UIProvider');
  }
  return context;
}

// ============================================================================
// Helpers
// ============================================================================

function mapPopoverState(state: SessionState): 'idle' | 'recording' | 'processing' | 'complete' | 'error' {
  if (state === 'recording' || state === 'starting') return 'recording';
  if (state === 'stopping' || state === 'processing') return 'processing';
  if (state === 'complete') return 'complete';
  if (state === 'error') return 'error';
  return 'idle';
}

function openWorkspaceView(view: WorkspaceView, settingsTab?: WorkspaceSettingsTab): void {
  const request = window.markuprx?.window?.openWorkspace(settingsTab ? { view, settingsTab } : { view });
  void request?.catch((error: unknown) => {
    console.error('[UI] Failed to open the workspace:', error);
  });
}

// ============================================================================
// Provider
// ============================================================================

export const UIProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const recording = useRecording();
  const processing = useProcessing();

  // ---------------------------------------------------------------------------
  // Navigation state
  // ---------------------------------------------------------------------------
  const [showCountdown, setShowCountdown] = useState(false);
  const [showExportDialog, setShowExportDialog] = useState(false);
  const [isExportInFlight, setIsExportInFlight] = useState(false);
  const exportInFlightRef = useRef<Promise<ReviewExportResult> | null>(null);

  // ---------------------------------------------------------------------------
  // Settings
  // ---------------------------------------------------------------------------
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [analysisProviderStatuses, setAnalysisProviderStatuses] = useState<AnalysisProviderStatus[]>([]);

  const refreshSettings = useCallback(async (): Promise<AppSettings | null> => {
    if (!window.markuprx?.settings) {
      return null;
    }
    try {
      const loadedSettings = await window.markuprx.settings.getAll();
      const mergedSettings = { ...DEFAULT_SETTINGS, ...loadedSettings };
      setSettings(mergedSettings);
      return mergedSettings;
    } catch {
      return null;
    }
  }, []);

  const refreshAnalysisProviderStatus = useCallback(async (): Promise<void> => {
    if (!window.markuprx?.analysisProviders) {
      setAnalysisProviderStatuses([]);
      return;
    }
    try {
      const statuses = await window.markuprx.analysisProviders.discover(false);
      setAnalysisProviderStatuses(statuses);
    } catch {
      setAnalysisProviderStatuses([]);
    }
  }, []);

  // Load settings on mount and again whenever the window gets focus: settings
  // are edited in the workspace window, and a focus refresh is also a stable
  // retry point if eager renderer hydration raced main-process IPC startup.
  useEffect(() => {
    if (!window.markuprx?.settings) return;
    const hydrate = () => {
      void refreshSettings();
      void refreshAnalysisProviderStatus();
    };
    hydrate();
    window.addEventListener('focus', hydrate);
    return () => {
      window.removeEventListener('focus', hydrate);
    };
  }, [refreshAnalysisProviderStatus, refreshSettings]);

  const applyHotkeyConfig = useCallback((hotkeys: HotkeyConfig) => {
    setSettings((current) => ({ ...(current ?? DEFAULT_SETTINGS), hotkeys }));
  }, []);

  useEffect(() => {
    const handleSettingsUpdated = () => {
      void refreshSettings();
      void refreshAnalysisProviderStatus();
    };
    window.addEventListener('markuprx:settings-updated', handleSettingsUpdated);
    return () => {
      window.removeEventListener('markuprx:settings-updated', handleSettingsUpdated);
    };
  }, [refreshAnalysisProviderStatus, refreshSettings]);

  // ---------------------------------------------------------------------------
  // Navigation event listeners (from main process menu/tray)
  // ---------------------------------------------------------------------------
  useEffect(() => {
    const nav = window.markuprx?.navigation;
    if (!nav) return;

    // Requests that still reach this window (for example from the error
    // handler) are forwarded to the workspace window.
    const unsubSettings = nav.onShowSettings(() => openWorkspaceView('settings'));
    const unsubHistory = nav.onShowHistory(() => openWorkspaceView('history'));
    const unsubShortcuts = nav.onShowShortcuts(() => openWorkspaceView('shortcuts'));
    const recoveryOwnsTransientUi = Boolean(recording.incompleteSession)
      && !recording.isCheckingRecovery;
    const unsubExport = nav.onShowExport(() => {
      if (!recoveryOwnsTransientUi) setShowExportDialog(true);
    });

    return () => {
      unsubSettings();
      unsubHistory();
      unsubShortcuts();
      unsubExport();
    };
  }, [recording.incompleteSession, recording.isCheckingRecovery]);

  // ---------------------------------------------------------------------------
  // Dismiss overlays when recording starts (driven by recording state)
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (recording.state === 'recording') {
      setShowCountdown(false);
    }
  }, [recording.state]);

  // Recovery owns the transient surface. Clear queued intents instead of
  // merely hiding them so they cannot reappear after recover/discard.
  useEffect(() => {
    if (recording.incompleteSession && !recording.isCheckingRecovery) {
      setShowCountdown(false);
      setShowExportDialog(false);
    }
  }, [recording.incompleteSession, recording.isCheckingRecovery]);

  // ---------------------------------------------------------------------------
  // Popover resize on state change
  // ---------------------------------------------------------------------------
  // Dialogs that still open in the small window need the portrait size;
  // otherwise the window follows the session state.
  const dialogOverlay = resolveGlobalOverlayVisibility({
    hasRecovery: Boolean(recording.incompleteSession) && !recording.isCheckingRecovery,
    showCountdown,
    countdownDuration: settings?.defaultCountdown ?? 0,
    showExport: showExportDialog,
  });
  const showsDialog = dialogOverlay.recovery || dialogOverlay.countdown || dialogOverlay.exportDialog;
  useEffect(() => {
    if (!window.markuprx?.popover) return;
    const state = showsDialog ? 'dialog' : mapPopoverState(recording.state);
    window.markuprx.popover.resizeToState(state).catch(() => {});
  }, [recording.state, showsDialog]);

  // ---------------------------------------------------------------------------
  // Derived state
  // ---------------------------------------------------------------------------
  const showRecordingStatus = recording.state === 'recording';
  const showProcessingProgress = recording.state === 'stopping' || recording.state === 'processing';
  const isHudMode = showRecordingStatus || showProcessingProgress;
  const countdownDuration = settings?.defaultCountdown ?? 0;
  const analysisProviderViewState = getAnalysisProviderViewState(
    settings?.analysisProvider ?? DEFAULT_SETTINGS.analysisProvider,
    analysisProviderStatuses,
    settings?.analysisModelsByProvider ?? DEFAULT_SETTINGS.analysisModelsByProvider,
  );

  const primaryActionLabel = recording.state === 'recording' ? 'Stop Session' : 'Start Session';
  const primaryActionDisabled =
    recording.isMutating ||
    recording.state === 'starting' ||
    recording.state === 'stopping' ||
    recording.state === 'processing';
  const pauseActionDisabled = recording.isMutating || recording.state !== 'recording';
  const manualCaptureDisabled = recording.isMutating || recording.state !== 'recording' || recording.isPaused;

  const statusCopy = useMemo(() => {
    switch (recording.state) {
      case 'starting':
        return {
          title: 'Preparing Session',
          detail: 'Initializing microphone capture and session recording.',
        };
      case 'recording':
        return {
          title: 'Recording Live',
          detail: recording.isPaused
            ? 'Session paused. Resume to continue capturing screen and narration.'
            : 'Mark shots while you narrate. After stop, AI aligns frames + transcript and assembles an AI-ready report.',
        };
      case 'stopping':
      case 'processing':
        return {
          title: 'Processing Your Recording',
          detail: processing.processingProgress?.step || 'Preparing post-processing pipeline...',
        };
      case 'complete':
        return {
          title: 'Report Ready',
          detail: 'Markdown path copied to your clipboard.',
        };
      case 'error':
        return {
          title: 'Session Error',
          detail: recording.errorMessage || 'An unexpected error interrupted this capture.',
        };
      default:
        return {
          title: 'Ready To Capture',
          detail:
            recording.hasTranscriptionCapability === false
              ? 'Recording works, but narration will not be transcribed until a Whisper model or a transcription provider is set up.'
              : 'Start a session, narrate, and mark shots as you go.',
        };
    }
  }, [recording.state, recording.errorMessage, recording.hasTranscriptionCapability, recording.isPaused, processing.processingProgress]);

  // ---------------------------------------------------------------------------
  // Handlers
  // ---------------------------------------------------------------------------
  const handleExport = useCallback(async (
    session: ReviewSession,
    options: ReviewExportOptions,
  ): Promise<ReviewExportResult> => {
    if (exportInFlightRef.current) {
      return {
        success: false,
        status: 'error',
        error: 'A previous export is still finishing.',
      };
    }

    const operation = window.markuprx.output.exportReview(session, options);
    exportInFlightRef.current = operation;
    setIsExportInFlight(true);
    try {
      return await operation;
    } finally {
      if (exportInFlightRef.current === operation) {
        exportInFlightRef.current = null;
        setIsExportInFlight(false);
      }
    }
  }, []);

  // ---------------------------------------------------------------------------
  // Context value
  // ---------------------------------------------------------------------------
  const value = useMemo(
    (): UIContextValue => ({
      openWorkspaceView,
      showCountdown,
      setShowCountdown,
      showExportDialog,
      setShowExportDialog,
      isExportInFlight,
      settings,
      applyHotkeyConfig,
      analysisProviderViewState,
      countdownDuration,
      isHudMode,
      showRecordingStatus,
      showProcessingProgress,
      statusCopy,
      primaryActionLabel,
      primaryActionDisabled,
      pauseActionDisabled,
      manualCaptureDisabled,
      handleExport,
    }),
    [
      showCountdown,
      showExportDialog,
      isExportInFlight,
      settings,
      applyHotkeyConfig,
      analysisProviderViewState,
      countdownDuration,
      isHudMode,
      showRecordingStatus,
      showProcessingProgress,
      statusCopy,
      primaryActionLabel,
      primaryActionDisabled,
      pauseActionDisabled,
      manualCaptureDisabled,
      handleExport,
    ]
  );

  return (
    <UIContext.Provider value={value}>
      {children}
    </UIContext.Provider>
  );
};

export default UIContext;
