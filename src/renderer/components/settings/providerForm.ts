/**
 * Form logic of the Providers tab: turns a provider of providers.json into
 * form fields and back, and edits the configuration. Kept free of React so it
 * can be tested on its own.
 */

import type {
  ApiKeyReference,
  ProviderConfig,
  ProviderKind,
  ReportProviderConfig,
  TranscriptionProviderConfig,
} from '../../../shared/providerConfig';

export type ProviderEntry = TranscriptionProviderConfig | ReportProviderConfig;
export type ProviderType = ProviderEntry['type'];
export type KeySource = 'keychain' | 'env' | 'none';

export interface ProviderDraft {
  /** Empty for a new provider: derived from the name when saved. */
  id: string;
  name: string;
  type: ProviderType;
  baseUrl: string;
  model: string;
  keySource: KeySource;
  /** The keychain name, kept from the file when editing. */
  keychainName: string;
  envName: string;
  /** A key typed in the form; empty keeps the saved one. */
  keyValue: string;
}

export const PROVIDER_TYPE_LABELS: Record<ProviderType, string> = {
  'openai-compatible': 'OpenAI-compatible (OpenRouter, OpenAI, LM Studio…)',
  'eden-ai': 'Eden AI',
};

export const DEFAULT_BASE_URLS: Record<ProviderType, string> = {
  'openai-compatible': 'https://openrouter.ai/api/v1',
  'eden-ai': 'https://api.edenai.run',
};

const MODEL_PLACEHOLDERS: Record<ProviderKind, Record<ProviderType, string>> = {
  transcription: { 'openai-compatible': 'whisper-1', 'eden-ai': 'openai' },
  report: { 'openai-compatible': 'openai/gpt-4o-mini', 'eden-ai': 'openai/gpt-4o' },
};

export function modelPlaceholder(kind: ProviderKind, type: ProviderType): string {
  return MODEL_PLACEHOLDERS[kind][type];
}

export function listKey(kind: ProviderKind): 'transcriptionProviders' | 'reportProviders' {
  return kind === 'transcription' ? 'transcriptionProviders' : 'reportProviders';
}

export function providersOf(config: ProviderConfig, kind: ProviderKind): ProviderEntry[] {
  return config[listKey(kind)];
}

export function emptyDraft(): ProviderDraft {
  return {
    id: '',
    name: '',
    type: 'openai-compatible',
    baseUrl: DEFAULT_BASE_URLS['openai-compatible'],
    model: '',
    keySource: 'keychain',
    keychainName: '',
    envName: '',
    keyValue: '',
  };
}

export function draftFromEntry(entry: ProviderEntry): ProviderDraft {
  const reference = entry.apiKey;
  return {
    id: entry.id,
    name: entry.name,
    type: entry.type,
    baseUrl: entry.baseUrl,
    model: entry.model,
    keySource: !reference ? 'none' : 'env' in reference ? 'env' : 'keychain',
    keychainName: reference && 'keychain' in reference ? reference.keychain : '',
    envName: reference && 'env' in reference ? reference.env : '',
    keyValue: '',
  };
}

/** A file id from a display name: "Open Router (EU)" gives "open-router-eu". */
export function slugify(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/-+$/, '')
    .slice(0, 56);
  return slug || 'provider';
}

/** An id not used by any other provider of the same list. */
export function uniqueId(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const candidate = `${base}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * The entry written to the file for a draft. A new provider gets an id from
 * its name, and its key is saved in the keychain under that id.
 */
export function entryFromDraft(
  draft: ProviderDraft,
  existing: readonly ProviderEntry[],
): ProviderEntry {
  const id = draft.id || uniqueId(slugify(draft.name), new Set(existing.map((entry) => entry.id)));
  let apiKey: ApiKeyReference | undefined;
  if (draft.keySource === 'keychain') apiKey = { keychain: draft.keychainName || id };
  if (draft.keySource === 'env') apiKey = { env: draft.envName.trim() };
  return {
    id,
    name: draft.name.trim(),
    type: draft.type,
    baseUrl: draft.baseUrl.trim(),
    model: draft.model.trim(),
    ...(apiKey ? { apiKey } : {}),
  };
}

/** Adds the entry, or replaces the one with the same id. */
export function withProvider(
  config: ProviderConfig,
  kind: ProviderKind,
  entry: ProviderEntry,
): ProviderConfig {
  const key = listKey(kind);
  const list = config[key] as ProviderEntry[];
  const index = list.findIndex((candidate) => candidate.id === entry.id);
  const next = index === -1
    ? [...list, entry]
    : list.map((candidate, position) => (position === index ? entry : candidate));
  return { ...config, [key]: next };
}

export function withoutProvider(
  config: ProviderConfig,
  kind: ProviderKind,
  id: string,
): ProviderConfig {
  const key = listKey(kind);
  const list = config[key] as ProviderEntry[];
  return { ...config, [key]: list.filter((entry) => entry.id !== id) };
}

/** Keychain names still used by a provider of the configuration. */
export function keychainNamesInUse(config: ProviderConfig): Set<string> {
  const names = new Set<string>();
  for (const entry of [...config.transcriptionProviders, ...config.reportProviders]) {
    if (entry.apiKey && 'keychain' in entry.apiKey) names.add(entry.apiKey.keychain);
  }
  return names;
}

/** Report profiles that would lose their provider if it were removed. */
export function profilesUsingReportProvider(config: ProviderConfig, id: string): string[] {
  return config.profiles
    .filter((profile) => profile.reportProvider === id)
    .map((profile) => profile.name);
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** One line telling where the key of a provider comes from. */
export function keyDescription(entry: ProviderEntry, keySaved: boolean | undefined): string {
  const reference = entry.apiKey;
  if (!reference) return 'No API key';
  if ('env' in reference) return `Key from the environment variable ${reference.env}`;
  if (keySaved === undefined) return 'Checking the saved key…';
  return keySaved ? 'Key saved in the system keychain' : `No key saved under "${reference.keychain}"`;
}

/** What is wrong with a draft before it is sent, or null. */
export function draftProblem(draft: ProviderDraft, isNew: boolean): string | null {
  if (!draft.name.trim()) return 'Give the provider a name.';
  if (!draft.baseUrl.trim()) return 'Give the address of the API.';
  if (!draft.model.trim()) return 'Give the model to use.';
  if (draft.keySource === 'env' && !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(draft.envName.trim())) {
    return 'Give the name of the environment variable that holds the key.';
  }
  if (draft.keySource === 'keychain' && isNew && !draft.keyValue.trim()) {
    return 'Paste the API key, or choose another key source.';
  }
  return null;
}
