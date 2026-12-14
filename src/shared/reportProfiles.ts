/**
 * Report profiles: reusable settings for writing a session report (the
 * instructions given to the model, the provider and model, the format and
 * the language).
 *
 * The instructions of the built-in "default" profile are the rules the app
 * has always used. A profile with the id "default" in providers.json
 * replaces it; removing that entry brings the built-in one back.
 */

import type { ProviderConfig, ReportProfileConfig } from './providerConfig';

export const DEFAULT_PROFILE_ID = 'default';

/** The rules of the analysis prompt, as written before profiles existed. */
export const DEFAULT_REPORT_PROMPT = `1. Preserve the user's voice. Quote their exact words. Never rephrase their observations.
2. Group related feedback. If the user mentions the same area multiple times, combine those into one item.
3. Match screenshots to feedback. Reference screenshots by their zero-based index in screenshotIndices.
4. Extract action items. For each feedback item, write a concrete one-sentence action a developer can take immediately.
5. Assign priority. Use Critical, High, Medium, or Low based on described severity.
6. Categorize. Use exactly one of: Bug, UX Issue, Performance, Suggestion, Question, Positive Note.
7. Write a concise two-to-three sentence summary.
8. Handle sparse input. If narration is short or absent, use screenshots. If both are absent, return an empty items array.
9. Respond with only the structured JSON result.`;

export const BUILT_IN_DEFAULT_PROFILE: ReportProfileConfig = Object.freeze({
  id: DEFAULT_PROFILE_ID,
  name: 'Default',
  prompt: DEFAULT_REPORT_PROMPT,
  format: 'markdown',
  language: 'en',
}) as ReportProfileConfig;

/** The default profile: the one in the file, or the built-in one. */
export function defaultProfile(config: Pick<ProviderConfig, 'profiles'>): ReportProfileConfig {
  return config.profiles.find((profile) => profile.id === DEFAULT_PROFILE_ID) ?? BUILT_IN_DEFAULT_PROFILE;
}

/** Whether providers.json replaces the built-in default profile. */
export function isDefaultProfileCustomized(config: Pick<ProviderConfig, 'profiles'>): boolean {
  return config.profiles.some((profile) => profile.id === DEFAULT_PROFILE_ID);
}

/** Every profile the app offers: the default one first, then the file's. */
export function effectiveProfiles(config: Pick<ProviderConfig, 'profiles'>): ReportProfileConfig[] {
  return [
    defaultProfile(config),
    ...config.profiles.filter((profile) => profile.id !== DEFAULT_PROFILE_ID),
  ];
}

export function findProfile(
  config: Pick<ProviderConfig, 'profiles'>,
  id: string,
): ReportProfileConfig | undefined {
  return effectiveProfiles(config).find((profile) => profile.id === id);
}

/**
 * The instructions of a profile. A profile without a prompt of its own uses
 * the prompt of the default profile.
 */
export function profileInstructions(
  profile: ReportProfileConfig,
  config: Pick<ProviderConfig, 'profiles'>,
): { prompt: string; language: string } {
  const prompt = profile.prompt?.trim() || defaultProfile(config).prompt?.trim() || DEFAULT_REPORT_PROMPT;
  return { prompt, language: profile.language || 'en' };
}
