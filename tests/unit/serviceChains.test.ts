import { describe, expect, it } from 'vitest';
import {
  resolveTranscriptionProviders,
  resolveTranscriptionProvidersAfterWhisper,
  type ProviderResolverSources,
} from '../../src/main/transcription/TranscriptionRecoveryService';
import type { ModelRefConfig, ProviderConfig } from '../../src/shared/providerConfig';
import {
  analysisProviderOf,
  applySelection,
  selectionFromConfig,
} from '../../src/main/providers/serviceSelection';
import {
  fallbackCandidates,
  optionValueOf,
  refFromValue,
  refLabel,
  refValue,
  serviceOptions,
  withFallbackAdded,
  withFallbackMoved,
  withFallbackRemoved,
  withPrimary,
} from '../../src/renderer/components/settings/servicesForm';
import type { AnalysisProviderStatus } from '../../src/shared/types';

const config: ProviderConfig = {
  version: 2,
  providers: [
    {
      id: 'groq',
      name: 'Groq',
      type: 'openai-compatible',
      baseUrl: 'https://api.groq.example/openai/v1',
      models: [{ id: 'whisper-large-v3', capabilities: ['transcription'] }],
    },
    {
      id: 'eden',
      name: 'Eden AI',
      type: 'eden-ai',
      baseUrl: 'https://api.edenai.example',
      models: [
        { id: 'openai/gpt-4o', capabilities: ['report'] },
        { id: 'openai', name: 'OpenAI Whisper', capabilities: ['transcription'], timestamps: false },
      ],
    },
  ],
  services: {},
  profiles: [],
};

function sources(chain: ModelRefConfig[]): ProviderResolverSources {
  return {
    getChain: () => chain,
    getLanguage: () => 'fr',
    store: { getState: () => ({ path: '/p/providers.json', config, issues: [] }) },
    secrets: {
      getApiKey: async () => null,
      setApiKey: async () => undefined,
      deleteApiKey: async () => undefined,
      hasApiKey: async () => false,
    },
  };
}

describe('transcription chain around local Whisper', () => {
  const chain: ModelRefConfig[] = [
    { provider: 'groq', model: 'whisper-large-v3' },
    { provider: 'local-whisper' },
    { provider: 'eden', model: 'openai' },
    { provider: 'gone' },
  ];

  it('tries the providers before local Whisper first', async () => {
    const before = await resolveTranscriptionProviders(sources(chain));
    expect(before.map((entry) => entry.selected?.provider.id)).toEqual(['groq']);
    expect(before[0].selected).toMatchObject({ language: 'fr', apiKey: null });
  });

  it('keeps the providers after local Whisper for when it fails, missing ones as errors', async () => {
    const after = await resolveTranscriptionProvidersAfterWhisper(sources(chain));
    expect(after[0].selected?.provider).toMatchObject({ id: 'eden', model: 'openai' });
    expect(after[1].error).toMatchObject({ providerId: 'gone', message: expect.stringContaining('not in providers.json') });
  });

  it('has nothing after Whisper when Whisper is not in the chain', async () => {
    expect(await resolveTranscriptionProvidersAfterWhisper(sources([{ provider: 'groq' }]))).toEqual([]);
  });
});

describe('settings backed by the services', () => {
  it('reads the three settings from the services', () => {
    const value = {
      services: {
        transcription: { primary: { provider: 'groq', model: 'whisper-large-v3' }, fallbacks: [] },
        report: { primary: { provider: 'ollama', model: 'qwen3' }, fallbacks: [] },
      },
    };
    expect(selectionFromConfig(value, { 'claude-cli': 'sonnet' })).toEqual({
      transcriptionProvider: 'groq',
      analysisProvider: 'ollama',
      analysisModelsByProvider: { 'claude-cli': 'sonnet', ollama: 'qwen3' },
    });
    expect(analysisProviderOf({ provider: 'eden', model: 'openai/gpt-4o' })).toBe('report:eden');
  });

  it('writes a new primary and moves it out of the fallbacks', () => {
    const start: ProviderConfig = {
      ...config,
      services: { report: { primary: { provider: 'claude-cli' }, fallbacks: [{ provider: 'eden' }, { provider: 'rules' }] } },
    };
    const next = applySelection(start, 'analysisProvider', 'report:eden');
    expect(next.services.report).toEqual({ primary: { provider: 'eden' }, fallbacks: [{ provider: 'rules' }] });

    const withModel = applySelection(next, 'analysisProvider', 'ollama', { ollama: 'qwen3' });
    expect(withModel.services.report?.primary).toEqual({ provider: 'ollama', model: 'qwen3' });
    const renamed = applySelection(withModel, 'analysisModelsByProvider', { ollama: 'llama3' });
    expect(renamed.services.report?.primary).toEqual({ provider: 'ollama', model: 'llama3' });
  });

  it('refuses a provider without a model for the service', () => {
    expect(() => applySelection(config, 'transcriptionProvider', 'eden')).not.toThrow();
    expect(() => applySelection(config, 'analysisProvider', 'report:groq')).toThrow(/no report model/);
    expect(() => applySelection(config, 'transcriptionProvider', 'gone')).toThrow(/no transcription model/);
  });
});

describe('services form', () => {
  const statuses = [
    { id: 'claude-cli', name: 'Claude Code CLI', installed: true, ready: true },
    { id: 'codex-cli', name: 'Codex CLI', installed: false, ready: false },
    { id: 'rules', name: 'Local Rules', installed: true, ready: true },
    { id: 'report:eden', name: 'Eden AI', installed: true, ready: true },
  ] as AnalysisProviderStatus[];

  it('encodes a reference as a select value and back', () => {
    expect(refValue({ provider: 'eden', model: 'openai/gpt-4o' })).toBe('eden|openai/gpt-4o');
    expect(refFromValue('eden|openai/gpt-4o')).toEqual({ provider: 'eden', model: 'openai/gpt-4o' });
    expect(refFromValue('claude-cli|')).toEqual({ provider: 'claude-cli' });
  });

  it('lists transcription models with local Whisper first and warns about missing timestamps', () => {
    const options = serviceOptions(config, 'transcription', statuses);
    expect(options.map((option) => option.value)).toEqual(['local-whisper|', 'groq|whisper-large-v3', 'eden|openai']);
    expect(options[2]).toMatchObject({ label: 'Eden AI · OpenAI Whisper', warning: expect.stringContaining('no timestamps') });
  });

  it('lists declared report models, then built-in providers found here or in use', () => {
    const value = { ...config, services: { report: { primary: { provider: 'codex-cli' }, fallbacks: [] } } };
    const options = serviceOptions(value, 'report', statuses);
    expect(options.map((option) => option.value)).toEqual(['eden|openai/gpt-4o', 'claude-cli|', 'codex-cli|', 'rules|']);
    expect(options[2].warning).toBe('not found on this computer');
    expect(serviceOptions(config, 'report', statuses).map((option) => option.value)).not.toContain('codex-cli|');
  });

  it('matches a built-in provider with a model to its option and labels it', () => {
    const options = serviceOptions(config, 'report', statuses);
    expect(optionValueOf({ provider: 'claude-cli', model: 'sonnet' }, options)).toBe('claude-cli|');
    expect(refLabel({ provider: 'claude-cli', model: 'sonnet' }, options)).toBe('Claude Code CLI · sonnet');
    expect(refLabel({ provider: 'gone' }, options)).toBe('gone (missing)');
  });

  it('edits the fallbacks: add once, move, remove, promote', () => {
    const base = { ...config, services: { ...config.services, report: { primary: { provider: 'claude-cli' }, fallbacks: [] } } };
    let value = withFallbackAdded(base, 'report', { provider: 'eden', model: 'openai/gpt-4o' });
    value = withFallbackAdded(value, 'report', { provider: 'rules' });
    expect(withFallbackAdded(value, 'report', { provider: 'rules' })).toBe(value);
    expect(value.services.report?.fallbacks.map((ref) => ref.provider)).toEqual(['eden', 'rules']);

    const moved = withFallbackMoved(value, 'report', 1, -1);
    expect(moved.services.report?.fallbacks.map((ref) => ref.provider)).toEqual(['rules', 'eden']);
    expect(withFallbackMoved(value, 'report', 0, -1)).toBe(value);

    expect(withFallbackRemoved(value, 'report', 0).services.report?.fallbacks).toEqual([{ provider: 'rules' }]);

    const promoted = withPrimary(value, 'report', { provider: 'eden', model: 'openai/gpt-4o' });
    expect(promoted.services.report).toEqual({
      primary: { provider: 'eden', model: 'openai/gpt-4o' },
      fallbacks: [{ provider: 'rules' }],
    });
  });

  it('offers as fallbacks only what is not in the chain, never local Whisper for transcription', () => {
    const options = serviceOptions(config, 'transcription', statuses);
    const value = { ...config, services: { transcription: { primary: { provider: 'groq', model: 'whisper-large-v3' }, fallbacks: [] } } };
    expect(fallbackCandidates(value, 'transcription', options).map((option) => option.value)).toEqual(['eden|openai']);
  });
});
