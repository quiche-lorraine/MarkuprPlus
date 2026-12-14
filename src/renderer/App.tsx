import React, { useCallback, useEffect } from 'react';
import { PUBLIC_BRAND_NAME } from '../shared/publicBrand';
import type { SessionState } from '../shared/types';
import {
  CrashRecoveryDialog,
  CountdownTimer,
  ExportDialog,
  RecordingOverlay,
  ProcessingOverlay,
} from './components';
import StatusIndicator from './components/StatusIndicator';
import {
  useRecording,
  useProcessing,
  useUI,
  PROCESSING_BASELINE_PERCENT,
  formatProcessingStep,
} from './contexts';
import './styles/app-shell.css';
import { resolveGlobalOverlayVisibility } from './globalOverlayVisibility';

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

// ============================================================================
// App Component
// ============================================================================

const App: React.FC = () => {
  const recording = useRecording();
  const processing = useProcessing();
  const ui = useUI();

  // ---------------------------------------------------------------------------
  // HUD mode body class
  // ---------------------------------------------------------------------------
  useEffect(() => {
    const bodyClass = 'markuprx-hud-mode';
    const htmlClass = 'markuprx-hud-mode';
    document.documentElement.classList.toggle(htmlClass, ui.isHudMode);
    document.body.classList.toggle(bodyClass, ui.isHudMode);
    return () => {
      document.documentElement.classList.remove(htmlClass);
      document.body.classList.remove(bodyClass);
    };
  }, [ui.isHudMode]);

  // ---------------------------------------------------------------------------
  // Primary action (orchestrates countdown + start/stop)
  // ---------------------------------------------------------------------------
  const handlePrimaryAction = useCallback(async () => {
    if (ui.primaryActionDisabled) return;

    if (recording.state === 'idle' && ui.countdownDuration > 0) {
      ui.setShowCountdown(true);
      return;
    }

    if (recording.state === 'recording') {
      await recording.stopSession();
    } else {
      await recording.startSession();
    }
  }, [ui.primaryActionDisabled, ui.countdownDuration, ui.setShowCountdown, recording.state, recording.stopSession, recording.startSession]);

  const handleCountdownComplete = useCallback(async () => {
    ui.setShowCountdown(false);
    await recording.startSession();
  }, [ui.setShowCountdown, recording.startSession]);

  const handleCountdownSkip = useCallback(() => {
    ui.setShowCountdown(false);
  }, [ui.setShowCountdown]);

  // Once a session is complete, the workspace opens on it; otherwise on the
  // session list.
  const finishedSessionId = recording.state === 'complete' ? recording.reviewSession?.id : undefined;
  const openWorkspace = useCallback(() => {
    void window.markuprx.window.openWorkspace(
      finishedSessionId ? { view: 'sessions', sessionId: finishedSessionId } : undefined,
    );
  }, [finishedSessionId]);

  // Transcription is set up in the workspace; the bar only points there.
  const needsTranscriptionSetup = recording.hasTranscriptionCapability === false
    && (recording.state === 'idle' || recording.state === 'complete');
  const openTranscriptionSettings = useCallback(() => {
    void window.markuprx.window.openWorkspace({ view: 'settings', settingsTab: 'advanced' });
  }, []);

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------
  const overlayVisibility = resolveGlobalOverlayVisibility({
    hasRecovery: Boolean(recording.incompleteSession) && !recording.isCheckingRecovery,
    showCountdown: ui.showCountdown,
    countdownDuration: ui.countdownDuration,
    showExport: ui.showExportDialog,
  });

  const showsBar = !ui.isHudMode
    && !overlayVisibility.recovery
    && !overlayVisibility.countdown
    && !overlayVisibility.exportDialog;

  return (
    <div className={`ff-shell ff-shell--${recording.state}${ui.isHudMode ? ' ff-shell--hud' : ''}${showsBar ? ' ff-shell--bar' : ''}`}>
      {/* === Global overlays === */}
      {overlayVisibility.recovery && recording.incompleteSession && (
        <CrashRecoveryDialog
          session={recording.incompleteSession}
          onRecover={recording.recoverSession}
          onDiscard={recording.discardSession}
        />
      )}

      {overlayVisibility.countdown && (
        <CountdownTimer
          duration={ui.countdownDuration as 3 | 5}
          onComplete={handleCountdownComplete}
          onSkip={handleCountdownSkip}
        />
      )}

      {overlayVisibility.exportDialog && (
        <ExportDialog
          session={recording.reviewSession}
          isOpen={ui.showExportDialog}
          isExportBusy={ui.isExportInFlight}
          onClose={() => ui.setShowExportDialog(false)}
          onExport={(options) => {
            const session = recording.reviewSession;
            if (!session) {
              return Promise.resolve({
                success: false,
                status: 'error',
                error: 'Complete a feedback session before exporting.',
              });
            }
            return ui.handleExport(session, options);
          }}
        />
      )}

      {/* === Main Card === */}
      <main className={'ff-shell__card' + (ui.isHudMode ? ' ff-shell__card--hud' : '') + (showsBar ? ' ff-shell__card--bar' : '')}>
        {ui.showRecordingStatus && (
          <RecordingOverlay
            duration={Math.floor(recording.duration / 1000)}
            screenshotCount={recording.screenshotCount}
            onStop={() => { void handlePrimaryAction(); }}
            audioLevel={recording.audioLevel}
            isVoiceActive={recording.isVoiceActive}
            isPaused={recording.isPaused}
            manualShortcut={ui.settings?.hotkeys?.manualScreenshot}
            toggleShortcut={ui.settings?.hotkeys?.toggleRecording}
            pauseShortcut={ui.settings?.hotkeys?.pauseResume}
            annotationActive={recording.annotationActive}
            annotationMode={recording.annotationMode}
            annotationInputMode={recording.annotationInputMode}
            annotationModifierKey={recording.annotationModifierKey}
            pendingMarkedIssue={recording.pendingMarkedIssue}
            markedIssueCount={recording.markedIssueCount}
            onToggleAnnotation={() => { void recording.toggleAnnotation(); }}
          />
        )}

        {ui.showProcessingProgress && ui.isHudMode && (
          <ProcessingOverlay
            percent={processing.processingProgress?.percent ?? PROCESSING_BASELINE_PERCENT}
            step={processing.processingProgress?.step || formatProcessingStep('preparing')}
            onHide={() => { void window.markuprx.window.hide(); }}
          />
        )}

        {!ui.isHudMode && (
          <div className="ff-bar">
            <div className="ff-bar__row">
              <StatusIndicator
                status={mapPopoverState(recording.state)}
                error={recording.errorMessage}
                compact
              />
              <h1 className="ff-bar__title" title={PUBLIC_BRAND_NAME}>{ui.statusCopy.title}</h1>
              {needsTranscriptionSetup && (
                <button
                  className="ff-bar__pill"
                  type="button"
                  onClick={openTranscriptionSettings}
                  title={ui.statusCopy.detail}
                  aria-label="Set Up Transcription"
                >
                  No transcription
                </button>
              )}
              <span className="ff-bar__spacer" />
              <button
                className="ff-bar__icon-btn"
                onClick={openWorkspace}
                type="button"
                aria-label="Open Workspace"
                title="Workspace"
              >
                <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                  <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" />
                  <path d="M5.5 2.5v11" />
                </svg>
              </button>
              <button
                className="ff-bar__icon-btn"
                onClick={() => window.markuprx.window.hide()}
                type="button"
                aria-label="Hide"
                title="Hide"
              >
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                  <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
                </svg>
              </button>
            </div>

            <div className="ff-bar__row">
              <button
                className={`ff-bar__primary${recording.state === 'recording' ? ' is-live' : ''}`}
                type="button"
                onClick={handlePrimaryAction}
                disabled={ui.primaryActionDisabled}
              >
                {recording.state === 'processing' || recording.state === 'stopping' ? 'Processing…' : ui.primaryActionLabel}
              </button>
              {finishedSessionId && (
                <button
                  className="ff-bar__secondary"
                  type="button"
                  onClick={openWorkspace}
                  aria-label="Open Session in Workspace"
                >
                  Open Session
                </button>
              )}
            </div>

            {recording.errorMessage && recording.state === 'error' && (
              <p className="ff-bar__error" title={recording.errorMessage}>{recording.errorMessage}</p>
            )}
          </div>
        )}
      </main>
    </div>
  );
};

export default App;
