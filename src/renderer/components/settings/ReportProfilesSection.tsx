import React, { useMemo, useState } from 'react';
import type {
  ProviderConfigIssue,
  ProviderConfigSaveResult,
  ProviderConfigState,
  ReportFormat,
} from '../../../shared/providerConfig';
import {
  DEFAULT_PROFILE_ID,
  effectiveProfiles,
  isDefaultProfileCustomized,
} from '../../../shared/reportProfiles';
import { SettingsSection } from '../primitives';
import { styles } from './settingsStyles';
import { BUILT_IN_PROVIDER_NAMES } from './analysisProviderViewState';
import {
  FORMAT_LABELS,
  draftFromProfile,
  emptyProfileDraft,
  profileDraftProblem,
  profileFromDraft,
  profileProviderOptions,
  profileSummary,
  withProfile,
  withoutProfile,
  type ProfileDraft,
} from './profileForm';

/**
 * Settings > Providers > Report Profiles: the reusable settings used to write
 * a report (instructions, provider, model, format, language). The default
 * profile writes the report of every new session; the others are offered
 * when a report is written again from the workspace.
 */

const inputStyle: React.CSSProperties = {
  ...styles.apiKeyInput,
  padding: '8px 12px',
};

const fieldLabel: React.CSSProperties = {
  ...styles.settingDescription,
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  flex: '1 1 220px',
  minWidth: 0,
};

const row: React.CSSProperties = {
  display: 'flex',
  gap: 8,
  flexWrap: 'wrap',
  alignItems: 'center',
};

function issueText(issues: ProviderConfigIssue[]): string {
  return issues.map((issue) => `${issue.location}: ${issue.message}`).join('\n');
}

interface Editing {
  draft: ProfileDraft;
  isNew: boolean;
  error: string | null;
}

export interface ReportProfilesSectionProps {
  state: ProviderConfigState | null;
  saveConfig: (config: unknown) => Promise<ProviderConfigSaveResult>;
  onSaved: (state: ProviderConfigState) => void;
}

export const ReportProfilesSection: React.FC<ReportProfilesSectionProps> = ({ state, saveConfig, onSaved }) => {
  const [editing, setEditing] = useState<Editing | null>(null);
  const [busy, setBusy] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const options = useMemo(
    () => profileProviderOptions(state?.config ?? { providers: [] }, BUILT_IN_PROVIDER_NAMES),
    [state],
  );

  const write = async (next: unknown): Promise<string | null> => {
    setBusy(true);
    try {
      const result = await saveConfig(next);
      if (!result.success) return issueText(result.issues);
      onSaved(result.state);
      return null;
    } catch {
      return 'The provider file could not be saved.';
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!state || !editing) return;
    const problem = profileDraftProblem(editing.draft);
    if (problem) {
      setEditing({ ...editing, error: problem });
      return;
    }
    const error = await write(withProfile(state.config, profileFromDraft(editing.draft, state.config)));
    if (error) {
      setEditing({ ...editing, error });
      return;
    }
    setEditing(null);
  };

  const remove = async (id: string, name: string) => {
    if (!state) return;
    const question = id === DEFAULT_PROFILE_ID
      ? 'Bring back the built-in default profile? Your edits to it are removed from the provider file.'
      : `Remove the report profile ${name} from the provider file?`;
    if (!window.confirm(question)) return;
    setListError(await write(withoutProfile(state.config, id)));
  };

  const profiles = state ? effectiveProfiles(state.config) : [];
  const defaultCustomized = state ? isDefaultProfileCustomized(state.config) : false;

  const renderForm = (current: Editing) => {
    const { draft } = current;
    const set = <K extends keyof ProfileDraft>(key: K, value: ProfileDraft[K]) =>
      setEditing({ ...current, draft: { ...draft, [key]: value }, error: null });
    const isDefault = draft.id === DEFAULT_PROFILE_ID;
    const formName = current.isNew ? 'New report profile' : `Edit report profile ${draft.name}`;
    return (
      <form
        key={draft.id || 'new'}
        aria-label={formName}
        style={{ ...styles.settingRowVertical, padding: 12, border: '1px solid var(--border-default)', borderRadius: 8 }}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <span style={styles.settingLabel}>{formName}</span>
        <div style={row}>
          <label style={fieldLabel}>
            Name
            <input
              style={inputStyle}
              value={draft.name}
              placeholder="Playtest"
              onChange={(event) => set('name', event.target.value)}
            />
          </label>
          <label style={fieldLabel}>
            Language
            <input
              style={inputStyle}
              value={draft.language}
              spellCheck={false}
              placeholder="fr"
              onChange={(event) => set('language', event.target.value)}
            />
          </label>
        </div>
        <div style={row}>
          <label style={fieldLabel}>
            Report provider
            <select
              style={{ ...styles.select, flex: 'none' }}
              value={draft.reportProvider}
              onChange={(event) => setEditing({ ...current, draft: { ...draft, reportProvider: event.target.value, model: '' }, error: null })}
            >
              {options.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
          <label style={fieldLabel}>
            Model
            <input
              style={inputStyle}
              value={draft.model}
              spellCheck={false}
              list="profile-model-suggestions"
              disabled={!draft.reportProvider}
              placeholder={draft.reportProvider ? "The provider's default model" : 'Set by the report service'}
              onChange={(event) => set('model', event.target.value)}
            />
            <datalist id="profile-model-suggestions">
              {(options.find((option) => option.value === draft.reportProvider)?.models ?? []).map((model) => (
                <option key={model} value={model} />
              ))}
            </datalist>
          </label>
          <label style={fieldLabel}>
            Format
            <select
              style={{ ...styles.select, flex: 'none' }}
              value={draft.format}
              onChange={(event) => set('format', event.target.value as ReportFormat)}
            >
              {(Object.keys(FORMAT_LABELS) as ReportFormat[]).map((format) => (
                <option key={format} value={format}>{FORMAT_LABELS[format]}</option>
              ))}
            </select>
          </label>
        </div>
        <label style={{ ...fieldLabel, flex: 'none' }}>
          Instructions
          <textarea
            style={{ ...inputStyle, minHeight: 180, resize: 'vertical', fontFamily: 'var(--font-mono, monospace)', fontSize: 12 }}
            value={draft.prompt}
            spellCheck={false}
            onChange={(event) => set('prompt', event.target.value)}
          />
        </label>
        <span style={styles.settingDescription}>
          {isDefault
            ? 'The default profile writes the report of every new session, with the provider chosen in Advanced. Its provider and model, when set, are picked when you choose it to write a report again.'
            : 'Left unchanged, the instructions follow those of the default profile.'}
          {' The app always asks for its JSON result format, whatever the instructions say.'}
        </span>
        {current.error && (
          <span role="alert" style={{ ...styles.apiKeyError, whiteSpace: 'pre-line' }}>{current.error}</span>
        )}
        <div style={row}>
          <button type="submit" style={styles.apiKeyTestButton} disabled={busy}>Save</button>
          <button type="button" style={styles.secondaryButton} disabled={busy} onClick={() => setEditing(null)}>
            Cancel
          </button>
        </div>
      </form>
    );
  };

  return (
    <SettingsSection
      title="Report Profiles"
      description="Reusable settings for writing a report: instructions, provider, model, format and language."
    >
      {listError && (
        <span role="alert" style={{ ...styles.apiKeyError, whiteSpace: 'pre-line' }}>{listError}</span>
      )}
      {profiles.map((profile) => {
        if (editing && !editing.isNew && editing.draft.id === profile.id) return renderForm(editing);
        const isDefault = profile.id === DEFAULT_PROFILE_ID;
        return (
          <div key={profile.id} style={styles.settingRow} aria-label={`${profile.name} report profile`} role="group">
            <div style={styles.settingInfo}>
              <span style={styles.settingLabel}>
                {profile.name}{isDefault ? ' (default)' : ''}
              </span>
              <span style={styles.settingDescription}>{profileSummary(profile, options)}</span>
            </div>
            <div style={row}>
              <button
                type="button"
                style={styles.secondaryButton}
                disabled={busy || !state}
                onClick={() => state && setEditing({ draft: draftFromProfile(profile, state.config), isNew: false, error: null })}
              >
                Edit
              </button>
              {(!isDefault || defaultCustomized) && (
                <button
                  type="button"
                  style={styles.dangerButton}
                  disabled={busy}
                  aria-label={isDefault ? 'Reset the default profile' : `Remove ${profile.name}`}
                  onClick={() => void remove(profile.id, profile.name)}
                >
                  {isDefault ? 'Reset' : 'Remove'}
                </button>
              )}
            </div>
          </div>
        );
      })}
      {editing?.isNew ? renderForm(editing) : (
        <div style={row}>
          <button
            type="button"
            style={styles.secondaryButton}
            disabled={busy || !state}
            onClick={() => state && setEditing({ draft: emptyProfileDraft(state.config), isNew: true, error: null })}
          >
            Add report profile
          </button>
        </div>
      )}
    </SettingsSection>
  );
};
