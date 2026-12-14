import { describe, expect, it } from 'vitest';
import {
  BUILT_IN_DEFAULT_PROFILE,
  DEFAULT_REPORT_PROMPT,
  defaultProfile,
  effectiveProfiles,
  findProfile,
  isDefaultProfileCustomized,
  profileInstructions,
} from '../../src/shared/reportProfiles';
import { providerConfigSchema, type ProviderConfig } from '../../src/shared/providerConfig';

function config(profiles: unknown[]): ProviderConfig {
  return providerConfigSchema.parse({ version: 2, profiles });
}

describe('report profiles', () => {
  it('offers the built-in default profile when the file has none', () => {
    const empty = config([]);
    expect(defaultProfile(empty)).toBe(BUILT_IN_DEFAULT_PROFILE);
    expect(isDefaultProfileCustomized(empty)).toBe(false);
    expect(effectiveProfiles(empty).map((profile) => profile.id)).toEqual(['default']);
    expect(profileInstructions(defaultProfile(empty), empty)).toEqual({ prompt: DEFAULT_REPORT_PROMPT, language: 'en' });
  });

  it('lets the file replace the default profile and lists it first', () => {
    const edited = config([
      { id: 'playtest', name: 'Playtest', language: 'fr' },
      { id: 'default', name: 'Studio default', prompt: 'Only list bugs.' },
    ]);
    expect(isDefaultProfileCustomized(edited)).toBe(true);
    expect(effectiveProfiles(edited).map((profile) => profile.name)).toEqual(['Studio default', 'Playtest']);
    expect(findProfile(edited, 'default')?.prompt).toBe('Only list bugs.');
  });

  it('gives a profile without a prompt the default profile prompt', () => {
    const edited = config([
      { id: 'default', name: 'Default', prompt: 'Only list bugs.' },
      { id: 'playtest', name: 'Playtest', language: 'fr' },
      { id: 'ux', name: 'UX', prompt: 'Only list UX issues.' },
    ]);
    expect(profileInstructions(findProfile(edited, 'playtest')!, edited)).toEqual({ prompt: 'Only list bugs.', language: 'fr' });
    expect(profileInstructions(findProfile(edited, 'ux')!, edited).prompt).toBe('Only list UX issues.');
    const noPrompt = config([{ id: 'default', name: 'Default' }]);
    expect(profileInstructions(defaultProfile(noPrompt), noPrompt).prompt).toBe(DEFAULT_REPORT_PROMPT);
  });
});
