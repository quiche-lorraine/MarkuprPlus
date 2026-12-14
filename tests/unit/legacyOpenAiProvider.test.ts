import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ProviderConfigStore } from '../../src/main/providers/ProviderConfigStore';
import {
  adoptOpenAiKey,
  migrateLegacyOpenAiTranscription,
  type TranscriptionSelection,
} from '../../src/main/providers/legacyOpenAi';
import type { ProviderSecretStorage } from '../../src/main/providers/providerSecrets';

class MemorySecrets implements ProviderSecretStorage {
  readonly values = new Map<string, string>();
  async getApiKey(service: string) { return this.values.get(service) ?? null; }
  async setApiKey(service: string, key: string) { this.values.set(service, key); }
  async deleteApiKey(service: string) { this.values.delete(service); }
  async hasApiKey(service: string) { return this.values.has(service); }
}

class Selection implements TranscriptionSelection {
  constructor(public value = 'local-whisper') {}
  get() { return this.value; }
  set(_key: 'transcriptionProvider', value: string) { this.value = value; }
}

describe('OpenAI key as a transcription provider', () => {
  let directory: string;
  let store: ProviderConfigStore;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-openai-'));
    store = new ProviderConfigStore(directory);
    store.load();
  });

  afterEach(() => {
    store.dispose();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('does nothing without a saved OpenAI key: local Whisper stays the default', async () => {
    const secrets = new MemorySecrets();
    const selection = new Selection();

    expect(await migrateLegacyOpenAiTranscription(store, secrets, selection)).toBe(false);
    expect(store.getState().config.providers).toEqual([]);
    expect(selection.value).toBe('local-whisper');
  });

  it('turns a key saved by an earlier version into the selected openai provider, once', async () => {
    const secrets = new MemorySecrets();
    secrets.values.set('openai', ' sk-legacy ');
    const selection = new Selection();

    expect(await migrateLegacyOpenAiTranscription(store, secrets, selection)).toBe(true);
    const [provider] = store.getState().config.providers;
    expect(provider).toEqual({
      id: 'openai',
      name: 'OpenAI',
      type: 'openai-compatible',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: { keychain: 'openai' },
      models: [{ id: 'whisper-1', capabilities: ['transcription'], timestamps: true }],
    });
    expect(secrets.values.get('provider:openai')).toBe('sk-legacy');
    expect(selection.value).toBe('openai');
    // The file never holds the key itself.
    expect(fs.readFileSync(store.filePath, 'utf8')).not.toContain('sk-legacy');

    // Removed by the user afterwards: not added back at the next start.
    store.save({ ...store.getState().config, providers: [] });
    selection.value = 'local-whisper';
    expect(await migrateLegacyOpenAiTranscription(store, secrets, selection)).toBe(false);
    expect(store.getState().config.providers).toEqual([]);
  });

  it('copies a newly typed key to an existing provider without overriding another choice', async () => {
    const secrets = new MemorySecrets();
    store.save({
      ...store.getState().config,
      providers: [
        {
          id: 'openai',
          name: 'OpenAI (team)',
          type: 'openai-compatible',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: { keychain: 'openai' },
          models: [{ id: 'gpt-4o-transcribe', capabilities: ['transcription'] }],
        },
      ],
    });
    const selection = new Selection('eden');

    expect(await adoptOpenAiKey(store, secrets, selection, 'sk-new')).toBe(true);
    expect(secrets.values.get('provider:openai')).toBe('sk-new');
    expect(store.getState().config.providers[0].models[0].id).toBe('gpt-4o-transcribe');
    expect(selection.value).toBe('eden');
  });

  it('leaves a file with errors alone', async () => {
    fs.writeFileSync(store.filePath, '{ not json');
    store.reload();
    const secrets = new MemorySecrets();
    const selection = new Selection();

    expect(await adoptOpenAiKey(store, secrets, selection, 'sk-new')).toBe(false);
    expect(fs.readFileSync(store.filePath, 'utf8')).toBe('{ not json');
    expect(selection.value).toBe('local-whisper');
  });
});
