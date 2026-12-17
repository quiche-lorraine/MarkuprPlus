import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultProviderConfig,
  migrateProviderConfigV1,
  parseProviderConfigText,
  validateProviderConfig,
} from '../../src/shared/providerConfig';
import { ProviderConfigStore } from '../../src/main/providers/ProviderConfigStore';
import { resolveApiKeyReference } from '../../src/main/providers/providerSecrets';

const validConfig = {
  version: 2,
  providers: [{
    id: 'openrouter',
    name: 'OpenRouter',
    type: 'openai-compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKey: { keychain: 'openrouter' },
    models: [
      { id: 'openai/whisper-1', capabilities: ['transcription'] },
      { id: 'anthropic/claude-sonnet', capabilities: ['report'] },
    ],
  }, {
    id: 'local-llm',
    name: 'Local server',
    type: 'openai-compatible',
    baseUrl: 'http://localhost:1234/v1',
    apiKey: { env: 'LOCAL_LLM_KEY' },
    models: [{ id: 'qwen', capabilities: ['report'] }],
  }],
  services: {
    transcription: {
      primary: { provider: 'local-whisper', model: 'medium' },
      fallbacks: [{ provider: 'openrouter', model: 'openai/whisper-1' }],
    },
    report: {
      primary: { provider: 'claude-cli', model: 'sonnet' },
      fallbacks: [{ provider: 'openrouter', model: 'anthropic/claude-sonnet' }, { provider: 'rules' }],
    },
  },
  profiles: [
    { id: 'playtest', name: 'Playtest', model: { provider: 'local-llm', model: 'qwen' }, language: 'fr' },
    { id: 'cli', name: 'With Claude Code', model: { provider: 'claude-cli' } },
  ],
};

const v1Config = {
  version: 1,
  transcriptionProviders: [{
    id: 'openrouter',
    name: 'OpenRouter',
    type: 'openai-compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'openai/whisper-1',
    apiKey: { keychain: 'openrouter' },
  }],
  reportProviders: [{
    id: 'openrouter',
    name: 'OpenRouter',
    type: 'openai-compatible',
    baseUrl: 'https://openrouter.ai/api/v1/',
    model: 'anthropic/claude-sonnet',
    apiKey: { keychain: 'openrouter' },
  }, {
    id: 'claude-cli',
    name: 'Clash with a built-in',
    type: 'openai-compatible',
    baseUrl: 'http://localhost:1234/v1',
    model: 'qwen',
  }],
  profiles: [
    { id: 'playtest', name: 'Playtest', reportProvider: 'openrouter', language: 'fr' },
    { id: 'cli', name: 'With Claude Code', reportProvider: 'claude-cli', model: 'opus' },
  ],
};

describe('provider configuration schema', () => {
  it('accepts a valid configuration and fills defaults', () => {
    const result = validateProviderConfig(validConfig);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.migrated).toBe(false);
    expect(result.config.profiles[0].format).toBe('markdown');
    expect(result.config.profiles[1].language).toBe('en');
    expect(result.config.services.report?.fallbacks).toHaveLength(2);
  });

  it('refuses a key written in clear, with a message that says what to use', () => {
    const result = validateProviderConfig({
      ...validConfig,
      providers: [{ ...validConfig.providers[0], apiKey: 'sk-secret-value' }, validConfig.providers[1]],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0].location).toBe('providers[0].apiKey');
    expect(result.issues[0].message).toContain('never stored in this file');
    expect(result.issues[0].message).toContain('"keychain"');
    expect(JSON.stringify(result.issues)).not.toContain('sk-secret-value');
  });

  it('refuses unknown fields such as a "key" next to the reference', () => {
    const result = validateProviderConfig({
      ...validConfig,
      providers: [{ ...validConfig.providers[0], key: 'sk-secret' }, validConfig.providers[1]],
    });
    expect(result.ok).toBe(false);
  });

  it('reports plain http to a remote host, duplicate ids and broken references', () => {
    const result = validateProviderConfig({
      ...validConfig,
      providers: [
        { ...validConfig.providers[0], baseUrl: 'http://example.com/v1' },
        { ...validConfig.providers[0] },
        { ...validConfig.providers[1], id: 'ollama' },
      ],
      services: {
        transcription: { primary: { provider: 'openrouter', model: 'anthropic/claude-sonnet' } },
        report: { primary: { provider: 'local-whisper' }, fallbacks: [{ provider: 'nowhere' }] },
      },
      profiles: [{ id: 'p', name: 'P', model: { provider: 'openrouter', model: 'missing' } }],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const locations = result.issues.map((issue) => issue.location);
    expect(locations).toContain('providers[0].baseUrl');
    expect(locations).toContain('providers[1].id');
    expect(locations).toContain('providers[2].id');
    expect(locations).toContain('services.transcription.primary');
    expect(locations).toContain('services.report.primary');
    expect(locations).toContain('services.report.fallbacks[0]');
    expect(locations).toContain('profiles[0].model');
  });

  it('refuses a model without capabilities and a provider without models', () => {
    const result = validateProviderConfig({
      version: 2,
      providers: [
        { ...validConfig.providers[1], models: [{ id: 'qwen', capabilities: [] }] },
        { ...validConfig.providers[0], models: [] },
      ],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const locations = result.issues.map((issue) => issue.location);
    expect(locations).toContain('providers[0].models[0].capabilities');
    expect(locations).toContain('providers[1].models');
  });

  it('gives the line and column of a JSON syntax error', () => {
    const result = parseProviderConfigText('{\n  "version": 2,\n  oops\n}');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues[0].message).toContain('not valid JSON');
    expect(result.issues[0].location).toMatch(/^line 3, column \d+$/);
  });

  it('refuses another version', () => {
    const result = validateProviderConfig({ ...createDefaultProviderConfig(), version: 3 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues[0]).toEqual({ location: 'version', message: 'Only versions 1 and 2 are supported.' });
  });
});

describe('version 1 migration', () => {
  it('merges entries with the same endpoint and renames a clash with a built-in id', () => {
    const result = validateProviderConfig(v1Config);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.migrated).toBe(true);
    expect(result.config.providers.map((provider) => provider.id)).toEqual(['openrouter', 'claude-cli-report']);
    expect(result.config.providers[0].models).toEqual([
      { id: 'openai/whisper-1', capabilities: ['transcription'] },
      { id: 'anthropic/claude-sonnet', capabilities: ['report'] },
    ]);
    expect(result.config.profiles.map((profile) => profile.model)).toEqual([
      { provider: 'openrouter', model: 'anthropic/claude-sonnet' },
      { provider: 'claude-cli', model: 'opus' },
    ]);
  });

  it('fills the services from the settings of the install', () => {
    const result = validateProviderConfig(v1Config, {
      transcriptionProvider: 'openrouter',
      analysisProvider: 'report:claude-cli',
      analysisModels: { 'claude-cli': 'sonnet' },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config.services).toEqual({
      transcription: { primary: { provider: 'openrouter', model: 'openai/whisper-1' }, fallbacks: [] },
      report: { primary: { provider: 'claude-cli-report', model: 'qwen' }, fallbacks: [] },
    });
    const builtIn = migrateProviderConfigV1(
      { ...v1Config, reportProviders: [], profiles: [] } as Parameters<typeof migrateProviderConfigV1>[0],
      { transcriptionProvider: 'local-whisper', analysisProvider: 'claude-cli', analysisModels: { 'claude-cli': 'sonnet' } },
    );
    expect(builtIn.services).toEqual({
      transcription: { primary: { provider: 'local-whisper' }, fallbacks: [] },
      report: { primary: { provider: 'claude-cli', model: 'sonnet' }, fallbacks: [] },
    });
  });
});

describe('built-in Anthropic API of earlier versions', () => {
  it('becomes a declared anthropic provider wherever the file named it', () => {
    const result = validateProviderConfig({
      ...createDefaultProviderConfig(),
      services: { report: { primary: { provider: 'anthropic-api', model: 'claude-opus-test' }, fallbacks: [{ provider: 'anthropic-api' }] } },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.migrated).toBe(true);
    expect(result.config.providers).toEqual([{
      id: 'anthropic',
      name: 'Anthropic',
      type: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      apiKey: { keychain: 'anthropic' },
      models: [
        { id: 'claude-sonnet-4-5-20250929', capabilities: ['report'] },
        { id: 'claude-opus-test', capabilities: ['report'] },
      ],
    }]);
    expect(result.config.services.report).toEqual({
      primary: { provider: 'anthropic', model: 'claude-opus-test' },
      fallbacks: [{ provider: 'anthropic' }],
    });
    // Converted once: the file written back reads unchanged.
    const again = validateProviderConfig(result.config);
    expect(again.ok && again.migrated).toBe(false);
  });

  it('keeps the model chosen in the settings when converting a version 1 file', () => {
    const result = validateProviderConfig({ ...v1Config, reportProviders: [], profiles: [] }, {
      transcriptionProvider: 'local-whisper',
      analysisProvider: 'anthropic-api',
      analysisModels: { 'anthropic-api': 'claude-custom' },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const anthropic = result.config.providers.find((provider) => provider.type === 'anthropic');
    expect(anthropic?.models.map((model) => model.id)).toEqual(['claude-custom']);
    expect(result.config.services.report?.primary).toEqual({ provider: anthropic?.id, model: 'claude-custom' });
  });

  it('refuses an Anthropic model for transcription', () => {
    const result = validateProviderConfig({
      ...createDefaultProviderConfig(),
      providers: [{
        id: 'anthropic', name: 'Anthropic', type: 'anthropic', baseUrl: 'https://api.anthropic.com',
        models: [{ id: 'claude-test', capabilities: ['transcription', 'report'] }],
      }],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues[0].message).toContain('does not transcribe');
  });
});

describe('ProviderConfigStore', () => {
  let directory: string;
  let store: ProviderConfigStore;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'providers-'));
    store = new ProviderConfigStore(directory, { debounceMs: 20 });
  });

  afterEach(() => {
    store.dispose();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('creates the file with an empty configuration', () => {
    const state = store.load();
    expect(state.path).toBe(path.join(directory, 'providers.json'));
    expect(state.issues).toEqual([]);
    expect(JSON.parse(fs.readFileSync(state.path, 'utf8'))).toEqual(createDefaultProviderConfig());
  });

  it('writes a configuration saved in the app and tells listeners', () => {
    store.load();
    const listener = vi.fn();
    store.onChange(listener);
    const result = store.save(validConfig);
    expect(result.success).toBe(true);
    const onDisk = JSON.parse(fs.readFileSync(store.filePath, 'utf8'));
    expect(onDisk.providers[1].id).toBe('local-llm');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(fs.readdirSync(directory)).toEqual(['providers.json']);
  });

  it('does not write an invalid configuration', () => {
    store.load();
    const before = fs.readFileSync(store.filePath, 'utf8');
    const result = store.save({ version: 2, providers: [{ id: 'x' }] });
    expect(result.success).toBe(false);
    expect(fs.readFileSync(store.filePath, 'utf8')).toBe(before);
  });

  it('keeps the last valid configuration when the file is broken by hand', () => {
    store.load();
    store.save(validConfig);
    fs.writeFileSync(store.filePath, '{ "version": 2, ');
    const state = store.reload();
    expect(state.issues[0].message).toContain('not valid JSON');
    expect(state.config.providers[1].id).toBe('local-llm');
  });

  it('picks up an edit made to the file by hand', async () => {
    store.load();
    store.watch();
    const changed = new Promise<ReturnType<ProviderConfigStore['getState']>>((resolve) => {
      store.onChange(resolve);
    });
    fs.writeFileSync(store.filePath, JSON.stringify(validConfig));
    const state = await changed;
    expect(state.issues).toEqual([]);
    expect(state.config.providers[0].id).toBe('openrouter');
    expect(store.getState().config.profiles).toHaveLength(2);
  });

  it('converts a version 1 file once and keeps the original next to it', () => {
    const original = JSON.stringify(v1Config, null, 2);
    fs.writeFileSync(path.join(directory, 'providers.json'), original);
    store.dispose();
    store = new ProviderConfigStore(directory, {
      debounceMs: 20,
      legacySelection: () => ({ transcriptionProvider: 'openrouter' }),
    });
    const state = store.load();
    expect(state.issues).toEqual([]);
    expect(state.config.services.transcription?.primary).toEqual({ provider: 'openrouter', model: 'openai/whisper-1' });
    expect(JSON.parse(fs.readFileSync(state.path, 'utf8')).version).toBe(2);
    expect(fs.readFileSync(path.join(directory, 'providers.v1.json'), 'utf8')).toBe(original);
  });

  it('does not announce its own writes twice', async () => {
    store.load();
    store.watch();
    const listener = vi.fn();
    store.onChange(listener);
    store.save(validConfig);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('resolveApiKeyReference', () => {
  const storage = {
    getApiKey: vi.fn(async (service: string) => (service === 'provider:openrouter' ? ' key-1 ' : null)),
    setApiKey: vi.fn(),
    deleteApiKey: vi.fn(),
    hasApiKey: vi.fn(),
  };

  it('reads a keychain reference under the provider prefix', async () => {
    await expect(resolveApiKeyReference({ keychain: 'openrouter' }, storage)).resolves.toBe('key-1');
    expect(storage.getApiKey).toHaveBeenCalledWith('provider:openrouter');
  });

  it('reads an environment variable reference', async () => {
    await expect(resolveApiKeyReference({ env: 'MY_KEY' }, storage, { MY_KEY: 'key-2' })).resolves.toBe('key-2');
    await expect(resolveApiKeyReference({ env: 'MISSING' }, storage, {})).resolves.toBeNull();
    await expect(resolveApiKeyReference(undefined, storage)).resolves.toBeNull();
  });
});
