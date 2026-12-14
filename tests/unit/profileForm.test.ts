import { describe, expect, it } from 'vitest';
import {
  draftFromProfile,
  emptyProfileDraft,
  profileDraftProblem,
  profileFromDraft,
  profileProviderOptions,
  profileSummary,
  withProfile,
  withoutProfile,
} from '../../src/renderer/components/settings/profileForm';
import { DEFAULT_REPORT_PROMPT, BUILT_IN_DEFAULT_PROFILE } from '../../src/shared/reportProfiles';
import { providerConfigSchema, type ProviderConfig } from '../../src/shared/providerConfig';

function config(value: Record<string, unknown> = {}): ProviderConfig {
  return providerConfigSchema.parse({ version: 2, ...value });
}

describe('profile form', () => {
  it('creates a profile with an id from its name and no copy of the inherited prompt', () => {
    const base = config({ profiles: [{ id: 'playtest', name: 'Playtest' }] });
    const draft = { ...emptyProfileDraft(base), name: 'Playtest', language: 'fr', format: 'json' as const };
    expect(draft.prompt).toBe(DEFAULT_REPORT_PROMPT);
    const profile = profileFromDraft(draft, base);
    expect(profile).toEqual({ id: 'playtest-2', name: 'Playtest', format: 'json', language: 'fr' });
    const next = withProfile(base, profile);
    expect(providerConfigSchema.safeParse(next).success).toBe(true);
    expect(next.profiles.map((entry) => entry.id)).toEqual(['playtest', 'playtest-2']);
  });

  it('never gives a new profile the id of the default one', () => {
    const profile = profileFromDraft({ ...emptyProfileDraft(config()), name: 'Default' }, config());
    expect(profile.id).toBe('default-2');
  });

  it('keeps an edited prompt, provider and model, and replaces the profile in place', () => {
    const base = config({ profiles: [{ id: 'ux', name: 'UX' }, { id: 'other', name: 'Other' }] });
    const draft = draftFromProfile(base.profiles[0], base);
    const profile = profileFromDraft(
      { ...draft, prompt: ' Only list UX issues. ', reportProvider: 'claude-cli', model: ' sonnet ' },
      base,
    );
    expect(profile).toEqual({
      id: 'ux',
      name: 'UX',
      prompt: 'Only list UX issues.',
      model: { provider: 'claude-cli', model: 'sonnet' },
      format: 'markdown',
      language: 'en',
    });
    expect(withProfile(base, profile).profiles.map((entry) => entry.id)).toEqual(['ux', 'other']);
  });

  it('writes the default profile to the file when edited and removes it on reset', () => {
    const base = config();
    const draft = draftFromProfile(BUILT_IN_DEFAULT_PROFILE, base);
    expect(draft.prompt).toBe(DEFAULT_REPORT_PROMPT);
    const unchanged = profileFromDraft(draft, base);
    expect(unchanged.prompt).toBeUndefined();
    const edited = withProfile(base, profileFromDraft({ ...draft, prompt: 'Only list bugs.', language: 'fr' }, base));
    expect(edited.profiles).toEqual([
      { id: 'default', name: 'Default', prompt: 'Only list bugs.', format: 'markdown', language: 'fr' },
    ]);
    expect(withoutProfile(edited, 'default').profiles).toEqual([]);
  });

  it('reports what is missing before saving', () => {
    const draft = emptyProfileDraft(config());
    expect(profileDraftProblem(draft)).toBe('Give the profile a name.');
    expect(profileDraftProblem({ ...draft, name: 'X', language: 'french' })).toMatch(/language tag/);
    expect(profileDraftProblem({ ...draft, name: 'X', prompt: 'a'.repeat(20_001) })).toMatch(/too long/);
    expect(profileDraftProblem({ ...draft, name: 'X', language: 'en-GB' })).toBeNull();
  });

  it('lists declared and built-in providers, and summarises a profile', () => {
    const base = config({
      providers: [{
        id: 'eden',
        name: 'Eden AI',
        type: 'eden-ai',
        baseUrl: 'https://api.edenai.run',
        models: [
          { id: 'openai/gpt-4o', capabilities: ['report'] },
          { id: 'openai', capabilities: ['transcription'] },
        ],
      }],
    });
    const options = profileProviderOptions(base, { 'claude-cli': 'Claude Code CLI' });
    expect(options[0]).toEqual({ value: '', label: 'Report service (Providers > Services)', models: [] });
    expect(options[1]).toEqual({ value: 'eden', label: 'Eden AI', models: ['openai/gpt-4o'] });
    expect(options).toContainEqual({ value: 'claude-cli', label: 'Claude Code CLI', models: [] });
    expect(profileSummary(
      { id: 'p', name: 'P', model: { provider: 'eden', model: 'openai/gpt-4o' }, format: 'json', language: 'fr' },
      options,
    )).toBe('Eden AI · openai/gpt-4o · language fr · JSON too · default profile instructions');
    expect(profileSummary(BUILT_IN_DEFAULT_PROFILE, options)).toBe(
      'Report service · language en · built-in instructions',
    );
  });
});
