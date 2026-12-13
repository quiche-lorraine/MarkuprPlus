import React, { useCallback, useEffect, useState } from 'react';
import type {
  ProviderConfigIssue,
  ProviderConfigState,
  ProviderConnectionTestResult,
  ProviderKind,
} from '../../../shared/providerConfig';
import { SettingsSection } from '../primitives';
import { styles } from './settingsStyles';
import {
  DEFAULT_BASE_URLS,
  PROVIDER_TYPE_LABELS,
  draftFromEntry,
  draftProblem,
  emptyDraft,
  entryFromDraft,
  hostOf,
  keyDescription,
  keychainNamesInUse,
  modelPlaceholder,
  profilesUsingReportProvider,
  providersOf,
  withProvider,
  withoutProvider,
  type KeySource,
  type ProviderDraft,
  type ProviderEntry,
  type ProviderType,
} from './providerForm';
import { ReportProfilesSection } from './ReportProfilesSection';

/**
 * Settings > Providers: add, edit, test and remove the transcription and
 * report providers of providers.json. The file stays the source of truth: a
 * change made here is written to it, and a change made by hand shows up here.
 */

const KIND_TEXT: Record<ProviderKind, { title: string; description: string; empty: string }> = {
  transcription: {
    title: 'Transcription Providers',
    description: 'Services that can transcribe your narration instead of local Whisper. Choose one in Advanced.',
    empty: 'No transcription provider yet. Local Whisper transcribes your sessions.',
  },
  report: {
    title: 'Report Providers',
    description: 'Services that can write the session report. Choose one in Advanced > Report Generation.',
    empty: 'No report provider yet. The built-in providers in Advanced still work.',
  },
};

const TEST_NOTE = 'Testing sends one small real request (a second of silence, or a one-word message), '
  + 'which the provider may bill.';

type TestState = { running: true } | ({ running: false } & ProviderConnectionTestResult);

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

const buttonRow: React.CSSProperties = {
  display: 'flex',
  gap: 8,
  flexWrap: 'wrap',
  alignItems: 'center',
};

function issueText(issues: ProviderConfigIssue[]): string {
  return issues.map((issue) => `${issue.location}: ${issue.message}`).join('\n');
}

const TestResult: React.FC<{ state: TestState | undefined }> = ({ state }) => {
  if (!state) return null;
  if (state.running) {
    return <span role="status" style={styles.settingDescription}>Testing…</span>;
  }
  return (
    <span role="status" style={state.ok ? styles.apiKeySuccess : styles.apiKeyError}>
      {state.message}
    </span>
  );
};

const ProviderFormView: React.FC<{
  kind: ProviderKind;
  draft: ProviderDraft;
  isNew: boolean;
  busy: boolean;
  error: string | null;
  test: TestState | undefined;
  onChange: (draft: ProviderDraft) => void;
  onSave: () => void;
  onTest: () => void;
  onCancel: () => void;
}> = ({ kind, draft, isNew, busy, error, test, onChange, onSave, onTest, onCancel }) => {
  const set = <K extends keyof ProviderDraft>(key: K, value: ProviderDraft[K]) =>
    onChange({ ...draft, [key]: value });
  const changeType = (type: ProviderType) => {
    const keepUrl = draft.baseUrl.trim() && draft.baseUrl !== DEFAULT_BASE_URLS[draft.type];
    onChange({ ...draft, type, baseUrl: keepUrl ? draft.baseUrl : DEFAULT_BASE_URLS[type] });
  };
  const formName = `${isNew ? 'New' : 'Edit'} ${kind} provider`;

  return (
    <form
      aria-label={formName}
      style={{ ...styles.settingRowVertical, padding: 12, border: '1px solid var(--border-default)', borderRadius: 8 }}
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
    >
      <span style={styles.settingLabel}>{formName}</span>
      <div style={buttonRow}>
        <label style={fieldLabel}>
          Name
          <input
            style={inputStyle}
            value={draft.name}
            placeholder="OpenRouter"
            onChange={(event) => set('name', event.target.value)}
          />
        </label>
        <label style={fieldLabel}>
          Type
          <select
            style={{ ...styles.select, flex: 'none' }}
            value={draft.type}
            onChange={(event) => changeType(event.target.value as ProviderType)}
          >
            {(Object.keys(PROVIDER_TYPE_LABELS) as ProviderType[]).map((type) => (
              <option key={type} value={type}>{PROVIDER_TYPE_LABELS[type]}</option>
            ))}
          </select>
        </label>
      </div>
      <div style={buttonRow}>
        <label style={fieldLabel}>
          API address
          <input
            style={inputStyle}
            value={draft.baseUrl}
            spellCheck={false}
            onChange={(event) => set('baseUrl', event.target.value)}
          />
        </label>
        <label style={fieldLabel}>
          Model
          <input
            style={inputStyle}
            value={draft.model}
            spellCheck={false}
            placeholder={modelPlaceholder(kind, draft.type)}
            onChange={(event) => set('model', event.target.value)}
          />
        </label>
      </div>
      <div style={buttonRow}>
        <label style={fieldLabel}>
          API key
          <select
            style={{ ...styles.select, flex: 'none' }}
            value={draft.keySource}
            onChange={(event) => set('keySource', event.target.value as KeySource)}
          >
            <option value="keychain">Saved in the system keychain</option>
            <option value="env">Read from an environment variable</option>
            <option value="none">No key (local server)</option>
          </select>
        </label>
        {draft.keySource === 'keychain' && (
          <label style={fieldLabel}>
            {isNew || !draft.keychainName ? 'Key' : 'New key'}
            <input
              style={inputStyle}
              type="password"
              autoComplete="off"
              value={draft.keyValue}
              placeholder={isNew ? 'Paste the key' : 'Leave empty to keep the saved key'}
              onChange={(event) => set('keyValue', event.target.value)}
            />
          </label>
        )}
        {draft.keySource === 'env' && (
          <label style={fieldLabel}>
            Variable name
            <input
              style={inputStyle}
              value={draft.envName}
              spellCheck={false}
              placeholder="OPENROUTER_API_KEY"
              onChange={(event) => set('envName', event.target.value)}
            />
          </label>
        )}
      </div>
      <span style={styles.settingDescription}>
        The key is never written to providers.json: only where to find it.
      </span>
      {error && <span role="alert" style={{ ...styles.apiKeyError, whiteSpace: 'pre-line' }}>{error}</span>}
      <div style={buttonRow}>
        <button type="submit" style={styles.apiKeyTestButton} disabled={busy}>Save</button>
        <button type="button" style={styles.secondaryButton} disabled={busy} onClick={onTest}>
          Test connection
        </button>
        <button type="button" style={styles.secondaryButton} disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
      <TestResult state={test} />
    </form>
  );
};

interface Editing {
  kind: ProviderKind;
  draft: ProviderDraft;
  isNew: boolean;
  error: string | null;
}

export const ProvidersTab: React.FC = () => {
  const api = window.markuprx?.providers;
  const [state, setState] = useState<ProviderConfigState | null>(null);
  const [keySaved, setKeySaved] = useState<Record<string, boolean>>({});
  const [editing, setEditing] = useState<Editing | null>(null);
  const [busy, setBusy] = useState(false);
  const [tests, setTests] = useState<Record<string, TestState>>({});
  const [listError, setListError] = useState<string | null>(null);

  useEffect(() => {
    if (!api) return undefined;
    let active = true;
    api.getConfig().then((next) => {
      if (active) setState(next);
    }).catch(() => undefined);
    const unsubscribe = api.onConfigChanged((next) => setState(next));
    return () => {
      active = false;
      unsubscribe();
    };
  }, [api]);

  // Which keychain names hold a key, to tell the user before a report fails.
  useEffect(() => {
    if (!api || !state) return;
    let active = true;
    const names = [...keychainNamesInUse(state.config)];
    void Promise.all(names.map(async (name) => [name, await api.hasSecret(name).catch(() => false)] as const))
      .then((entries) => {
        if (active) setKeySaved(Object.fromEntries(entries));
      });
    return () => {
      active = false;
    };
  }, [api, state]);

  const runTest = useCallback(async (testKey: string, kind: ProviderKind, entry: ProviderEntry) => {
    if (!api) return;
    setTests((current) => ({ ...current, [testKey]: { running: true } }));
    let result: ProviderConnectionTestResult;
    try {
      result = await api.testConnection(kind, entry);
    } catch {
      result = { ok: false, message: 'The test could not run.' };
    }
    setTests((current) => ({ ...current, [testKey]: { running: false, ...result } }));
  }, [api]);

  /** Saves a typed key under the name the entry refers to. */
  const storeTypedKey = useCallback(async (draft: ProviderDraft, entry: ProviderEntry): Promise<boolean> => {
    if (!api || draft.keySource !== 'keychain' || !draft.keyValue.trim()) return true;
    const reference = entry.apiKey;
    if (!reference || !('keychain' in reference)) return true;
    return api.setSecret(reference.keychain, draft.keyValue.trim());
  }, [api]);

  const save = useCallback(async () => {
    if (!api || !state || !editing) return;
    const problem = draftProblem(editing.draft, editing.isNew);
    if (problem) {
      setEditing({ ...editing, error: problem });
      return;
    }
    setBusy(true);
    try {
      const entry = entryFromDraft(editing.draft, providersOf(state.config, editing.kind));
      if (!await storeTypedKey(editing.draft, entry)) {
        setEditing({ ...editing, error: 'The key could not be saved in the system keychain.' });
        return;
      }
      const result = await api.saveConfig(withProvider(state.config, editing.kind, entry));
      if (!result.success) {
        setEditing({ ...editing, error: issueText(result.issues) });
        return;
      }
      setState(result.state);
      setEditing(null);
    } finally {
      setBusy(false);
    }
  }, [api, editing, state, storeTypedKey]);

  const testDraft = useCallback(async () => {
    if (!api || !state || !editing) return;
    const problem = draftProblem({ ...editing.draft, keyValue: editing.draft.keyValue || 'kept' }, false);
    if (problem) {
      setEditing({ ...editing, error: problem });
      return;
    }
    const entry = entryFromDraft(editing.draft, providersOf(state.config, editing.kind));
    if (!await storeTypedKey(editing.draft, entry)) {
      setEditing({ ...editing, error: 'The key could not be saved in the system keychain.' });
      return;
    }
    setEditing({ ...editing, error: null });
    await runTest('form', editing.kind, entry);
  }, [api, editing, runTest, state, storeTypedKey]);

  const remove = useCallback(async (kind: ProviderKind, entry: ProviderEntry) => {
    if (!api || !state) return;
    if (kind === 'report') {
      const profiles = profilesUsingReportProvider(state.config, entry.id);
      if (profiles.length > 0) {
        setListError(`${entry.name} is used by the report profile ${profiles.join(', ')}. Change the profile first.`);
        return;
      }
    }
    if (!window.confirm(`Remove ${entry.name} from the provider file?`)) return;
    setBusy(true);
    try {
      const next = withoutProvider(state.config, kind, entry.id);
      const result = await api.saveConfig(next);
      if (!result.success) {
        setListError(issueText(result.issues));
        return;
      }
      setListError(null);
      setState(result.state);
      const reference = entry.apiKey;
      if (reference && 'keychain' in reference && !keychainNamesInUse(next).has(reference.keychain)) {
        await api.deleteSecret(reference.keychain).catch(() => false);
      }
    } finally {
      setBusy(false);
    }
  }, [api, state]);

  if (!api) {
    return (
      <SettingsSection title="Providers">
        <span style={styles.settingDescription}>Providers are not available in this window.</span>
      </SettingsSection>
    );
  }

  const startEditing = (kind: ProviderKind, entry?: ProviderEntry) => {
    setTests((current) => Object.fromEntries(
      Object.entries(current).filter(([key]) => key !== 'form'),
    ));
    setEditing({ kind, draft: entry ? draftFromEntry(entry) : emptyDraft(), isNew: !entry, error: null });
  };

  const renderKind = (kind: ProviderKind) => {
    const text = KIND_TEXT[kind];
    const entries = state ? providersOf(state.config, kind) : [];
    const formHere = editing?.kind === kind;
    return (
      <SettingsSection key={kind} title={text.title} description={text.description}>
        {state && entries.length === 0 && (
          <span style={styles.settingDescription}>{text.empty}</span>
        )}
        {entries.map((entry) => {
          const testKey = `${kind}:${entry.id}`;
          if (formHere && !editing.isNew && editing.draft.id === entry.id) {
            return (
              <ProviderFormView
                key={entry.id}
                kind={kind}
                draft={editing.draft}
                isNew={false}
                busy={busy}
                error={editing.error}
                test={tests.form}
                onChange={(draft) => setEditing({ ...editing, draft, error: null })}
                onSave={() => void save()}
                onTest={() => void testDraft()}
                onCancel={() => setEditing(null)}
              />
            );
          }
          const keychainName = entry.apiKey && 'keychain' in entry.apiKey ? entry.apiKey.keychain : null;
          return (
            <div key={entry.id} style={styles.settingRow} aria-label={`${entry.name} ${kind} provider`} role="group">
              <div style={styles.settingInfo}>
                <span style={styles.settingLabel}>{entry.name}</span>
                <span style={styles.settingDescription}>
                  {`${PROVIDER_TYPE_LABELS[entry.type].split(' (')[0]} · ${hostOf(entry.baseUrl)} · ${entry.model}`}
                </span>
                <span style={styles.settingDescription}>
                  {keyDescription(entry, keychainName ? keySaved[keychainName] : undefined)}
                </span>
                <TestResult state={tests[testKey]} />
              </div>
              <div style={buttonRow}>
                <button
                  type="button"
                  style={styles.secondaryButton}
                  disabled={busy || tests[testKey]?.running === true}
                  onClick={() => void runTest(testKey, kind, entry)}
                >
                  Test
                </button>
                <button
                  type="button"
                  style={styles.secondaryButton}
                  disabled={busy}
                  onClick={() => startEditing(kind, entry)}
                >
                  Edit
                </button>
                <button
                  type="button"
                  style={styles.dangerButton}
                  disabled={busy}
                  aria-label={`Remove ${entry.name}`}
                  onClick={() => void remove(kind, entry)}
                >
                  Remove
                </button>
              </div>
            </div>
          );
        })}
        {formHere && editing.isNew ? (
          <ProviderFormView
            kind={kind}
            draft={editing.draft}
            isNew
            busy={busy}
            error={editing.error}
            test={tests.form}
            onChange={(draft) => setEditing({ ...editing, draft, error: null })}
            onSave={() => void save()}
            onTest={() => void testDraft()}
            onCancel={() => setEditing(null)}
          />
        ) : (
          <div style={buttonRow}>
            <button
              type="button"
              style={styles.secondaryButton}
              disabled={busy || !state}
              onClick={() => startEditing(kind)}
            >
              {kind === 'transcription' ? 'Add transcription provider' : 'Add report provider'}
            </button>
          </div>
        )}
      </SettingsSection>
    );
  };

  return (
    <>
      {(state?.issues.length ?? 0) > 0 && (
        <div role="alert" style={{ ...styles.apiKeyError, whiteSpace: 'pre-line', marginBottom: 12 }}>
          {`providers.json has errors; the last valid version is shown.\n${issueText(state?.issues ?? [])}`}
        </div>
      )}
      {listError && (
        <div role="alert" style={{ ...styles.apiKeyError, whiteSpace: 'pre-line', marginBottom: 12 }}>
          {listError}
        </div>
      )}
      {renderKind('transcription')}
      {renderKind('report')}
      <ReportProfilesSection state={state} saveConfig={api.saveConfig} onSaved={setState} />
      <SettingsSection title="Provider File" description={TEST_NOTE}>
        <div style={styles.settingRow}>
          <div style={styles.settingInfo}>
            <span style={styles.settingLabel}>providers.json</span>
            <span style={styles.settingDescription}>
              {state?.path ?? 'Loading…'}
            </span>
          </div>
          <button type="button" style={styles.secondaryButton} onClick={() => void api.revealConfigFile()}>
            Show in folder
          </button>
        </div>
      </SettingsSection>
    </>
  );
};
