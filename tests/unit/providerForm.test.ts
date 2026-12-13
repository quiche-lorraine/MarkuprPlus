import { describe, expect, it } from 'vitest';
import type { ProviderConfig } from '../../src/shared/providerConfig';
import { validateProviderConfig } from '../../src/shared/providerConfig';
import {
  draftFromEntry,
  draftProblem,
  emptyDraft,
  entryFromDraft,
  keyDescription,
  keychainNamesInUse,
  profilesUsingReportProvider,
  slugify,
  uniqueId,
  withProvider,
  withoutProvider,
  type ProviderEntry,
} from '../../src/renderer/components/settings/providerForm';

const openRouter: ProviderEntry = {
  id: 'openrouter',
  name: 'OpenRouter',
  type: 'openai-compatible',
  baseUrl: 'https://openrouter.ai/api/v1',
  model: 'openai/gpt-4o-mini',
  apiKey: { keychain: 'openrouter' },
};

const eden: ProviderEntry = {
  id: 'eden',
  name: 'Eden AI',
  type: 'eden-ai',
  baseUrl: 'https://api.edenai.run',
  model: 'openai/gpt-4o',
  apiKey: { env: 'EDENAI_API_KEY' },
};

function config(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return { version: 1, transcriptionProviders: [], reportProviders: [], profiles: [], ...overrides };
}

describe('provider form', () => {
  it('derives a file id from the name', () => {
    expect(slugify('Open Router (EU)')).toBe('open-router-eu');
    expect(slugify('Éden  AI')).toBe('eden-ai');
    expect(slugify('***')).toBe('provider');
  });

  it('picks an id that no other provider of the list uses', () => {
    expect(uniqueId('openrouter', new Set(['openrouter', 'openrouter-2']))).toBe('openrouter-3');
    expect(uniqueId('eden', new Set(['openrouter']))).toBe('eden');
  });

  it('writes a new provider with its key in the keychain under its id', () => {
    const entry = entryFromDraft({
      ...emptyDraft(),
      name: ' OpenRouter ',
      model: ' openai/gpt-4o-mini ',
      keyValue: 'sk-or-secret',
    }, [openRouter]);

    expect(entry).toEqual({
      id: 'openrouter-2',
      name: 'OpenRouter',
      type: 'openai-compatible',
      baseUrl: 'https://openrouter.ai/api/v1',
      model: 'openai/gpt-4o-mini',
      apiKey: { keychain: 'openrouter-2' },
    });
    expect(JSON.stringify(entry)).not.toContain('sk-or-secret');
    expect(validateProviderConfig(config({ reportProviders: [openRouter, entry] })).ok).toBe(true);
  });

  it('keeps the id and keychain name of an edited provider', () => {
    const draft = { ...draftFromEntry({ ...openRouter, apiKey: { keychain: 'shared-or' } }), name: 'OpenRouter EU' };
    expect(entryFromDraft(draft, [openRouter])).toMatchObject({
      id: 'openrouter',
      name: 'OpenRouter EU',
      apiKey: { keychain: 'shared-or' },
    });
  });

  it('round-trips an environment key and a provider without key', () => {
    expect(entryFromDraft(draftFromEntry(eden), [eden])).toEqual(eden);
    const local: ProviderEntry = {
      id: 'lmstudio',
      name: 'LM Studio',
      type: 'openai-compatible',
      baseUrl: 'http://localhost:1234/v1',
      model: 'qwen2.5-7b',
    };
    expect(draftFromEntry(local).keySource).toBe('none');
    expect(entryFromDraft(draftFromEntry(local), [local])).toEqual(local);
  });

  it('adds, replaces and removes a provider in the right list', () => {
    const base = config({ reportProviders: [openRouter] });
    const added = withProvider(base, 'transcription', eden);
    expect(added.transcriptionProviders).toEqual([eden]);
    expect(added.reportProviders).toEqual([openRouter]);

    const renamed = withProvider(base, 'report', { ...openRouter, name: 'OR' });
    expect(renamed.reportProviders).toEqual([{ ...openRouter, name: 'OR' }]);

    expect(withoutProvider(added, 'transcription', 'eden').transcriptionProviders).toEqual([]);
    expect(base.reportProviders).toEqual([openRouter]);
  });

  it('lists the keychain names still in use and the profiles using a report provider', () => {
    const value = config({
      transcriptionProviders: [{ ...openRouter, id: 'or-stt' }],
      reportProviders: [openRouter, eden],
      profiles: [
        { id: 'playtest', name: 'Playtest', reportProvider: 'openrouter', format: 'markdown', language: 'fr' },
      ],
    });
    expect([...keychainNamesInUse(value)]).toEqual(['openrouter']);
    expect(profilesUsingReportProvider(value, 'openrouter')).toEqual(['Playtest']);
    expect(profilesUsingReportProvider(value, 'eden')).toEqual([]);
  });

  it('tells what is missing before saving', () => {
    expect(draftProblem(emptyDraft(), true)).toBe('Give the provider a name.');
    expect(draftProblem({ ...emptyDraft(), name: 'OR' }, true)).toBe('Give the model to use.');
    expect(draftProblem({ ...emptyDraft(), name: 'OR', model: 'm' }, true))
      .toBe('Paste the API key, or choose another key source.');
    expect(draftProblem({ ...emptyDraft(), name: 'OR', model: 'm' }, false)).toBeNull();
    expect(draftProblem({ ...emptyDraft(), name: 'OR', model: 'm', keySource: 'env', envName: '1BAD' }, true))
      .toBe('Give the name of the environment variable that holds the key.');
  });

  it('describes where the key comes from', () => {
    expect(keyDescription(openRouter, true)).toBe('Key saved in the system keychain');
    expect(keyDescription(openRouter, false)).toBe('No key saved under "openrouter"');
    expect(keyDescription(eden, undefined)).toBe('Key from the environment variable EDENAI_API_KEY');
    expect(keyDescription({ ...eden, apiKey: undefined }, undefined)).toBe('No API key');
  });
});
