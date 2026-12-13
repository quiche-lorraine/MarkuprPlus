/**
 * RetranscribeSection - transcribe a saved session again with another engine
 *
 * Lists the downloaded Whisper models and the configured transcription
 * providers. When the session was edited in the editor, asks before the new
 * transcription replaces those edits.
 */

import React, { useCallback, useEffect, useState } from 'react';
import type { SessionReportContent, WhisperModelInfoPayload } from '../../shared/types';
import {
  isTopmostContainedDialog,
  useContainedDialogFocus,
} from '../hooks/useContainedDialogFocus';
import {
  defaultRetranscriptionValue,
  retranscriptionOptions,
  type RetranscriptionOption,
} from './retranscription';

export interface RetranscribeSectionProps {
  sessionId: string;
  report: SessionReportContent;
  /** Called after the session was transcribed again, to reload it. */
  onDone: () => void;
}

function ReplaceEditsDialog({ onConfirm, onCancel }: { onConfirm: () => void; onCancel: () => void }) {
  const dialogRef = useContainedDialogFocus<HTMLDivElement>(true);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && dialogRef.current && isTopmostContainedDialog(dialogRef.current)) {
        event.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onCancel, dialogRef]);

  return (
    <div className="ws-dialog-layer">
      <div className="ws-dialog-backdrop" onClick={onCancel} />
      <div
        ref={dialogRef}
        className="ws-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ws-retranscribe-title"
        aria-describedby="ws-retranscribe-message"
        tabIndex={-1}
      >
        <h3 id="ws-retranscribe-title" className="ws-dialog__title">Replace your edits?</h3>
        <p id="ws-retranscribe-message" className="ws-dialog__message">
          This session was edited in the editor. Transcribing it again rebuilds its feedback
          items from the audio and replaces those edits. Marked issues and screenshots are kept.
        </p>
        <div className="ws-dialog__actions">
          <button type="button" className="ws-btn" onClick={onCancel}>Cancel</button>
          <button type="button" className="ws-btn ws-btn--primary" onClick={onConfirm}>
            Replace and Transcribe
          </button>
        </div>
      </div>
    </div>
  );
}

export function RetranscribeSection({ sessionId, report, onDone }: RetranscribeSectionProps): React.ReactElement {
  const [options, setOptions] = useState<RetranscriptionOption[] | null>(null);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const [models, providers] = await Promise.all([
        window.markuprx.whisper.getAvailableModels().catch((): WhisperModelInfoPayload[] => []),
        window.markuprx.providers.getConfig()
          .then((state) => state.config.transcriptionProviders)
          .catch(() => []),
      ]);
      if (cancelled) return;
      const next = retranscriptionOptions(models, providers);
      setOptions(next);
      setValue((current) => (next.some((option) => option.value === current)
        ? current
        : defaultRetranscriptionValue(next, models)));
    };
    void load();
    const unsubscribe = window.markuprx.providers.onConfigChanged(() => { void load(); });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    setMessage(null);
    setConfirming(false);
  }, [sessionId]);

  const run = useCallback(async () => {
    const option = options?.find((candidate) => candidate.value === value);
    if (!option || busy) return;
    setConfirming(false);
    setBusy(true);
    setMessage({ text: `Transcribing with ${option.label}…`, error: false });
    try {
      const result = await window.markuprx.output.retranscribeSession(sessionId, option.engine);
      if (result.success) {
        const count = result.itemCount ?? 0;
        setMessage({ text: `Transcribed again with ${option.label} · ${count} item${count === 1 ? '' : 's'}`, error: false });
        onDone();
      } else {
        setMessage({ text: result.error ?? 'Unable to transcribe the session again.', error: true });
      }
    } catch (error) {
      console.error('[Workspace] Retranscription failed:', error);
      setMessage({ text: 'Unable to transcribe the session again.', error: true });
    } finally {
      setBusy(false);
    }
  }, [busy, onDone, options, sessionId, value]);

  const start = useCallback(() => {
    if (report.reviewedAt) {
      setConfirming(true);
    } else {
      void run();
    }
  }, [report.reviewedAt, run]);

  const blocked = !report.review
    ? 'This session was saved before its feedback items were kept, so it cannot be transcribed again.'
    : !report.hasAudio
      ? 'This session has no recorded audio to transcribe.'
      : options && options.length === 0
        ? 'Download a Whisper model or add a transcription provider in Settings to transcribe again.'
        : null;

  return (
    <section className="ws-section" aria-label="Transcription">
      <h3 className="ws-section__title">Transcription</h3>
      {report.retranscription && (
        <p className="ws-muted ws-retranscribe__last">
          Last transcribed again with {report.retranscription.engine} on{' '}
          {new Date(report.retranscription.at).toLocaleString()}.
        </p>
      )}
      {blocked ? (
        <p className="ws-muted">{blocked}</p>
      ) : (
        <div className="ws-retranscribe">
          <select
            className="ws-btn ws-retranscribe__engine"
            aria-label="Transcription engine"
            value={value}
            disabled={busy || !options}
            onChange={(event) => setValue(event.target.value)}
          >
            {(options ?? []).map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
          <button
            type="button"
            className="ws-btn ws-btn--primary"
            disabled={busy || !value}
            onClick={start}
            title="Transcribe the recorded audio again and rebuild the feedback items"
          >
            {busy ? 'Transcribing…' : 'Transcribe Again'}
          </button>
        </div>
      )}
      {message && (
        <p className={message.error ? 'ws-error ws-retranscribe__status' : 'ws-muted ws-retranscribe__status'} role="status">
          {message.text}
        </p>
      )}
      {confirming && (
        <ReplaceEditsDialog onConfirm={() => { void run(); }} onCancel={() => setConfirming(false)} />
      )}
    </section>
  );
}

export default RetranscribeSection;
