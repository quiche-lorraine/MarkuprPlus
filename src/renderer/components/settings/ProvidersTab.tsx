import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  modelsFor,
  serviceConfig,
  type ModelRefConfig,
  type ProviderConfig,
  type ProviderConfigIssue,
  type ProviderConfigState,
  type ProviderConnectionTestResult,
  type ServiceKind,
} from '../../../shared/providerConfig';
import type {
  AnalysisProviderStatus,
  AppSettings,
  ModelAnalysisProvider,
} from '../../../shared/types';
import { SettingsSection } from '../primitives';
import { styles } from './settingsStyles';
import { getModelControlMode, getModelDefaultLabel, PROVIDER_OPTIONS } from './analysisProviderOptions';
import {
  DEFAULT_BASE_URLS,
  PROVIDER_TYPE_LABELS,
  PROVIDER_TYPE_SHORT_LABELS,
  draftFromEntry,
  draftProblem,
  emptyDraft,
  emptyModelDraft,
  entryFromDraft,
  hostOf,
  keyDescription,
  keychainNamesInUse,
  modelCapabilityLabel,
  modelPlaceholder,
  profilesUsingProvider,
  servicesUsingProvider,
  withProvider,
  withoutProvider,
  type KeySource,
  type ModelDraft,
  type ProviderDraft,
  type ProviderEntry,
  type ProviderType,
} from './providerForm';
import {
  fallbackCandidates,
  optionValueOf,
  refFromValue,
  refLabel,
  serviceOptions,
  withFallbackAdded,
  withFallbackMoved,
  withFallbackRemoved,
  withPrimary,
  type ServiceOption,
} from './servicesForm';
import { ReportProfilesSection } from './ReportProfilesSection';

/**
 * Settings > Providers.
 *
 * - Providers: the APIs declared in providers.json, each with its models, and
 *   the built-in ones found on this computer (local Whisper, CLIs, local
 *   servers).
 * - Services: which model transcribes and which writes the report, with the
 *   fallbacks tried in order when it fails.
 *
 * The file stays the source of truth: a change made here is written to it,
 * and a change made by hand shows up here.
 */

const TEST_NOTE = 'Testing sends one small real request (a second of silence, or a one-word message), '
  + 'which the provider may bill.';

const SERVICE_TEXT: Record<ServiceKind, { title: string; note: string }> = {
  transcription: {
    title: 'Transcription',
    note: 'Local Whisper is always tried when every model above fails.',
  },
  report: {
    title: 'Report',
    note: 'Local Rules writes a basic report when every model above fails.',
  },
};

type TestState = { running: true } | ({ running: false } & ProviderConnectionTestResult);

const inputStyle: React.CSSProperties = {
  ...styles.apiKeyInput,
  padding: '6px 10px',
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

const chip: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  padding: '2px 8px',
  borderRadius: 999,
  border: '1px solid var(--border-default)',
  fontSize: 11,
  lineHeight: '18px',
  color: 'var(--text-secondary)',
  maxWidth: '100%',
  overflowWrap: 'anywhere',
};

const subheading: React.CSSProperties = {
  ...styles.settingDescription,
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.04em',
  fontSize: 10,
  marginTop: 4,
};

const iconButton: React.CSSProperties = {
  ...styles.secondaryButton,
  padding: '2px 8px',
  minWidth: 28,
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
    <span role="status" style={{ ...(state.ok ? styles.apiKeySuccess : styles.apiKeyError), whiteSpace: 'pre-line' }}>
      {state.message}
    </span>
  );
};

// ---------------------------------------------------------------------------
// Provider form
// ---------------------------------------------------------------------------

const ModelRows: React.FC<{
  type: ProviderType;
  models: ModelDraft[];
  onChange: (models: ModelDraft[]) => void;
}> = ({ type, models, onChange }) => {
  const update = (index: number, patch: Partial<ModelDraft>) =>
    onChange(models.map((model, position) => (position === index ? { ...model, ...patch } : model)));
  return (
    <div role="group" aria-label="Models" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <span style={styles.settingDescription}>Models</span>
      {models.map((model, index) => (
        <div key={index} style={row}>
          <input
            aria-label={`Model ${index + 1}`}
            style={{ ...inputStyle, flex: '1 1 220px', minWidth: 0 }}
            value={model.id}
            spellCheck={false}
            placeholder={modelPlaceholder(type)}
            onChange={(event) => update(index, { id: event.target.value })}
          />
          <label style={{ ...styles.settingDescription, display: 'inline-flex', gap: 4, alignItems: 'center' }}>
            <input
              type="checkbox"
              checked={model.report}
              onChange={(event) => update(index, { report: event.target.checked })}
            />
            Report
          </label>
          {type !== 'anthropic' && (
            <label style={{ ...styles.settingDescription, display: 'inline-flex', gap: 4, alignItems: 'center' }}>
              <input
                type="checkbox"
                checked={model.transcription}
                onChange={(event) => update(index, { transcription: event.target.checked })}
              />
              Transcription
            </label>
          )}
          {type !== 'anthropic' && model.transcription && (
            <label
              style={{ ...styles.settingDescription, display: 'inline-flex', gap: 4, alignItems: 'center' }}
              title="Untick when the model returns text without timestamps"
            >
              <input
                type="checkbox"
                checked={model.timestamps}
                onChange={(event) => update(index, { timestamps: event.target.checked })}
              />
              Timestamps
            </label>
          )}
          <button
            type="button"
            style={iconButton}
            aria-label={`Remove model ${model.id || index + 1}`}
            disabled={models.length === 1}
            onClick={() => onChange(models.filter((_, position) => position !== index))}
          >
            ✕
          </button>
        </div>
      ))}
      <div style={row}>
        <button type="button" style={styles.secondaryButton} onClick={() => onChange([...models, emptyModelDraft()])}>
          Add model
        </button>
      </div>
    </div>
  );
};

const ProviderFormView: React.FC<{
  draft: ProviderDraft;
  isNew: boolean;
  busy: boolean;
  error: string | null;
  test: TestState | undefined;
  onChange: (draft: ProviderDraft) => void;
  onSave: () => void;
  onTest: () => void;
  onCancel: () => void;
}> = ({ draft, isNew, busy, error, test, onChange, onSave, onTest, onCancel }) => {
  const set = <K extends keyof ProviderDraft>(key: K, value: ProviderDraft[K]) =>
    onChange({ ...draft, [key]: value });
  const changeType = (type: ProviderType) => {
    const keepUrl = draft.baseUrl.trim() && draft.baseUrl !== DEFAULT_BASE_URLS[draft.type];
    // The Anthropic API only writes reports.
    const models = type === 'anthropic'
      ? draft.models.map((model) => ({ ...model, transcription: false, report: true }))
      : draft.models;
    onChange({ ...draft, type, models, baseUrl: keepUrl ? draft.baseUrl : DEFAULT_BASE_URLS[type] });
  };
  const formName = isNew ? 'New provider' : `Edit provider ${draft.name}`;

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
      <div style={row}>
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
      <div style={row}>
        <label style={fieldLabel}>
          API address
          <input
            style={inputStyle}
            value={draft.baseUrl}
            spellCheck={false}
            onChange={(event) => set('baseUrl', event.target.value)}
          />
        </label>
      </div>
      <div style={row}>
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
      <ModelRows type={draft.type} models={draft.models} onChange={(models) => set('models', models)} />
      <span style={styles.settingDescription}>
        The key is never written to providers.json: only where to find it.
      </span>
      {error && <span role="alert" style={{ ...styles.apiKeyError, whiteSpace: 'pre-line' }}>{error}</span>}
      <div style={row}>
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

// ---------------------------------------------------------------------------
// Built-in providers
// ---------------------------------------------------------------------------

function builtInStatusLine(status: AnalysisProviderStatus): string {
  if (status.id === 'rules') return 'No AI, always available';
  if (!status.ready) return status.diagnostic ?? 'Not ready';
  const details = [status.billing, status.version, status.endpoint].filter(Boolean).join(' · ');
  return details || 'Ready';
}

const BuiltInProviders: React.FC<{
  statuses: AnalysisProviderStatus[];
  isScanning: boolean;
  onRefresh: () => void;
}> = ({ statuses, isScanning, onRefresh }) => {
  const builtIn = statuses.filter((status) => !status.id.startsWith('report:'));
  const found = builtIn.filter((status) => status.ready && status.id !== 'rules');
  const missing = builtIn.filter((status) => !status.ready && status.id !== 'rules');
  const badge = (id: string) => PROVIDER_OPTIONS.find((option) => option.id === id)?.connectionBadge;

  return (
    <div role="group" aria-label="Built-in providers" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <span style={subheading}>Built-in</span>
      <div style={styles.settingRow}>
        <div style={styles.settingInfo}>
          <span style={styles.settingLabel}>
            Local Whisper <span style={chip}>Local · transcription</span>
          </span>
          <span style={styles.settingDescription}>Runs on this computer. Models are managed in Advanced.</span>
        </div>
      </div>
      {found.map((status) => (
        <div key={status.id} style={styles.settingRow}>
          <div style={styles.settingInfo}>
            <span style={styles.settingLabel}>
              {status.name} <span style={chip}>{`${badge(status.id) ?? 'Built-in'} · report`}</span>
            </span>
            <span style={{ ...styles.settingDescription, overflowWrap: 'anywhere' }}>{builtInStatusLine(status)}</span>
          </div>
        </div>
      ))}
      <div style={{ ...row, justifyContent: 'space-between' }}>
        {missing.length > 0 ? (
          <details style={styles.settingDescription}>
            <summary style={{ cursor: 'pointer' }}>
              {`${missing.length} other tool${missing.length === 1 ? '' : 's'} not found on this computer`}
            </summary>
            <span>{missing.map((status) => status.name).join(', ')}</span>
          </details>
        ) : <span />}
        <button type="button" style={styles.secondaryButton} disabled={isScanning} onClick={onRefresh}>
          {isScanning ? 'Looking…' : 'Look again'}
        </button>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Services
// ---------------------------------------------------------------------------

const ServiceSelect: React.FC<{
  label: string;
  value: string;
  options: ServiceOption[];
  placeholder?: string;
  onChange: (value: string) => void;
}> = ({ label, value, options, placeholder, onChange }) => {
  const groups = (['Your providers', 'Built-in'] as const)
    .map((group) => ({ group, items: options.filter((option) => option.group === group) }))
    .filter(({ items }) => items.length > 0);
  const known = !value || options.some((option) => option.value === value);
  return (
    <select
      aria-label={label}
      value={value}
      style={{ ...styles.select, maxWidth: '100%', minWidth: 0, flex: '1 1 260px' }}
      onChange={(event) => onChange(event.target.value)}
    >
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {groups.map(({ group, items }) => (
        <optgroup key={group} label={group}>
          {items.map((option) => (
            <option key={option.value} value={option.value}>
              {option.warning ? `${option.label} (${option.warning})` : option.label}
            </option>
          ))}
        </optgroup>
      ))}
      {!known && <option value={value}>{`${refFromValue(value).provider} (missing)`}</option>}
    </select>
  );
};

const ServiceEditor: React.FC<{
  service: ServiceKind;
  config: ProviderConfig;
  statuses: AnalysisProviderStatus[];
  settings: AppSettings;
  busy: boolean;
  onSave: (next: ProviderConfig) => void;
  onAnalysisModelChange: (provider: ModelAnalysisProvider, modelId: string) => void;
}> = ({ service, config, statuses, settings, busy, onSave, onAnalysisModelChange }) => {
  const options = useMemo(() => serviceOptions(config, service, statuses), [config, service, statuses]);
  const entry = serviceConfig(config, service);
  const candidates = fallbackCandidates(config, service, options);
  const text = SERVICE_TEXT[service];
  const primaryValue = optionValueOf(entry.primary, options);
  const primaryOption = options.find((option) => option.value === primaryValue);

  // A built-in report provider: its model is chosen next to it.
  const builtInModelProvider = service === 'report'
    && primaryOption?.group === 'Built-in'
    && entry.primary.provider !== 'rules'
    && getModelControlMode(entry.primary.provider as ModelAnalysisProvider) !== 'none'
    ? entry.primary.provider as ModelAnalysisProvider
    : null;
  const builtInStatus = builtInModelProvider ? statuses.find((status) => status.id === builtInModelProvider) : undefined;
  const builtInModels = (builtInStatus?.models ?? []).filter(({ id }) => id);
  const builtInModel = builtInModelProvider ? settings.analysisModelsByProvider?.[builtInModelProvider] ?? '' : '';

  const choosePrimary = (value: string) => {
    let ref: ModelRefConfig = refFromValue(value);
    const remembered = settings.analysisModelsByProvider?.[ref.provider as ModelAnalysisProvider];
    if (service === 'report' && !ref.model && remembered) ref = { provider: ref.provider, model: remembered };
    onSave(withPrimary(config, service, ref));
  };

  return (
    <div role="group" aria-label={`${text.title} service`} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <span style={subheading}>{text.title}</span>
      <div style={row}>
        <span style={{ ...styles.settingLabel, width: 80, flex: 'none' }}>Primary</span>
        <ServiceSelect
          label={`${text.title} primary model`}
          value={primaryValue}
          options={options}
          onChange={choosePrimary}
        />
        {builtInModelProvider && (
          getModelControlMode(builtInModelProvider) === 'discovered-only' ? (
            <select
              aria-label={`${text.title} primary model version`}
              value={builtInModel}
              style={{ ...styles.select, flex: '0 1 220px', minWidth: 0 }}
              onChange={(event) => onAnalysisModelChange(builtInModelProvider, event.target.value)}
            >
              <option value="">{getModelDefaultLabel(builtInModelProvider)}</option>
              {builtInModels.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}
            </select>
          ) : (
            <>
              <input
                aria-label={`${text.title} primary model version`}
                list={`${service}-builtin-models`}
                value={builtInModel}
                placeholder={getModelDefaultLabel(builtInModelProvider)}
                style={{ ...inputStyle, flex: '0 1 220px', minWidth: 0 }}
                onChange={(event) => onAnalysisModelChange(builtInModelProvider, event.target.value)}
              />
              <datalist id={`${service}-builtin-models`}>
                {builtInModels.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}
              </datalist>
            </>
          )
        )}
      </div>
      {primaryOption?.warning && (
        <span style={{ ...styles.settingDescription, color: 'var(--status-warning)' }}>
          {`${primaryOption.label}: ${primaryOption.warning}.`}
        </span>
      )}
      {entry.fallbacks.map((ref, index) => (
        <div key={`${ref.provider}|${ref.model ?? ''}`} style={row}>
          <span style={{ ...styles.settingDescription, width: 80, flex: 'none' }}>{`Fallback ${index + 1}`}</span>
          <span style={{ ...styles.settingLabel, flex: '1 1 260px', minWidth: 0, overflowWrap: 'anywhere' }}>
            {refLabel(ref, options)}
          </span>
          <button
            type="button"
            style={iconButton}
            aria-label={`Move ${refLabel(ref, options)} up`}
            disabled={busy || index === 0}
            onClick={() => onSave(withFallbackMoved(config, service, index, -1))}
          >
            ↑
          </button>
          <button
            type="button"
            style={iconButton}
            aria-label={`Move ${refLabel(ref, options)} down`}
            disabled={busy || index === entry.fallbacks.length - 1}
            onClick={() => onSave(withFallbackMoved(config, service, index, 1))}
          >
            ↓
          </button>
          <button
            type="button"
            style={iconButton}
            aria-label={`Remove fallback ${refLabel(ref, options)}`}
            disabled={busy}
            onClick={() => onSave(withFallbackRemoved(config, service, index))}
          >
            ✕
          </button>
        </div>
      ))}
      {candidates.length > 0 && (
        <div style={row}>
          <span style={{ ...styles.settingDescription, width: 80, flex: 'none' }}>
            {entry.fallbacks.length === 0 ? 'Fallback' : 'Then'}
          </span>
          <ServiceSelect
            label={`Add a ${text.title.toLowerCase()} fallback`}
            value=""
            options={candidates}
            placeholder="Add a fallback…"
            onChange={(value) => {
              if (value) onSave(withFallbackAdded(config, service, refFromValue(value)));
            }}
          />
        </div>
      )}
      <span style={styles.settingDescription}>{serviceNote(service, entry, text.note)}</span>
    </div>
  );
};

/** The line under a service: where local Whisper stands in the transcription chain. */
function serviceNote(service: ServiceKind, entry: { primary: ModelRefConfig; fallbacks: ModelRefConfig[] }, note: string): string {
  if (service !== 'transcription') return note;
  const chain = [entry.primary, ...entry.fallbacks];
  const whisper = chain.findIndex((ref) => ref.provider === 'local-whisper');
  if (whisper === -1) return note;
  if (chain.length === 1) return 'Local Whisper transcribes on this computer; add a fallback for when it fails.';
  return whisper === chain.length - 1
    ? 'The models above Local Whisper are tried first; Local Whisper runs when they fail.'
    : 'The models after Local Whisper are tried only when Local Whisper fails.';
}

// ---------------------------------------------------------------------------
// Tab
// ---------------------------------------------------------------------------

interface Editing {
  draft: ProviderDraft;
  isNew: boolean;
  error: string | null;
}

export interface ProvidersTabProps {
  settings: AppSettings;
  analysisProviderStatuses: AnalysisProviderStatus[];
  isScanningProviders: boolean;
  onAnalysisModelChange: (provider: ModelAnalysisProvider, modelId: string) => void;
  onRefreshAnalysisProviders: () => void;
}

export const ProvidersTab: React.FC<ProvidersTabProps> = ({
  settings,
  analysisProviderStatuses,
  isScanningProviders,
  onAnalysisModelChange,
  onRefreshAnalysisProviders,
}) => {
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

  /** Tests one model of each kind the provider has. */
  const runTest = useCallback(async (testKey: string, entry: ProviderEntry) => {
    if (!api) return;
    setTests((current) => ({ ...current, [testKey]: { running: true } }));
    const kinds = (['report', 'transcription'] as const).filter((kind) => modelsFor(entry, kind).length > 0);
    const results: string[] = [];
    let ok = true;
    for (const kind of kinds) {
      const model = modelsFor(entry, kind)[0].id;
      let result: ProviderConnectionTestResult;
      try {
        result = await api.testConnection(kind, entry, model);
      } catch {
        result = { ok: false, message: 'The test could not run.' };
      }
      ok = ok && result.ok;
      results.push(kinds.length > 1 ? `${kind === 'report' ? 'Report' : 'Transcription'} (${model}): ${result.message}` : result.message);
    }
    setTests((current) => ({ ...current, [testKey]: { running: false, ok, message: results.join('\n') } }));
  }, [api]);

  /** Saves a typed key under the name the entry refers to. */
  const storeTypedKey = useCallback(async (draft: ProviderDraft, entry: ProviderEntry): Promise<boolean> => {
    if (!api || draft.keySource !== 'keychain' || !draft.keyValue.trim()) return true;
    const reference = entry.apiKey;
    if (!reference || !('keychain' in reference)) return true;
    return api.setSecret(reference.keychain, draft.keyValue.trim());
  }, [api]);

  const write = useCallback(async (next: ProviderConfig): Promise<string | null> => {
    if (!api) return 'Providers are not available in this window.';
    setBusy(true);
    try {
      const result = await api.saveConfig(next);
      if (!result.success) return issueText(result.issues);
      setState(result.state);
      return null;
    } catch {
      return 'The provider file could not be saved.';
    } finally {
      setBusy(false);
    }
  }, [api]);

  const save = useCallback(async () => {
    if (!state || !editing) return;
    const problem = draftProblem(editing.draft, editing.isNew);
    if (problem) {
      setEditing({ ...editing, error: problem });
      return;
    }
    const entry = entryFromDraft(editing.draft, state.config.providers);
    if (!await storeTypedKey(editing.draft, entry)) {
      setEditing({ ...editing, error: 'The key could not be saved in the system keychain.' });
      return;
    }
    const error = await write(withProvider(state.config, entry));
    if (error) {
      setEditing({ ...editing, error });
      return;
    }
    setEditing(null);
  }, [editing, state, storeTypedKey, write]);

  const testDraft = useCallback(async () => {
    if (!state || !editing) return;
    const problem = draftProblem({ ...editing.draft, keyValue: editing.draft.keyValue || 'kept' }, false);
    if (problem) {
      setEditing({ ...editing, error: problem });
      return;
    }
    const entry = entryFromDraft(editing.draft, state.config.providers);
    if (!await storeTypedKey(editing.draft, entry)) {
      setEditing({ ...editing, error: 'The key could not be saved in the system keychain.' });
      return;
    }
    setEditing({ ...editing, error: null });
    await runTest('form', entry);
  }, [editing, runTest, state, storeTypedKey]);

  const remove = useCallback(async (entry: ProviderEntry) => {
    if (!api || !state) return;
    const services = servicesUsingProvider(state.config, entry.id);
    const profiles = profilesUsingProvider(state.config, entry.id);
    const uses = [
      services.length > 0 ? `the ${services.join(' and ')} service` : null,
      profiles.length > 0 ? `the report profile ${profiles.join(', ')}` : null,
    ].filter(Boolean);
    const question = uses.length > 0
      ? `${entry.name} is used by ${uses.join(' and ')}. Remove it anyway? They will use their other models.`
      : `Remove ${entry.name} from the provider file?`;
    if (!window.confirm(question)) return;
    const next = withoutProvider(state.config, entry.id);
    const error = await write(next);
    setListError(error);
    if (error) return;
    const reference = entry.apiKey;
    if (reference && 'keychain' in reference && !keychainNamesInUse(next).has(reference.keychain)) {
      await api.deleteSecret(reference.keychain).catch(() => false);
    }
  }, [api, state, write]);

  const saveServices = useCallback((next: ProviderConfig) => {
    void write(next).then(setListError);
  }, [write]);

  if (!api) {
    return (
      <SettingsSection title="Providers">
        <span style={styles.settingDescription}>Providers are not available in this window.</span>
      </SettingsSection>
    );
  }

  const startEditing = (entry?: ProviderEntry) => {
    setTests((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== 'form')));
    setEditing({ draft: entry ? draftFromEntry(entry) : emptyDraft(), isNew: !entry, error: null });
  };

  const formView = (isNew: boolean) => editing && (
    <ProviderFormView
      key={isNew ? 'new' : editing.draft.id}
      draft={editing.draft}
      isNew={isNew}
      busy={busy}
      error={editing.error}
      test={tests.form}
      onChange={(draft) => setEditing({ ...editing, draft, error: null })}
      onSave={() => void save()}
      onTest={() => void testDraft()}
      onCancel={() => setEditing(null)}
    />
  );

  const providers = state?.config.providers ?? [];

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

      <SettingsSection
        title="Providers"
        description="The services the app can call, each with its models. Declare an API once here, then choose its models in Services."
      >
        <span style={subheading}>Your providers</span>
        {state && providers.length === 0 && !editing?.isNew && (
          <span style={styles.settingDescription}>
            No provider yet. Add OpenRouter, Eden AI, OpenAI, Groq, Mistral or a local server.
          </span>
        )}
        {providers.map((entry) => {
          if (editing && !editing.isNew && editing.draft.id === entry.id) return formView(false);
          const testKey = `provider:${entry.id}`;
          const keychainName = entry.apiKey && 'keychain' in entry.apiKey ? entry.apiKey.keychain : null;
          return (
            <div key={entry.id} style={styles.settingRow} aria-label={`${entry.name} provider`} role="group">
              <div style={styles.settingInfo}>
                <span style={styles.settingLabel}>{entry.name}</span>
                <span style={styles.settingDescription}>
                  {`${PROVIDER_TYPE_SHORT_LABELS[entry.type]} · ${hostOf(entry.baseUrl)} · `}
                  {keyDescription(entry, keychainName ? keySaved[keychainName] : undefined)}
                </span>
                <span style={{ ...row, gap: 4, marginTop: 2 }}>
                  {entry.models.map((model) => (
                    <span key={model.id} style={chip} title={modelCapabilityLabel(model)}>
                      {`${model.name ?? model.id} · ${modelCapabilityLabel(model)}`}
                    </span>
                  ))}
                </span>
                <TestResult state={tests[testKey]} />
              </div>
              <div style={row}>
                <button
                  type="button"
                  style={styles.secondaryButton}
                  disabled={busy || tests[testKey]?.running === true}
                  onClick={() => void runTest(testKey, entry)}
                >
                  Test
                </button>
                <button type="button" style={styles.secondaryButton} disabled={busy} onClick={() => startEditing(entry)}>
                  Edit
                </button>
                <button
                  type="button"
                  style={styles.dangerButton}
                  disabled={busy}
                  aria-label={`Remove ${entry.name}`}
                  onClick={() => void remove(entry)}
                >
                  Remove
                </button>
              </div>
            </div>
          );
        })}
        {editing?.isNew ? formView(true) : (
          <div style={row}>
            <button type="button" style={styles.secondaryButton} disabled={busy || !state} onClick={() => startEditing()}>
              Add provider
            </button>
          </div>
        )}
        <BuiltInProviders
          statuses={analysisProviderStatuses}
          isScanning={isScanningProviders}
          onRefresh={onRefreshAnalysisProviders}
        />
      </SettingsSection>

      <SettingsSection
        title="Services"
        description="Which model does each job. When a model fails, the next one is tried."
      >
        {state ? (
          (['transcription', 'report'] as const).map((service) => (
            <ServiceEditor
              key={service}
              service={service}
              config={state.config}
              statuses={analysisProviderStatuses}
              settings={settings}
              busy={busy}
              onSave={saveServices}
              onAnalysisModelChange={onAnalysisModelChange}
            />
          ))
        ) : (
          <span style={styles.settingDescription}>Loading…</span>
        )}
      </SettingsSection>

      <ReportProfilesSection state={state} saveConfig={api.saveConfig} onSaved={setState} />

      <SettingsSection title="Provider File" description={TEST_NOTE}>
        <div style={styles.settingRow}>
          <div style={styles.settingInfo}>
            <span style={styles.settingLabel}>providers.json</span>
            <span style={{ ...styles.settingDescription, overflowWrap: 'anywhere' }}>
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
