import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultProviderConfig,
  parseProviderConfigText,
  validateProviderConfig,
} from '../../src/shared/providerConfig';
import { ProviderConfigStore } from '../../src/main/providers/ProviderConfigStore';
import { resolveApiKeyReference } from '../../src/main/providers/providerSecrets';

const validConfig = {
  version: 1,
  transcriptionProviders: [{
    id: 'openrouter-stt',
    name: 'OpenRouter',
    type: 'openai-compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'openai/whisper-1',
    apiKey: { keychain: 'openrouter' },
  }],
  reportProviders: [{
    id: 'local-llm',
    name: 'Local server',
    type: 'openai-compatible',
    baseUrl: 'http://localhost:1234/v1',
    model: 'qwen',
    apiKey: { env: 'LOCAL_LLM_KEY' },
  }],
  profiles: [
    { id: 'playtest', name: 'Playtest', reportProvider: 'local-llm', language: 'fr' },
    { id: 'cli', name: 'With Claude Code', reportProvider: 'claude-cli' },
  ],
};

describe('provider configuration schema', () => {
  it('accepts a valid configuration and fills defaults', () => {
    const result = validateProviderConfig(validConfig);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config.profiles[0].format).toBe('markdown');
    expect(result.config.profiles[1].language).toBe('en');
  });

  it('refuses a key written in clear, with a message that says what to use', () => {
    const result = validateProviderConfig({
      ...validConfig,
      reportProviders: [{ ...validConfig.reportProviders[0], apiKey: 'sk-secret-value' }],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0].location).toBe('reportProviders[0].apiKey');
    expect(result.issues[0].message).toContain('never stored in this file');
    expect(result.issues[0].message).toContain('"keychain"');
    expect(JSON.stringify(result.issues)).not.toContain('sk-secret-value');
  });

  it('refuses unknown fields such as a "key" next to the reference', () => {
    const result = validateProviderConfig({
      ...validConfig,
      reportProviders: [{ ...validConfig.reportProviders[0], key: 'sk-secret' }],
    });
    expect(result.ok).toBe(false);
  });

  it('reports plain http to a remote host, duplicate ids and unknown profile providers', () => {
    const result = validateProviderConfig({
      ...validConfig,
      transcriptionProviders: [
        { ...validConfig.transcriptionProviders[0], baseUrl: 'http://example.com/v1' },
        { ...validConfig.transcriptionProviders[0] },
      ],
      profiles: [{ id: 'p', name: 'P', reportProvider: 'nowhere' }],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const locations = result.issues.map((issue) => issue.location);
    expect(locations).toContain('transcriptionProviders[0].baseUrl');
    expect(locations).toContain('transcriptionProviders[1].id');
    expect(locations).toContain('profiles[0].reportProvider');
  });

  it('gives the line and column of a JSON syntax error', () => {
    const result = parseProviderConfigText('{\n  "version": 1,\n  oops\n}');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues[0].message).toContain('not valid JSON');
    expect(result.issues[0].location).toMatch(/^line 3, column \d+$/);
  });

  it('refuses another version', () => {
    const result = validateProviderConfig({ ...createDefaultProviderConfig(), version: 2 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues[0]).toEqual({ location: 'version', message: 'Only version 1 is supported.' });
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
    expect(onDisk.reportProviders[0].id).toBe('local-llm');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(fs.readdirSync(directory)).toEqual(['providers.json']);
  });

  it('does not write an invalid configuration', () => {
    store.load();
    const before = fs.readFileSync(store.filePath, 'utf8');
    const result = store.save({ version: 1, reportProviders: [{ id: 'x' }] });
    expect(result.success).toBe(false);
    expect(fs.readFileSync(store.filePath, 'utf8')).toBe(before);
  });

  it('keeps the last valid configuration when the file is broken by hand', () => {
    store.load();
    store.save(validConfig);
    fs.writeFileSync(store.filePath, '{ "version": 1, ');
    const state = store.reload();
    expect(state.issues[0].message).toContain('not valid JSON');
    expect(state.config.reportProviders[0].id).toBe('local-llm');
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
    expect(state.config.transcriptionProviders[0].id).toBe('openrouter-stt');
    expect(store.getState().config.profiles).toHaveLength(2);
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
