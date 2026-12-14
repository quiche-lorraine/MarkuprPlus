/**
 * Form logic of the report profiles in Settings > Providers: turns a profile
 * into form fields and back, and edits the profiles of providers.json. Kept
 * free of React so it can be tested on its own.
 */

import {
  modelsFor,
  providersFor,
  type ProviderConfig,
  type ReportFormat,
  type ReportProfileConfig,
} from '../../../shared/providerConfig';
import { ANALYSIS_PROVIDERS } from '../../../shared/types';
import {
  DEFAULT_PROFILE_ID,
  DEFAULT_REPORT_PROMPT,
  defaultProfile,
} from '../../../shared/reportProfiles';
import { slugify, uniqueId } from './providerForm';

export interface ProfileDraft {
  /** Empty for a new profile: derived from the name when saved. */
  id: string;
  name: string;
  /** Empty: the report service chooses when the report is written. */
  reportProvider: string;
  /** Empty: the provider's default (or first report) model. */
  model: string;
  format: ReportFormat;
  language: string;
  prompt: string;
}

export const FORMAT_LABELS: Record<ReportFormat, string> = {
  markdown: 'Markdown report',
  json: 'Markdown and JSON reports',
};

const LANGUAGE_TAG = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;

/** The prompt a profile follows when it has none: the default profile's. */
export function inheritedPrompt(config: Pick<ProviderConfig, 'profiles'>): string {
  return defaultProfile(config).prompt?.trim() || DEFAULT_REPORT_PROMPT;
}

export function emptyProfileDraft(config: Pick<ProviderConfig, 'profiles'>): ProfileDraft {
  return {
    id: '',
    name: '',
    reportProvider: '',
    model: '',
    format: 'markdown',
    language: 'en',
    prompt: inheritedPrompt(config),
  };
}

export function draftFromProfile(
  profile: ReportProfileConfig,
  config: Pick<ProviderConfig, 'profiles'>,
): ProfileDraft {
  const fallback = profile.id === DEFAULT_PROFILE_ID ? DEFAULT_REPORT_PROMPT : inheritedPrompt(config);
  return {
    id: profile.id,
    name: profile.name,
    reportProvider: profile.model?.provider ?? '',
    model: profile.model?.model ?? '',
    format: profile.format,
    language: profile.language,
    prompt: profile.prompt?.trim() || fallback,
  };
}

/**
 * The entry written to the file. A prompt left as the one it would inherit
 * is not written, so the profile keeps following the default profile.
 */
export function profileFromDraft(draft: ProfileDraft, config: ProviderConfig): ReportProfileConfig {
  const isDefault = draft.id === DEFAULT_PROFILE_ID;
  const taken = new Set([DEFAULT_PROFILE_ID, ...config.profiles.map((profile) => profile.id)]);
  const id = draft.id || uniqueId(slugify(draft.name), taken);
  const inherited = isDefault ? DEFAULT_REPORT_PROMPT : inheritedPrompt(config);
  const prompt = draft.prompt.trim();
  return {
    id,
    name: draft.name.trim(),
    ...(prompt && prompt !== inherited.trim() ? { prompt } : {}),
    ...(draft.reportProvider
      ? { model: { provider: draft.reportProvider, ...(draft.model.trim() ? { model: draft.model.trim() } : {}) } }
      : {}),
    format: draft.format,
    language: draft.language.trim(),
  };
}

/** Adds the profile, or replaces the one with the same id. */
export function withProfile(config: ProviderConfig, profile: ReportProfileConfig): ProviderConfig {
  const index = config.profiles.findIndex((candidate) => candidate.id === profile.id);
  const profiles = index === -1
    ? [...config.profiles, profile]
    : config.profiles.map((candidate, position) => (position === index ? profile : candidate));
  return { ...config, profiles };
}

/** Removes a profile; for the default one, brings the built-in one back. */
export function withoutProfile(config: ProviderConfig, id: string): ProviderConfig {
  return { ...config, profiles: config.profiles.filter((profile) => profile.id !== id) };
}

/** What is wrong with a draft before it is sent, or null. */
export function profileDraftProblem(draft: ProfileDraft): string | null {
  if (!draft.name.trim()) return 'Give the profile a name.';
  if (!LANGUAGE_TAG.test(draft.language.trim())) return 'Give a language tag such as "fr" or "en-GB".';
  if (draft.prompt.length > 20_000) return 'The instructions are too long (20,000 characters at most).';
  if (draft.model.trim().length > 200) return 'The model name is too long.';
  return null;
}

export interface ProfileProviderOption {
  value: string;
  label: string;
  /** Suggested models: a declared provider's report models. */
  models: string[];
}

/** Providers a profile can name: the declared ones, then the built-in ones. */
export function profileProviderOptions(
  config: Pick<ProviderConfig, 'providers'>,
  builtInNames: Record<string, string>,
): ProfileProviderOption[] {
  return [
    { value: '', label: 'Report service (Providers > Services)', models: [] },
    ...providersFor(config, 'report').map((provider) => ({
      value: provider.id,
      label: provider.name,
      models: modelsFor(provider, 'report').map((model) => model.id),
    })),
    ...ANALYSIS_PROVIDERS.map((id) => ({ value: id, label: builtInNames[id] ?? id, models: [] })),
  ];
}

/** One line describing a profile in the list. */
export function profileSummary(
  profile: ReportProfileConfig,
  options: readonly ProfileProviderOption[],
): string {
  const ref = profile.model;
  const provider = ref
    ? options.find((option) => option.value === ref.provider)?.label ?? ref.provider
    : 'Report service';
  return [
    provider,
    ref?.model,
    `language ${profile.language}`,
    profile.format === 'json' ? 'JSON too' : null,
    instructionsLabel(profile),
  ].filter(Boolean).join(' · ');
}

function instructionsLabel(profile: ReportProfileConfig): string {
  const prompt = profile.prompt?.trim();
  if (profile.id === DEFAULT_PROFILE_ID) {
    return prompt && prompt !== DEFAULT_REPORT_PROMPT ? 'edited instructions' : 'built-in instructions';
  }
  return prompt ? 'own instructions' : 'default profile instructions';
}
