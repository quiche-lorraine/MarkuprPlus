/**
 * Provider configuration file (providers.json in the user data directory).
 *
 * The file lists the generic transcription and report providers, and the
 * report profiles. It is edited from the app or by hand; both go through the
 * schema below. API keys never appear in it: a provider only names where its
 * key lives, in the system keychain or in an environment variable.
 */

import { z } from 'zod';
import { ANALYSIS_PROVIDERS } from './types';

export const PROVIDER_CONFIG_FILE_NAME = 'providers.json';
export const PROVIDER_CONFIG_VERSION = 1;

/** Prefix of the keychain entries that hold provider keys. */
export const PROVIDER_SECRET_PREFIX = 'provider:';

export const TRANSCRIPTION_PROVIDER_TYPES = ['openai-compatible', 'eden-ai'] as const;
export const REPORT_PROVIDER_TYPES = ['openai-compatible', 'eden-ai'] as const;
export const REPORT_FORMATS = ['markdown', 'json'] as const;
export type ReportFormat = typeof REPORT_FORMATS[number];

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const KEYCHAIN_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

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

function providerSchema<T extends readonly [string, ...string[]]>(types: T) {
  return z.object({
    id: idSchema,
    name: z.string().trim().min(1, 'A provider needs a name.').max(80),
    type: z.enum(types),
    baseUrl: baseUrlSchema,
    model: z.string().trim().min(1, 'A provider needs a model.').max(200),
    apiKey: apiKeyReferenceSchema.optional(),
  }).strict();
}

export const transcriptionProviderSchema = providerSchema(TRANSCRIPTION_PROVIDER_TYPES);
export const reportProviderSchema = providerSchema(REPORT_PROVIDER_TYPES);

export const reportProfileSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1, 'A profile needs a name.').max(80),
  /** Instructions added to the report prompt. */
  prompt: z.string().max(20_000).optional(),
  /** A provider from reportProviders, or a built-in analysis provider. */
  reportProvider: z.string().min(1).optional(),
  model: z.string().trim().min(1).max(200).optional(),
  format: z.enum(REPORT_FORMATS).default('markdown'),
  /** BCP 47 language tag of the report, such as "fr" or "en". */
  language: z
    .string()
    .regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/, 'Use a language tag such as "fr" or "en-GB".')
    .default('en'),
}).strict();

const BUILT_IN_REPORT_PROVIDERS = new Set<string>(ANALYSIS_PROVIDERS);

function addDuplicateIdIssues(
  items: ReadonlyArray<{ id: string }>,
  path: string,
  ctx: z.RefinementCtx,
): void {
  const seen = new Set<string>();
  items.forEach((item, index) => {
    if (seen.has(item.id)) {
      ctx.addIssue({
        code: 'custom',
        path: [path, index, 'id'],
        message: `The id "${item.id}" is used twice.`,
      });
    }
    seen.add(item.id);
  });
}

export const providerConfigSchema = z
  .object({
    $schema: z.string().optional(),
    version: z.literal(PROVIDER_CONFIG_VERSION, {
      error: `Only version ${PROVIDER_CONFIG_VERSION} is supported.`,
    }),
    transcriptionProviders: z.array(transcriptionProviderSchema).default([]),
    reportProviders: z.array(reportProviderSchema).default([]),
    profiles: z.array(reportProfileSchema).default([]),
  })
  .strict()
  .superRefine((config, ctx) => {
    addDuplicateIdIssues(config.transcriptionProviders, 'transcriptionProviders', ctx);
    addDuplicateIdIssues(config.reportProviders, 'reportProviders', ctx);
    addDuplicateIdIssues(config.profiles, 'profiles', ctx);

    const reportIds = new Set(config.reportProviders.map((provider) => provider.id));
    config.profiles.forEach((profile, index) => {
      const provider = profile.reportProvider;
      if (provider && !reportIds.has(provider) && !BUILT_IN_REPORT_PROVIDERS.has(provider)) {
        ctx.addIssue({
          code: 'custom',
          path: ['profiles', index, 'reportProvider'],
          message: `"${provider}" is neither a configured report provider nor a built-in one.`,
        });
      }
    });
  });

export type ApiKeyReference = z.infer<typeof apiKeyReferenceSchema>;
export type TranscriptionProviderConfig = z.infer<typeof transcriptionProviderSchema>;
export type ReportProviderConfig = z.infer<typeof reportProviderSchema>;
export type ReportProfileConfig = z.infer<typeof reportProfileSchema>;
export type ProviderConfig = z.infer<typeof providerConfigSchema>;

/** The two lists of the provider file that hold providers. */
export type ProviderKind = 'transcription' | 'report';

/** The result of the "Test connection" button. */
export interface ProviderConnectionTestResult {
  ok: boolean;
  /** What happened, without anything the provider sent back. */
  message: string;
}

export function createDefaultProviderConfig(): ProviderConfig {
  return {
    version: PROVIDER_CONFIG_VERSION,
    transcriptionProviders: [],
    reportProviders: [],
    profiles: [],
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

/**
 * Validates a configuration object. Returns the parsed configuration (with
 * defaults filled in) or the list of problems.
 */
export function validateProviderConfig(
  value: unknown,
): { ok: true; config: ProviderConfig } | { ok: false; issues: ProviderConfigIssue[] } {
  const result = providerConfigSchema.safeParse(value);
  if (result.success) {
    return { ok: true, config: result.data };
  }
  return {
    ok: false,
    issues: result.error.issues.map((issue) => ({
      location: formatPath(issue.path),
      message: issue.message,
    })),
  };
}

/** Parses and validates the text of the file. */
export function parseProviderConfigText(
  text: string,
): { ok: true; config: ProviderConfig } | { ok: false; issues: ProviderConfigIssue[] } {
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
  return validateProviderConfig(raw);
}

/** Keychain entry that holds the key named in a {"keychain": name} reference. */
export function providerSecretService(name: string): string {
  return `${PROVIDER_SECRET_PREFIX}${name}`;
}

export function isValidProviderSecretName(name: unknown): name is string {
  return typeof name === 'string' && KEYCHAIN_NAME_PATTERN.test(name);
}
