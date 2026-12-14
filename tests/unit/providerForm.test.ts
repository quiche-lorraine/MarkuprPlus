import { describe, expect, it } from 'vitest';
import type { ProviderConfig } from '../../src/shared/providerConfig';
import { validateProviderConfig } from '../../src/shared/providerConfig';
import {
  draftFromEntry,
  draftProblem,
  emptyDraft,
  emptyModelDraft,
  entryFromDraft,
  keyDescription,
  keychainNamesInUse,
  modelCapabilityLabel,
  profilesUsingProvider,
  servicesUsingProvider,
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
  apiKey: { keychain: 'openrouter' },
  models: [{ id: 'openai/gpt-4o-mini', capabilities: ['report'] }],
};

const eden: ProviderEntry = {
  id: 'eden',
  name: 'Eden AI',
  type: 'eden-ai',
  baseUrl: 'https://api.edenai.run',
  apiKey: { env: 'EDENAI_API_KEY' },
  models: [
    { id: 'openai/gpt-4o', capabilities: ['report'] },
    { id: 'openai', capabilities: ['transcription'], timestamps: false },
  ],
};

function config(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return { version: 2, providers: [], services: {}, profiles: [], ...overrides };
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

  it('writes a new provider with its models and its key in the keychain under its id', () => {
    const entry = entryFromDraft({
      ...emptyDraft(),
      name: ' OpenRouter ',
      models: [
        { ...emptyModelDraft(), id: ' openai/gpt-4o-mini ' },
        { id: 'whisper-1', transcription: true, report: false, timestamps: true },
        { ...emptyModelDraft(), id: '  ' },
      ],
      keyValue: 'sk-or-secret',
    }, [openRouter]);
    expect(entry).toEqual({
      id: 'openrouter-2',
      name: 'OpenRouter',
      type: 'openai-compatible',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: { keychain: 'openrouter-2' },
      models: [
        { id: 'openai/gpt-4o-mini', capabilities: ['report'] },
        { id: 'whisper-1', capabilities: ['transcription'] },
      ],
    });
    expect(JSON.stringify(entry)).not.toContain('sk-or-secret');
    expect(validateProviderConfig(config({ providers: [openRouter, entry] })).ok).toBe(true);
  });

  it('never takes the id of a built-in provider', () => {
    const entry = entryFromDraft({ ...emptyDraft(), name: 'Claude CLI', models: [{ ...emptyModelDraft(), id: 'm' }] }, []);
    expect(entry.id).toBe('claude-cli-2');
    const clash = entryFromDraft({ ...emptyDraft(), name: 'Local Whisper', models: [{ ...emptyModelDraft(), id: 'm' }] }, []);
    expect(clash.id).not.toBe('local-whisper');
  });

  it('keeps the id and keychain name of an edited provider', () => {
    const draft = { ...draftFromEntry({ ...openRouter, apiKey: { keychain: 'shared-or' } }), name: 'OpenRouter EU' };
    expect(entryFromDraft(draft, [openRouter])).toMatchObject({
      id: 'openrouter',
      name: 'OpenRouter EU',
      apiKey: { keychain: 'shared-or' },
    });
  });

  it('round-trips an environment key, a model without timestamps and a provider without key', () => {
    expect(entryFromDraft(draftFromEntry(eden), [eden])).toEqual(eden);
    const local: ProviderEntry = {
      id: 'lmstudio',
      name: 'LM Studio',
      type: 'openai-compatible',
      baseUrl: 'http://localhost:1234/v1',
      models: [{ id: 'qwen2.5-7b', capabilities: ['report'] }],
    };
    expect(draftFromEntry(local).keySource).toBe('none');
    expect(entryFromDraft(draftFromEntry(local), [local])).toEqual(local);
  });

  it('adds and replaces a provider', () => {
    const base = config({ providers: [openRouter] });
    expect(withProvider(base, eden).providers).toEqual([openRouter, eden]);
    expect(withProvider(base, { ...openRouter, name: 'OR' }).providers).toEqual([{ ...openRouter, name: 'OR' }]);
    expect(base.providers).toEqual([openRouter]);
  });

  it('removes a provider and the service and profile references to it', () => {
    const value = config({
      providers: [openRouter, eden],
      services: {
        report: {
          primary: { provider: 'eden', model: 'openai/gpt-4o' },
          fallbacks: [{ provider: 'openrouter', model: 'openai/gpt-4o-mini' }, { provider: 'claude-cli' }],
        },
        transcription: { primary: { provider: 'local-whisper' }, fallbacks: [{ provider: 'eden', model: 'openai' }] },
      },
      profiles: [
        { id: 'playtest', name: 'Playtest', model: { provider: 'eden', model: 'openai/gpt-4o' }, format: 'markdown', language: 'fr' },
      ],
    });
    expect(servicesUsingProvider(value, 'eden')).toEqual(['transcription', 'report']);
    expect(profilesUsingProvider(value, 'eden')).toEqual(['Playtest']);

    const removed = withoutProvider(value, 'eden');
    expect(removed.providers).toEqual([openRouter]);
    expect(removed.services.report).toEqual({
      primary: { provider: 'openrouter', model: 'openai/gpt-4o-mini' },
      fallbacks: [{ provider: 'claude-cli' }],
    });
    expect(removed.services.transcription).toEqual({ primary: { provider: 'local-whisper' }, fallbacks: [] });
    expect(removed.profiles[0].model).toBeUndefined();
    expect(validateProviderConfig(removed).ok).toBe(true);
  });

  it('drops a reference to a model removed from a provider', () => {
    const value = config({
      providers: [eden],
      services: { transcription: { primary: { provider: 'eden', model: 'openai' }, fallbacks: [] } },
    });
    const edited = withProvider(value, { ...eden, models: [eden.models[0]] });
    expect(edited.services.transcription).toEqual({ primary: { provider: 'local-whisper' }, fallbacks: [] });
  });

  it('lists the keychain names still in use', () => {
    const value = config({ providers: [{ ...openRouter, id: 'or-2' }, openRouter, eden] });
    expect([...keychainNamesInUse(value)]).toEqual(['openrouter']);
  });

  it('tells what is missing before saving', () => {
    const named = { ...emptyDraft(), name: 'OR' };
    const model = { ...emptyModelDraft(), id: 'm' };
    expect(draftProblem(emptyDraft(), true)).toBe('Give the provider a name.');
    expect(draftProblem({ ...named, baseUrl: ' ' }, true)).toBe('Give the address of the API.');
    expect(draftProblem(named, true)).toBe('Add at least one model.');
    expect(draftProblem({ ...named, models: [model, { ...model }] }, true)).toBe('The model "m" is listed twice.');
    expect(draftProblem({ ...named, models: [{ ...model, report: false }] }, true))
      .toBe('Say what the model "m" is for: transcription, report or both.');
    expect(draftProblem({ ...named, models: [model] }, true))
      .toBe('Paste the API key, or choose another key source.');
    expect(draftProblem({ ...named, models: [model] }, false)).toBeNull();
    expect(draftProblem({ ...named, models: [model], keySource: 'env', envName: '1BAD' }, true))
      .toBe('Give the name of the environment variable that holds the key.');
  });

  it('describes the key and what each model is for', () => {
    expect(keyDescription(openRouter, true)).toBe('Key saved in the system keychain');
    expect(keyDescription(openRouter, false)).toBe('No key saved under "openrouter"');
    expect(keyDescription(eden, undefined)).toBe('Key from the environment variable EDENAI_API_KEY');
    expect(keyDescription({ ...eden, apiKey: undefined }, undefined)).toBe('No API key');
    expect(modelCapabilityLabel(eden.models[0])).toBe('report');
    expect(modelCapabilityLabel(eden.models[1])).toBe('transcription without timestamps');
    expect(modelCapabilityLabel({ id: 'x', capabilities: ['transcription', 'report'] })).toBe('transcription + report');
  });
});
