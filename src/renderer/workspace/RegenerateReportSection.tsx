/**
 * RegenerateReportSection - write the report of a saved session again
 *
 * Offers the report profiles (the default one, then those of providers.json),
 * the ready analysis providers and their models. The feedback items, edits
 * included, are the input. When the session was edited, asks before the new
 * report replaces the one written from those edits.
 */

import React, { useCallback, useEffect, useState } from 'react';
import type { AnalysisProvider, AnalysisProviderStatus, SessionReportContent } from '../../shared/types';
import type { ReportProfileConfig } from '../../shared/providerConfig';
import { BUILT_IN_DEFAULT_PROFILE, DEFAULT_PROFILE_ID, effectiveProfiles } from '../../shared/reportProfiles';
import { ConfirmDialog } from './ConfirmDialog';
import {
  LOCAL_RULES_OPTION,
  reportProviderOptions,
  selectionForProfile,
  type ReportProviderOption,
} from './reportRegeneration';
import { Icon } from './icons';

export interface RegenerateReportSectionProps {
  sessionId: string;
  report: SessionReportContent;
  /** Called after the report was written again, to reload it. */
  onDone: () => void;
}

export function RegenerateReportSection({
  sessionId,
  report,
  onDone,
}: RegenerateReportSectionProps): React.ReactElement {
  const [providers, setProviders] = useState<ReportProviderOption[] | null>(null);
  const [profiles, setProfiles] = useState<ReportProfileConfig[]>([BUILT_IN_DEFAULT_PROFILE]);
  const [profileId, setProfileId] = useState(DEFAULT_PROFILE_ID);
  const [provider, setProvider] = useState<AnalysisProvider>('rules');
  const [model, setModel] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const [statuses, configured] = await Promise.all([
        window.markuprx.analysisProviders.discover(false).catch((): AnalysisProviderStatus[] => []),
        window.markuprx.providers.getConfig()
          .then((state) => effectiveProfiles(state.config))
          .catch((): ReportProfileConfig[] => [BUILT_IN_DEFAULT_PROFILE]),
      ]);
      if (cancelled) return;
      const options = reportProviderOptions(statuses);
      setProviders(options);
      setProfiles(configured);
      setProfileId((current) => (configured.some((profile) => profile.id === current) ? current : DEFAULT_PROFILE_ID));
      setProvider((current) => (options.some((option) => option.value === current)
        ? current
        : options[0].value));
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

  const providerOption = providers?.find((option) => option.value === provider) ?? LOCAL_RULES_OPTION;

  const chooseProfile = useCallback((id: string) => {
    setProfileId(id);
    const profile = profiles.find((candidate) => candidate.id === id);
    if (!profile || !providers) return;
    const next = selectionForProfile(profile, providers, { provider, model });
    setProvider(next.provider);
    setModel(next.model);
  }, [model, profiles, provider, providers]);

  const run = useCallback(async () => {
    if (busy) return;
    setConfirming(false);
    setBusy(true);
    setMessage({ text: `Writing the report with ${providerOption.label}…`, error: false });
    try {
      const result = await window.markuprx.output.regenerateReport(sessionId, {
        provider,
        model: model || null,
        profileId,
      });
      if (result.success) {
        setMessage({ text: `Report written again with ${result.record?.provider ?? providerOption.label}`, error: false });
        onDone();
      } else {
        setMessage({ text: result.error ?? 'Unable to write the report again.', error: true });
      }
    } catch (error) {
      console.error('[Workspace] Report regeneration failed:', error);
      setMessage({ text: 'Unable to write the report again.', error: true });
    } finally {
      setBusy(false);
    }
  }, [busy, model, onDone, profileId, provider, providerOption.label, sessionId]);

  const start = useCallback(() => {
    if (report.reviewedAt) {
      setConfirming(true);
    } else {
      void run();
    }
  }, [report.reviewedAt, run]);

  const last = report.reportRun;
  const lastDetails = last
    ? [last.model, last.profile ? `profile ${last.profile}` : null].filter(Boolean).join(', ')
    : '';

  return (
    <section className="ws-section ws-card" aria-label="Report">
      <h3 className="ws-section__title"><Icon name="report" />Report</h3>
      {last && (
        <p className="ws-muted ws-regenerate__last">
          Last report written with {last.provider}{lastDetails ? ` (${lastDetails})` : ''} on{' '}
          {new Date(last.at).toLocaleString()}.
        </p>
      )}
      {!report.review ? (
        <p className="ws-muted">
          This session was saved before its feedback items were kept, so its report cannot be written again.
        </p>
      ) : (
        <div className="ws-retranscribe ws-regenerate">
          <select
            className="ws-select ws-retranscribe__engine"
            aria-label="Report profile"
            value={profileId}
            disabled={busy}
            onChange={(event) => chooseProfile(event.target.value)}
          >
            {profiles.map((profile) => (
              <option key={profile.id} value={profile.id}>{profile.name}</option>
            ))}
          </select>
          <select
            className="ws-select ws-retranscribe__engine"
            aria-label="Report provider"
            value={provider}
            disabled={busy || !providers}
            onChange={(event) => {
              setProvider(event.target.value as AnalysisProvider);
              setModel('');
            }}
          >
            {(providers ?? [LOCAL_RULES_OPTION]).map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
          {providerOption.models.length > 0 && (
            <select
              className="ws-select ws-retranscribe__engine"
              aria-label="Report model"
              value={model}
              disabled={busy}
              onChange={(event) => setModel(event.target.value)}
            >
              <option value="">Default model</option>
              {providerOption.models.map((option) => (
                <option key={option.id} value={option.id}>{option.name}</option>
              ))}
              {model && !providerOption.models.some((option) => option.id === model) && (
                <option value={model}>{model}</option>
              )}
            </select>
          )}
          <button
            type="button"
            className="ws-btn ws-btn--primary"
            disabled={busy || !providers}
            onClick={start}
            title="Write the report again from the feedback items"
          >
            <Icon name="refresh" />
            <span>{busy ? 'Writing…' : 'Write Report Again'}</span>
          </button>
        </div>
      )}
      {message && (
        <p className={message.error ? 'ws-error ws-retranscribe__status' : 'ws-muted ws-retranscribe__status'} role="status">
          {message.text}
        </p>
      )}
      {confirming && (
        <ConfirmDialog
          title="Replace the edited report?"
          message={'This session was edited in the editor. The new report is written from your edited '
            + 'items, but it replaces the report text written from those edits. Marked issues and '
            + 'screenshots are kept.'}
          confirmLabel="Replace and Write"
          onConfirm={() => { void run(); }}
          onCancel={() => setConfirming(false)}
        />
      )}
    </section>
  );
}

export default RegenerateReportSection;
