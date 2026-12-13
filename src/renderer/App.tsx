import React, { useCallback, useEffect } from 'react';
import { PUBLIC_BRAND_NAME } from '../shared/publicBrand';
import type { SessionState } from '../shared/types';
import {
  CrashRecoveryDialog,
  CountdownTimer,
  CompactAudioIndicator,
  ExportDialog,
  RecordingOverlay,
  ProcessingOverlay,
} from './components';
import { ManualScreenshotHint, PauseResumeHint } from './components/HotkeyHint';
import StatusIndicator from './components/StatusIndicator';
import {
  useRecording,
  useProcessing,
  useUI,
  PROCESSING_BASELINE_PERCENT,
  PROCESSING_DOT_FRAMES,
  formatProcessingStep,
} from './contexts';
import './styles/app-shell.css';
import { resolveGlobalOverlayVisibility } from './globalOverlayVisibility';

// ============================================================================
// Helpers
// ============================================================================

function formatDuration(durationMs: number): string {
  const seconds = Math.floor(durationMs / 1000);
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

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

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------
  const overlayVisibility = resolveGlobalOverlayVisibility({
    hasRecovery: Boolean(recording.incompleteSession) && !recording.isCheckingRecovery,
    showCountdown: ui.showCountdown,
    countdownDuration: ui.countdownDuration,
    showExport: ui.showExportDialog,
  });

  return (
    <div className={`ff-shell ff-shell--${recording.state}${ui.isHudMode ? ' ff-shell--hud' : ''}`}>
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
      <main className={'ff-shell__card' + (ui.isHudMode ? ' ff-shell__card--hud' : '')}>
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
          <>
        <header className="ff-shell__header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <StatusIndicator
              status={mapPopoverState(recording.state)}
              error={recording.errorMessage}
            />
            <div>
              <p className="ff-shell__eyebrow">{PUBLIC_BRAND_NAME}</p>
              <h1 className="ff-shell__title">{ui.statusCopy.title}</h1>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              className="ff-shell__quiet-btn"
              onClick={openWorkspace}
              type="button"
              aria-label="Open Workspace"
              title="Workspace"
              style={{ fontSize: 16 }}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" />
                <path d="M5.5 2.5v11" />
              </svg>
            </button>
            <button
              className="ff-shell__quiet-btn"
              onClick={() => window.markuprx.window.hide()}
              type="button"
            >
              Hide
            </button>
          </div>
        </header>

        <p className="ff-shell__subtitle">{ui.statusCopy.detail}</p>

        <section className="ff-shell__controls">
          <button
            className={`ff-shell__primary-btn ${recording.state === 'recording' ? 'is-live' : ''}`}
            type="button"
            onClick={handlePrimaryAction}
            disabled={ui.primaryActionDisabled}
          >
            {recording.state === 'processing' || recording.state === 'stopping' ? 'Processing…' : ui.primaryActionLabel}
          </button>

          <button
            className="ff-shell__secondary-btn"
            type="button"
            onClick={recording.togglePause}
            disabled={ui.pauseActionDisabled}
          >
            {recording.isPaused ? 'Resume Session' : 'Pause Session'} (<PauseResumeHint inline />)
          </button>

          <button
            className="ff-shell__secondary-btn"
            type="button"
            onClick={recording.manualCapture}
            disabled={ui.manualCaptureDisabled}
          >
            Capture Screenshot (<ManualScreenshotHint inline />)
          </button>
        </section>

        <section className="ff-shell__meta">
          <span>{formatDuration(recording.duration)}</span>
          <span>{recording.screenshotCount} shots marked</span>
        </section>

        {ui.showRecordingStatus && ui.settings?.showAudioWaveform !== false && (
          <section className="ff-shell__transcript" aria-label="Microphone level">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                padding: '8px 10px',
                borderRadius: 10,
                background: 'rgba(16, 22, 32, 0.72)',
                border: '1px solid rgba(145, 160, 186, 0.26)',
              }}
            >
              <span className="ff-shell__transcript-line">
                {recording.isPaused
                  ? 'Session paused'
                  : recording.isVoiceActive
                    ? 'Mic is active'
                    : 'Listening for narration'}
              </span>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <CompactAudioIndicator
                  audioLevel={recording.audioLevel}
                  isVoiceActive={recording.isVoiceActive}
                  accentColor="#0a84ff"
                  inactiveColor="#c7c7cc"
                  barCount={7}
                />
                <span
                  style={{
                    minWidth: 44,
                    textAlign: 'right',
                    fontSize: 11,
                    color: '#98a7c0',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {Math.round(Math.max(0, Math.min(1, recording.audioLevel)) * 100)}%
                </span>
              </div>
            </div>
          </section>
        )}

        {ui.showProcessingProgress && (
          <section className="ff-shell__processing">
            <p className="ff-shell__processing-label">
              Processing your recording
              <span className="ff-shell__processing-dots" aria-hidden="true">
                {PROCESSING_DOT_FRAMES[processing.processingDotFrame] || PROCESSING_DOT_FRAMES[0]}
              </span>
            </p>
            <div className="ff-shell__processing-bar-track">
              <div
                className="ff-shell__processing-bar-fill"
                style={{ width: `${processing.processingProgress?.percent ?? 0}%` }}
              />
            </div>
            <div className="ff-shell__processing-info">
              <span className="ff-shell__processing-percent">
                {processing.processingProgress?.percent ?? 0}%
              </span>
              <span className="ff-shell__processing-step">
                {processing.processingProgress?.step || 'Preparing...'}
              </span>
            </div>
          </section>
        )}

        {finishedSessionId && (
          <section className="ff-shell__report">
            <div className="ff-shell__report-actions">
              <button type="button" onClick={openWorkspace}>
                Open Session in Workspace
              </button>
            </div>
          </section>
        )}

        {recording.errorMessage && recording.state === 'error' && (
          <section className="ff-shell__error">
            <p>{recording.errorMessage}</p>
          </section>
        )}
          </>
        )}
      </main>
    </div>
  );
};

export default App;
