/**
 * Provider configuration file (providers.json in the user data directory).
 *
 * Version 2 separates three things:
 * - providers: an API declared once (type, address, where its key lives) with
 *   the models it offers and what each model can do;
 * - services: what the app does with models (transcription, report), each
 *   with a primary model and ordered fallbacks;
 * - report profiles, which can name the model that writes their report.
 *
 * Built-in providers (local Whisper, the coding-agent CLIs, Ollama, LM Studio
 * and Local Rules) are not declared: services name them by
 * their id. The file is edited from the app or by hand; both go through the
 * schema below. API keys never appear in it: a provider only names where its
 * key lives, in the system keychain or in an environment variable.
 *
 * A version 1 file (separate transcription and report provider lists, one
 * model each) is converted when it is read, and so is a file that names the
 * former built-in "anthropic-api" report provider (see adoptBuiltInAnthropic).
 */

import { z } from 'zod';
import {
  ANALYSIS_PROVIDERS,
  LOCAL_WHISPER_PROVIDER_ID,
  isLocalWhisperModel,
} from './types';

export const PROVIDER_CONFIG_FILE_NAME = 'providers.json';
export const PROVIDER_CONFIG_VERSION = 2;

/** Prefix of the keychain entries that hold provider keys. */
export const PROVIDER_SECRET_PREFIX = 'provider:';

export const PROVIDER_TYPES = ['openai-compatible', 'eden-ai', 'anthropic'] as const;
export type ProviderType = typeof PROVIDER_TYPES[number];
/** @deprecated Version 1 names; both lists now share PROVIDER_TYPES. */
export const TRANSCRIPTION_PROVIDER_TYPES = PROVIDER_TYPES;
/** @deprecated Version 1 names; both lists now share PROVIDER_TYPES. */
export const REPORT_PROVIDER_TYPES = PROVIDER_TYPES;
export const MODEL_CAPABILITIES = ['transcription', 'report'] as const;
export type ModelCapability = typeof MODEL_CAPABILITIES[number];
/** The services of the app; each one uses models with the same capability. */
export const SERVICE_KINDS = MODEL_CAPABILITIES;
export type ServiceKind = ModelCapability;
export const MAX_SERVICE_FALLBACKS = 5;
export const REPORT_FORMATS = ['markdown', 'json'] as const;
export type ReportFormat = typeof REPORT_FORMATS[number];

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const KEYCHAIN_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** The Anthropic Messages API: report models only, it does not transcribe. */
export const ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
export const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-4-5-20250929';
/** The keychain name of the key saved in the Anthropic field of earlier versions. */
export const ANTHROPIC_SECRET_NAME = 'anthropic';
/** The report provider earlier versions had built in. */
export const LEGACY_ANTHROPIC_PROVIDER = 'anthropic-api';

/** Providers the app knows without a declaration, by the service they serve. */
export const BUILT_IN_TRANSCRIPTION_PROVIDERS: readonly string[] = [LOCAL_WHISPER_PROVIDER_ID];
export const BUILT_IN_REPORT_PROVIDERS: readonly string[] = ANALYSIS_PROVIDERS;
const BUILT_IN_PROVIDER_IDS = new Set<string>([
  ...BUILT_IN_TRANSCRIPTION_PROVIDERS,
  ...BUILT_IN_REPORT_PROVIDERS,
]);

export function isBuiltInProviderId(id: string): boolean {
  return BUILT_IN_PROVIDER_IDS.has(id);
}

export function isBuiltInProviderFor(service: ServiceKind, id: string): boolean {
  return (service === 'transcription' ? BUILT_IN_TRANSCRIPTION_PROVIDERS : BUILT_IN_REPORT_PROVIDERS).includes(id);
}

const idSchema = z
  .string()
  .regex(ID_PATTERN, 'Use lowercase letters, digits, ".", "_" or "-" (at most 64 characters).');

const PLAINTEXT_KEY_MESSAGE =
  'API keys are never stored in this file. Use {"keychain": "<name>"} for a key saved in the app, ' +
  'or {"env": "<VARIABLE>"} for an environment variable.';

export const apiKeyReferenceSchema = z.union(
  [
    z.object({
      keychain: z
        .string()
        .regex(KEYCHAIN_NAME_PATTERN, 'A keychain name uses letters, digits, ".", "_" or "-".'),
    }).strict(),
    z.object({
      env: z
        .string()
        .regex(ENV_NAME_PATTERN, 'An environment variable name uses letters, digits and "_".'),
    }).strict(),
  ],
  { error: PLAINTEXT_KEY_MESSAGE },
);

const baseUrlSchema = z
  .string()
  .refine((value) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return false;
    }
    if (url.protocol === 'https:') return true;
    return url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname);
  }, 'Use an https:// address (http:// is accepted only for localhost).');

const modelIdSchema = z.string().trim().min(1, 'A model needs a name.').max(200);

export const providerModelSchema = z.object({
  /** The model name the API expects, such as "whisper-1" or "anthropic/claude-sonnet-4". */
  id: modelIdSchema,
  /** A label shown in the app; the id when absent. */
  name: z.string().trim().min(1).max(120).optional(),
  capabilities: z
    .array(z.enum(MODEL_CAPABILITIES))
    .min(1, 'Say what the model can do: "transcription", "report" or both.'),
  /**
   * For transcription: false when the model returns text without timestamps,
   * so screenshots cannot be placed on the moment they were spoken about.
   */
  timestamps: z.boolean().optional(),
}).strict();

export const providerSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1, 'A provider needs a name.').max(80),
  type: z.enum(PROVIDER_TYPES),
  baseUrl: baseUrlSchema,
  apiKey: apiKeyReferenceSchema.optional(),
  models: z.array(providerModelSchema).min(1, 'A provider needs at least one model.'),
}).strict().superRefine((provider, ctx) => {
  if (provider.type !== 'anthropic') return;
  provider.models.forEach((model, index) => {
    if (model.capabilities.includes('transcription')) {
      ctx.addIssue({
        code: 'custom',
        path: ['models', index, 'capabilities'],
        message: 'The Anthropic API does not transcribe: use this model for reports only.',
      });
    }
  });
});

/** A model of a provider: a declared provider's id, or a built-in one. */
export const modelRefSchema = z.object({
  provider: z.string().min(1).max(64),
  /** The model; the provider's default (or first suitable) model when absent. */
  model: modelIdSchema.optional(),
}).strict();

export const serviceSchema = z.object({
  primary: modelRefSchema,
  fallbacks: z
    .array(modelRefSchema)
    .max(MAX_SERVICE_FALLBACKS, `At most ${MAX_SERVICE_FALLBACKS} fallbacks.`)
    .default([]),
}).strict();

export const reportProfileSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1, 'A profile needs a name.').max(80),
  /** Instructions added to the report prompt. */
  prompt: z.string().max(20_000).optional(),
  /** The model that writes this profile's reports; the report service when absent. */
  model: modelRefSchema.optional(),
  format: z.enum(REPORT_FORMATS).default('markdown'),
  /** BCP 47 language tag of the report, such as "fr" or "en". */
  language: z
    .string()
    .regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/, 'Use a language tag such as "fr" or "en-GB".')
    .default('en'),
}).strict();

function addDuplicateIdIssues(
  items: ReadonlyArray<{ id: string }>,
  path: ReadonlyArray<PropertyKey>,
  ctx: z.RefinementCtx,
  what = 'id',
): void {
  const seen = new Set<string>();
  items.forEach((item, index) => {
    if (seen.has(item.id)) {
      ctx.addIssue({
        code: 'custom',
        path: [...path, index, 'id'],
        message: `The ${what} "${item.id}" is used twice.`,
      });
    }
    seen.add(item.id);
  });
}

type ModelRef = z.infer<typeof modelRefSchema>;
type Provider = z.infer<typeof providerSchema>;

/** Why a model reference cannot serve a service, or null when it can. */
export function modelRefProblem(
  providers: ReadonlyArray<Provider>,
  service: ServiceKind,
  ref: ModelRef,
): string | null {
  if (isBuiltInProviderFor(service, ref.provider)) {
    if (ref.provider === LOCAL_WHISPER_PROVIDER_ID && ref.model !== undefined && !isLocalWhisperModel(ref.model)) {
      return `"${ref.model}" is not a local Whisper model.`;
    }
    return null;
  }
  const provider = providers.find((entry) => entry.id === ref.provider);
  if (!provider) {
    return isBuiltInProviderId(ref.provider)
      ? `"${ref.provider}" cannot do ${service}.`
      : `"${ref.provider}" is neither a provider of this file nor a built-in one.`;
  }
  if (ref.model === undefined) {
    return provider.models.some((model) => model.capabilities.includes(service))
      ? null
      : `${provider.name} has no model for ${service}.`;
  }
  const model = provider.models.find((entry) => entry.id === ref.model);
  if (!model) return `${provider.name} has no model "${ref.model}".`;
  if (!model.capabilities.includes(service)) return `The model "${ref.model}" of ${provider.name} cannot do ${service}.`;
  return null;
}

export const providerConfigSchema = z
  .object({
    $schema: z.string().optional(),
    version: z.literal(PROVIDER_CONFIG_VERSION, {
      error: `Only versions 1 and ${PROVIDER_CONFIG_VERSION} are supported.`,
    }),
    providers: z.array(providerSchema).default([]),
    services: z.object({
      transcription: serviceSchema.optional(),
      report: serviceSchema.optional(),
    }).strict().default({}),
    profiles: z.array(reportProfileSchema).default([]),
  })
  .strict()
  .superRefine((config, ctx) => {
    addDuplicateIdIssues(config.providers, ['providers'], ctx);
    addDuplicateIdIssues(config.profiles, ['profiles'], ctx);
    config.providers.forEach((provider, index) => {
      if (isBuiltInProviderId(provider.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['providers', index, 'id'],
          message: `"${provider.id}" is the id of a built-in provider; choose another one.`,
        });
      }
      addDuplicateIdIssues(provider.models, ['providers', index, 'models'], ctx, 'model');
    });

    for (const service of SERVICE_KINDS) {
      const entry = config.services[service];
      if (!entry) continue;
      [entry.primary, ...entry.fallbacks].forEach((ref, position) => {
        const problem = modelRefProblem(config.providers, service, ref);
        if (problem) {
          ctx.addIssue({
            code: 'custom',
            path: position === 0
              ? ['services', service, 'primary']
              : ['services', service, 'fallbacks', position - 1],
            message: problem,
          });
        }
      });
    }

    config.profiles.forEach((profile, index) => {
      if (!profile.model) return;
      const problem = modelRefProblem(config.providers, 'report', profile.model);
      if (problem) {
        ctx.addIssue({ code: 'custom', path: ['profiles', index, 'model'], message: problem });
      }
    });
  });

export type ApiKeyReference = z.infer<typeof apiKeyReferenceSchema>;
export type ProviderModelConfig = z.infer<typeof providerModelSchema>;
export type ProviderEntryConfig = z.infer<typeof providerSchema>;
export type ModelRefConfig = z.infer<typeof modelRefSchema>;
export type ServiceConfig = z.infer<typeof serviceSchema>;
export type ReportProfileConfig = z.infer<typeof reportProfileSchema>;
export type ProviderConfig = z.infer<typeof providerConfigSchema>;
/** The service a provider model is tested for. */
export type ProviderKind = ServiceKind;

/**
 * One model of a declared provider, with what is needed to call it. This is
 * what the transcription and report clients receive.
 */
export interface ProviderModelEndpoint {
  /** The provider's id. */
  id: string;
  /** The provider's name. */
  name: string;
  type: ProviderType;
  baseUrl: string;
  apiKey?: ApiKeyReference;
  /** The model name sent to the API. */
  model: string;
}

/** A model a transcription client calls. */
export type TranscriptionProviderConfig = ProviderModelEndpoint;
/** A model a report client calls. */
export type ReportProviderConfig = ProviderModelEndpoint;

/** The result of the "Test connection" button. */
export interface ProviderConnectionTestResult {
  ok: boolean;
  /** What happened, without anything the provider sent back. */
  message: string;
}

/** What the app uses when the file names no model for a service. */
export const DEFAULT_SERVICES: Readonly<Record<ServiceKind, ServiceConfig>> = Object.freeze({
  transcription: { primary: { provider: LOCAL_WHISPER_PROVIDER_ID }, fallbacks: [] },
  report: { primary: { provider: 'rules' }, fallbacks: [] },
});

export function createDefaultProviderConfig(): ProviderConfig {
  return {
    version: PROVIDER_CONFIG_VERSION,
    providers: [],
    services: {},
    profiles: [],
  };
}

/** The service as configured, or the app's default for it. */
export function serviceConfig(config: Pick<ProviderConfig, 'services'>, service: ServiceKind): ServiceConfig {
  return config.services[service] ?? DEFAULT_SERVICES[service];
}

/** The models a service tries, in order: the primary, then the fallbacks. */
export function serviceChain(config: Pick<ProviderConfig, 'services'>, service: ServiceKind): ModelRefConfig[] {
  const entry = serviceConfig(config, service);
  return [entry.primary, ...entry.fallbacks];
}

/** The models of a declared provider that can do a service. */
export function modelsFor(provider: ProviderEntryConfig, service: ServiceKind): ProviderModelConfig[] {
  return provider.models.filter((model) => model.capabilities.includes(service));
}

/** The declared providers that have at least one model for a service. */
export function providersFor(config: Pick<ProviderConfig, 'providers'>, service: ServiceKind): ProviderEntryConfig[] {
  return config.providers.filter((provider) => modelsFor(provider, service).length > 0);
}

/**
 * The provider and model a reference names, for a declared provider.
 * Returns null for a built-in provider; throws when the reference is broken.
 */
export function resolveModelEndpoint(
  config: Pick<ProviderConfig, 'providers'>,
  service: ServiceKind,
  ref: ModelRefConfig,
): ProviderModelEndpoint | null {
  if (isBuiltInProviderFor(service, ref.provider)) return null;
  const problem = modelRefProblem(config.providers, service, ref);
  if (problem) throw new Error(problem);
  const provider = config.providers.find((entry) => entry.id === ref.provider) as ProviderEntryConfig;
  const model = ref.model ?? modelsFor(provider, service)[0].id;
  return endpointOf(provider, model);
}

export function endpointOf(provider: ProviderEntryConfig, model: string): ProviderModelEndpoint {
  return {
    id: provider.id,
    name: provider.name,
    type: provider.type,
    baseUrl: provider.baseUrl,
    ...(provider.apiKey ? { apiKey: provider.apiKey } : {}),
    model,
  };
}

/** Whether two references name the same model. */
export function sameModelRef(a: ModelRefConfig | undefined, b: ModelRefConfig | undefined): boolean {
  return !!a && !!b && a.provider === b.provider && (a.model ?? '') === (b.model ?? '');
}

// =============================================================================
// Version 1
// =============================================================================

const v1ProviderSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1, 'A provider needs a name.').max(80),
  type: z.enum(PROVIDER_TYPES),
  baseUrl: baseUrlSchema,
  model: modelIdSchema,
  apiKey: apiKeyReferenceSchema.optional(),
}).strict();

const v1ConfigSchema = z
  .object({
    $schema: z.string().optional(),
    version: z.literal(1),
    transcriptionProviders: z.array(v1ProviderSchema).default([]),
    reportProviders: z.array(v1ProviderSchema).default([]),
    profiles: z.array(z.object({
      id: idSchema,
      name: z.string().trim().min(1, 'A profile needs a name.').max(80),
      prompt: z.string().max(20_000).optional(),
      reportProvider: z.string().min(1).optional(),
      model: modelIdSchema.optional(),
      format: z.enum(REPORT_FORMATS).default('markdown'),
      language: reportProfileSchema.shape.language,
    }).strict()).default([]),
  })
  .strict()
  .superRefine((config, ctx) => {
    addDuplicateIdIssues(config.transcriptionProviders, ['transcriptionProviders'], ctx);
    addDuplicateIdIssues(config.reportProviders, ['reportProviders'], ctx);
    addDuplicateIdIssues(config.profiles, ['profiles'], ctx);
  });

type V1Config = z.infer<typeof v1ConfigSchema>;
type V1Provider = z.infer<typeof v1ProviderSchema>;

/**
 * What a version 1 install selected in its settings, so the services of the
 * converted file keep doing what the app did.
 */
export interface LegacyServiceSelection {
  /** The transcriptionProvider setting: "local-whisper" or a provider id. */
  transcriptionProvider?: string;
  /** The analysisProvider setting: a built-in id or "report:<id>". */
  analysisProvider?: string;
  /** The analysisModelsByProvider setting. */
  analysisModels?: Readonly<Record<string, string | undefined>>;
}

function sameEndpoint(a: V1Provider, b: V1Provider): boolean {
  return a.type === b.type
    && a.baseUrl.replace(/\/+$/, '') === b.baseUrl.replace(/\/+$/, '')
    && JSON.stringify(a.apiKey ?? null) === JSON.stringify(b.apiKey ?? null);
}

export function freeId(base: string, taken: ReadonlySet<string>): string {
  const stem = base.slice(0, 56);
  let candidate = stem;
  for (let index = 2; taken.has(candidate) || isBuiltInProviderId(candidate); index++) {
    candidate = `${stem}-${index}`;
  }
  return candidate;
}

/**
 * Converts a valid version 1 configuration. Transcription and report entries
 * with the same id and the same endpoint become one provider; otherwise the
 * report entry gets a new id, and references to it follow.
 */
export function migrateProviderConfigV1(
  v1: V1Config,
  legacy: LegacyServiceSelection = {},
): ProviderConfig {
  const providers: ProviderEntryConfig[] = [];
  const taken = new Set<string>();
  const transcriptionIds = new Map<string, string>();
  const reportIds = new Map<string, string>();

  const add = (entry: V1Provider, capability: ModelCapability, ids: Map<string, string>) => {
    const existing = providers.find((provider) => provider.id === entry.id);
    if (existing && sameEndpoint({ ...existing, model: entry.model } as V1Provider, entry)) {
      const model = existing.models.find((candidate) => candidate.id === entry.model);
      if (model) {
        if (!model.capabilities.includes(capability)) model.capabilities.push(capability);
      } else {
        existing.models.push({ id: entry.model, capabilities: [capability] });
      }
      ids.set(entry.id, existing.id);
      return;
    }
    const id = taken.has(entry.id) || isBuiltInProviderId(entry.id)
      ? freeId(`${entry.id}-${capability}`, taken)
      : entry.id;
    taken.add(id);
    ids.set(entry.id, id);
    providers.push({
      id,
      name: entry.name,
      type: entry.type,
      baseUrl: entry.baseUrl,
      ...(entry.apiKey ? { apiKey: entry.apiKey } : {}),
      models: [{ id: entry.model, capabilities: [capability] }],
    });
  };
  v1.transcriptionProviders.forEach((entry) => add(entry, 'transcription', transcriptionIds));
  v1.reportProviders.forEach((entry) => add(entry, 'report', reportIds));

  const v1Report = (id: string) => v1.reportProviders.find((entry) => entry.id === id);
  const reportRef = (provider: string | undefined, model: string | undefined): ModelRefConfig | undefined => {
    if (!provider) return undefined;
    const configured = provider.startsWith('report:') ? provider.slice('report:'.length) : provider;
    if (reportIds.has(configured) && (provider.startsWith('report:') || !isBuiltInProviderId(provider))) {
      return { provider: reportIds.get(configured) as string, model: model ?? v1Report(configured)?.model };
    }
    // The retired built-in Anthropic API is kept here; adoptBuiltInAnthropic declares it next.
    if (BUILT_IN_REPORT_PROVIDERS.includes(provider) || provider === LEGACY_ANTHROPIC_PROVIDER) {
      return model ? { provider, model } : { provider };
    }
    return undefined;
  };

  const services: ProviderConfig['services'] = {};
  const transcription = legacy.transcriptionProvider;
  if (transcription === LOCAL_WHISPER_PROVIDER_ID) {
    services.transcription = { primary: { provider: LOCAL_WHISPER_PROVIDER_ID }, fallbacks: [] };
  } else if (transcription && transcriptionIds.has(transcription)) {
    const entry = v1.transcriptionProviders.find((candidate) => candidate.id === transcription) as V1Provider;
    services.transcription = {
      primary: { provider: transcriptionIds.get(transcription) as string, model: entry.model },
      fallbacks: [],
    };
  }
  if (legacy.analysisProvider) {
    const configured = legacy.analysisProvider.startsWith('report:');
    const ref = reportRef(
      legacy.analysisProvider,
      configured ? undefined : legacy.analysisModels?.[legacy.analysisProvider]?.trim() || undefined,
    );
    if (ref) services.report = { primary: ref, fallbacks: [] };
  }

  const profiles: ReportProfileConfig[] = v1.profiles.map((profile) => {
    const model = reportRef(profile.reportProvider, profile.model);
    return {
      id: profile.id,
      name: profile.name,
      ...(profile.prompt !== undefined ? { prompt: profile.prompt } : {}),
      ...(model ? { model } : {}),
      format: profile.format,
      language: profile.language,
    };
  });

  return {
    ...(v1.$schema ? { $schema: v1.$schema } : {}),
    version: PROVIDER_CONFIG_VERSION,
    providers,
    services,
    profiles,
  };
}

/** One problem found in the file, with where it is. */
export interface ProviderConfigIssue {
  /** Where the problem is, such as "reportProviders[0].apiKey", or "line 4, column 7". */
  location: string;
  message: string;
}

/** What the app knows about the file. */
export interface ProviderConfigState {
  /** Absolute path of the file. */
  path: string;
  /** The configuration in use: the file's, or the last valid one when the file is invalid. */
  config: ProviderConfig;
  /** Problems in the file as it is on disk; empty when it is valid. */
  issues: ProviderConfigIssue[];
}

export type ProviderConfigSaveResult =
  | { success: true; state: ProviderConfigState }
  | { success: false; issues: ProviderConfigIssue[] };

function formatPath(path: ReadonlyArray<PropertyKey>): string {
  let out = '';
  for (const part of path) {
    if (typeof part === 'number') {
      out += `[${part}]`;
    } else {
      out += out ? `.${String(part)}` : String(part);
    }
  }
  return out || '(root)';
}

function lineAndColumn(text: string, offset: number): string {
  const before = text.slice(0, offset);
  const line = before.split('\n').length;
  const column = offset - before.lastIndexOf('\n');
  return `line ${line}, column ${column}`;
}

export type ProviderConfigValidation =
  | { ok: true; config: ProviderConfig; /** The value was a version 1 file, now converted. */ migrated: boolean }
  | { ok: false; issues: ProviderConfigIssue[] };

function issuesOf(error: z.ZodError): ProviderConfigIssue[] {
  return error.issues.map((issue) => ({
    location: formatPath(issue.path),
    message: issue.message,
  }));
}

/** A declared Anthropic provider whose key is the one saved by earlier versions. */
export function anthropicProviderEntry(id: string, models: string[]): ProviderEntryConfig {
  return {
    id,
    name: 'Anthropic',
    type: 'anthropic',
    baseUrl: ANTHROPIC_BASE_URL,
    apiKey: { keychain: ANTHROPIC_SECRET_NAME },
    models: models.map((model) => ({ id: model, capabilities: ['report'] })),
  };
}

type LooseRef = { provider?: unknown; model?: unknown };
type LooseConfig = {
  providers?: Array<{ id?: unknown; type?: unknown; models?: Array<{ id?: unknown; capabilities?: unknown }> }>;
  services?: { report?: { primary?: LooseRef; fallbacks?: LooseRef[] } };
  profiles?: Array<{ model?: LooseRef }>;
};

/**
 * The built-in "anthropic-api" report provider became a declared provider of
 * type "anthropic". References to it move to the file's Anthropic provider,
 * which is added when there is none, with the models they name. Anything that
 * is not shaped as expected is left for the schema to report.
 */
export function adoptBuiltInAnthropic(value: unknown, legacyModel?: string): { value: unknown; changed: boolean } {
  if (!value || typeof value !== 'object') return { value, changed: false };
  const config = structuredClone(value) as LooseConfig;
  const report = config.services?.report;
  const refs = [
    report?.primary,
    ...(Array.isArray(report?.fallbacks) ? report.fallbacks : []),
    ...(Array.isArray(config.profiles) ? config.profiles.map((profile) => profile?.model) : []),
  ].filter((ref): ref is LooseRef => !!ref && typeof ref === 'object' && ref.provider === LEGACY_ANTHROPIC_PROVIDER);
  if (refs.length === 0) return { value, changed: false };

  const providers = Array.isArray(config.providers) ? config.providers : (config.providers = []);
  let provider = providers.find((entry) => entry?.type === 'anthropic');
  if (!provider) {
    const taken = new Set(providers.map((entry) => String(entry?.id)));
    const fallback = legacyModel?.trim() || DEFAULT_ANTHROPIC_MODEL;
    provider = anthropicProviderEntry(freeId('anthropic', taken), [fallback]);
    providers.push(provider);
  }
  const models = Array.isArray(provider.models) ? provider.models : (provider.models = []);
  for (const ref of refs) {
    ref.provider = provider.id;
    const model = typeof ref.model === 'string' ? ref.model.trim() : '';
    if (!model) {
      delete ref.model;
    } else if (!models.some((entry) => entry?.id === model)) {
      models.push({ id: model, capabilities: ['report'] });
    }
  }
  return { value: config, changed: true };
}

function isVersion1(value: unknown): boolean {
  return !!value && typeof value === 'object' && (value as { version?: unknown }).version === 1;
}

/**
 * Validates a configuration object. Returns the parsed configuration (with
 * defaults filled in) or the list of problems. A version 1 configuration is
 * converted, using the settings of that install to fill in the services.
 */
export function validateProviderConfig(
  value: unknown,
  legacy?: LegacyServiceSelection,
): ProviderConfigValidation {
  const legacyModel = legacy?.analysisModels?.[LEGACY_ANTHROPIC_PROVIDER];
  if (isVersion1(value)) {
    const v1 = v1ConfigSchema.safeParse(value);
    if (!v1.success) return { ok: false, issues: issuesOf(v1.error) };
    const converted = providerConfigSchema.safeParse(
      adoptBuiltInAnthropic(migrateProviderConfigV1(v1.data, legacy), legacyModel).value,
    );
    if (!converted.success) {
      // A legacy selection that no longer fits is dropped rather than blocking the file.
      const withoutServices = providerConfigSchema.safeParse(migrateProviderConfigV1(v1.data));
      if (!withoutServices.success) return { ok: false, issues: issuesOf(withoutServices.error) };
      return { ok: true, config: withoutServices.data, migrated: true };
    }
    return { ok: true, config: converted.data, migrated: true };
  }
  const adopted = adoptBuiltInAnthropic(value, legacyModel);
  const result = providerConfigSchema.safeParse(adopted.value);
  if (result.success) {
    return { ok: true, config: result.data, migrated: adopted.changed };
  }
  return { ok: false, issues: issuesOf(result.error) };
}

/** Parses and validates the text of the file. */
export function parseProviderConfigText(
  text: string,
  legacy?: LegacyServiceSelection,
): ProviderConfigValidation {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const position = /position (\d+)/.exec(message);
    return {
      ok: false,
      issues: [{
        location: position ? lineAndColumn(text, Number(position[1])) : '(file)',
        message: `The file is not valid JSON: ${message}`,
      }],
    };
  }
  return validateProviderConfig(raw, legacy);
}

/** Keychain entry that holds the key named in a {"keychain": name} reference. */
export function providerSecretService(name: string): string {
  return `${PROVIDER_SECRET_PREFIX}${name}`;
}

export function isValidProviderSecretName(name: unknown): name is string {
  return typeof name === 'string' && KEYCHAIN_NAME_PATTERN.test(name);
}
