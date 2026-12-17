/**
 * Form logic of Settings > Providers: turns a provider of providers.json (with
 * its models) into form fields and back, and edits the configuration. Kept
 * free of React so it can be tested on its own.
 */

import {
  BUILT_IN_REPORT_PROVIDERS,
  BUILT_IN_TRANSCRIPTION_PROVIDERS,
  DEFAULT_SERVICES,
  modelRefProblem,
  type ApiKeyReference,
  type ModelCapability,
  type ProviderConfig,
  type ProviderEntryConfig,
  type ProviderModelConfig,
  type ProviderType,
  type ServiceConfig,
  type ServiceKind,
} from '../../../shared/providerConfig';

export type { ProviderType };
export type ProviderEntry = ProviderEntryConfig;
export type KeySource = 'keychain' | 'env' | 'none';

export interface ModelDraft {
  id: string;
  transcription: boolean;
  report: boolean;
  /** For transcription: whether the model returns timestamps. */
  timestamps: boolean;
}

export interface ProviderDraft {
  /** Empty for a new provider: derived from the name when saved. */
  id: string;
  name: string;
  type: ProviderType;
  baseUrl: string;
  models: ModelDraft[];
  keySource: KeySource;
  /** The keychain name, kept from the file when editing. */
  keychainName: string;
  envName: string;
  /** A key typed in the form; empty keeps the saved one. */
  keyValue: string;
}

export const PROVIDER_TYPE_LABELS: Record<ProviderType, string> = {
  'openai-compatible': 'OpenAI-compatible (OpenRouter, OpenAI, Groq, Mistral, LM Studio…)',
  'eden-ai': 'Eden AI',
  anthropic: 'Anthropic (reports only)',
};

export const PROVIDER_TYPE_SHORT_LABELS: Record<ProviderType, string> = {
  'openai-compatible': 'OpenAI-compatible',
  'eden-ai': 'Eden AI',
  anthropic: 'Anthropic',
};

export const DEFAULT_BASE_URLS: Record<ProviderType, string> = {
  'openai-compatible': 'https://openrouter.ai/api/v1',
  'eden-ai': 'https://api.edenai.run',
  anthropic: 'https://api.anthropic.com',
};

const MODEL_PLACEHOLDERS: Record<ProviderType, string> = {
  'openai-compatible': 'anthropic/claude-sonnet-4 or whisper-1',
  'eden-ai': 'openai/gpt-4o or openai',
  anthropic: 'claude-sonnet-4-5',
};

export function modelPlaceholder(type: ProviderType): string {
  return MODEL_PLACEHOLDERS[type];
}

export function emptyModelDraft(): ModelDraft {
  return { id: '', transcription: false, report: true, timestamps: true };
}

export function emptyDraft(): ProviderDraft {
  return {
    id: '',
    name: '',
    type: 'openai-compatible',
    baseUrl: DEFAULT_BASE_URLS['openai-compatible'],
    models: [emptyModelDraft()],
    keySource: 'keychain',
    keychainName: '',
    envName: '',
    keyValue: '',
  };
}

function modelDraftFrom(model: ProviderModelConfig): ModelDraft {
  return {
    id: model.id,
    transcription: model.capabilities.includes('transcription'),
    report: model.capabilities.includes('report'),
    timestamps: model.timestamps !== false,
  };
}

export function draftFromEntry(entry: ProviderEntry): ProviderDraft {
  const reference = entry.apiKey;
  return {
    id: entry.id,
    name: entry.name,
    type: entry.type,
    baseUrl: entry.baseUrl,
    models: entry.models.map(modelDraftFrom),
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

/** An id not used by any other entry. */
export function uniqueId(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const candidate = `${base}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function modelFromDraft(model: ModelDraft): ProviderModelConfig {
  const capabilities: ModelCapability[] = [];
  if (model.transcription) capabilities.push('transcription');
  if (model.report) capabilities.push('report');
  return {
    id: model.id.trim(),
    capabilities,
    ...(model.transcription && !model.timestamps ? { timestamps: false } : {}),
  };
}

/**
 * The entry written to the file for a draft. A new provider gets an id from
 * its name (never a built-in provider's), and its key is saved in the
 * keychain under that id.
 */
export function entryFromDraft(
  draft: ProviderDraft,
  existing: readonly ProviderEntry[],
): ProviderEntry {
  const taken = new Set([
    ...existing.map((entry) => entry.id),
    ...BUILT_IN_REPORT_PROVIDERS,
    ...BUILT_IN_TRANSCRIPTION_PROVIDERS,
  ]);
  const id = draft.id || uniqueId(slugify(draft.name), taken);
  let apiKey: ApiKeyReference | undefined;
  if (draft.keySource === 'keychain') apiKey = { keychain: draft.keychainName || id };
  if (draft.keySource === 'env') apiKey = { env: draft.envName.trim() };
  return {
    id,
    name: draft.name.trim(),
    type: draft.type,
    baseUrl: draft.baseUrl.trim(),
    ...(apiKey ? { apiKey } : {}),
    models: draft.models.filter((model) => model.id.trim()).map(modelFromDraft),
  };
}

/**
 * The service with every reference that no longer works removed. A broken
 * primary is replaced by the first working fallback, or the default.
 */
function prunedService(
  providers: ProviderConfig['providers'],
  service: ServiceKind,
  entry: ServiceConfig | undefined,
): ServiceConfig | undefined {
  if (!entry) return undefined;
  const works = (ref: ServiceConfig['primary']) => modelRefProblem(providers, service, ref) === null;
  const fallbacks = entry.fallbacks.filter(works);
  if (works(entry.primary)) {
    return fallbacks.length === entry.fallbacks.length ? entry : { ...entry, fallbacks };
  }
  const [primary, ...rest] = fallbacks;
  return primary ? { primary, fallbacks: rest } : DEFAULT_SERVICES[service];
}

/** Drops the service and profile references a provider change broke. */
export function withPrunedReferences(config: ProviderConfig): ProviderConfig {
  const services: ProviderConfig['services'] = {};
  for (const service of ['transcription', 'report'] as const) {
    const pruned = prunedService(config.providers, service, config.services[service]);
    if (pruned) services[service] = pruned;
  }
  const profiles = config.profiles.map((profile) => {
    if (!profile.model || modelRefProblem(config.providers, 'report', profile.model) === null) return profile;
    const rest = { ...profile };
    delete rest.model;
    return rest;
  });
  return { ...config, services, profiles };
}

/** Adds the entry, or replaces the one with the same id. */
export function withProvider(config: ProviderConfig, entry: ProviderEntry): ProviderConfig {
  const index = config.providers.findIndex((candidate) => candidate.id === entry.id);
  const providers = index === -1
    ? [...config.providers, entry]
    : config.providers.map((candidate, position) => (position === index ? entry : candidate));
  return withPrunedReferences({ ...config, providers });
}

export function withoutProvider(config: ProviderConfig, id: string): ProviderConfig {
  return withPrunedReferences({ ...config, providers: config.providers.filter((entry) => entry.id !== id) });
}

/** Keychain names still used by a provider of the configuration. */
export function keychainNamesInUse(config: Pick<ProviderConfig, 'providers'>): Set<string> {
  const names = new Set<string>();
  for (const entry of config.providers) {
    if (entry.apiKey && 'keychain' in entry.apiKey) names.add(entry.apiKey.keychain);
  }
  return names;
}

/** Report profiles that name the provider. */
export function profilesUsingProvider(config: Pick<ProviderConfig, 'profiles'>, id: string): string[] {
  return config.profiles
    .filter((profile) => profile.model?.provider === id)
    .map((profile) => profile.name);
}

/** The services that use the provider: "transcription", "report". */
export function servicesUsingProvider(config: Pick<ProviderConfig, 'services'>, id: string): ServiceKind[] {
  return (['transcription', 'report'] as const).filter((service) => {
    const entry = config.services[service];
    return entry ? [entry.primary, ...entry.fallbacks].some((ref) => ref.provider === id) : false;
  });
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

/** Short label of what a model does: "report", "transcription, no timestamps"… */
export function modelCapabilityLabel(model: ProviderModelConfig): string {
  const parts: string[] = [];
  if (model.capabilities.includes('transcription')) {
    parts.push(model.timestamps === false ? 'transcription without timestamps' : 'transcription');
  }
  if (model.capabilities.includes('report')) parts.push('report');
  return parts.join(' + ');
}

/** What is wrong with a draft before it is sent, or null. */
export function draftProblem(draft: ProviderDraft, isNew: boolean): string | null {
  if (!draft.name.trim()) return 'Give the provider a name.';
  if (!draft.baseUrl.trim()) return 'Give the address of the API.';
  const models = draft.models.filter((model) => model.id.trim());
  if (models.length === 0) return 'Add at least one model.';
  const seen = new Set<string>();
  for (const model of models) {
    const id = model.id.trim();
    if (seen.has(id)) return `The model "${id}" is listed twice.`;
    seen.add(id);
    if (!model.transcription && !model.report) {
      return `Say what the model "${id}" is for: transcription, report or both.`;
    }
  }
  if (draft.keySource === 'env' && !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(draft.envName.trim())) {
    return 'Give the name of the environment variable that holds the key.';
  }
  if (draft.keySource === 'keychain' && isNew && !draft.keyValue.trim()) {
    return 'Paste the API key, or choose another key source.';
  }
  return null;
}
