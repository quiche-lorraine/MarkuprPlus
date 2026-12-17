import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ProviderConfigStore } from '../../src/main/providers/ProviderConfigStore';
import { migrateLegacyAnthropicKey } from '../../src/main/providers/legacyAnthropic';
import type { ProviderSecretStorage } from '../../src/main/providers/providerSecrets';

class MemorySecrets implements ProviderSecretStorage {
  readonly values = new Map<string, string>();
  async getApiKey(service: string) { return this.values.get(service) ?? null; }
  async setApiKey(service: string, key: string) { this.values.set(service, key); }
  async deleteApiKey(service: string) { this.values.delete(service); }
  async hasApiKey(service: string) { return this.values.has(service); }
}

describe('Anthropic key of earlier versions as a report provider', () => {
  let directory: string;
  let store: ProviderConfigStore;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-anthropic-'));
    store = new ProviderConfigStore(directory);
    store.load();
  });

  afterEach(() => {
    store.dispose();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('does nothing without a saved key', async () => {
    expect(await migrateLegacyAnthropicKey(store, new MemorySecrets())).toBe(false);
    expect(store.getState().config.providers).toEqual([]);
  });

  it('declares the provider, copies the key and keeps it as the report model, once', async () => {
    const secrets = new MemorySecrets();
    secrets.values.set('anthropic', ' sk-ant-legacy ');

    expect(await migrateLegacyAnthropicKey(store, secrets)).toBe(true);
    const config = store.getState().config;
    expect(config.providers.map(({ id, type }) => ({ id, type }))).toEqual([{ id: 'anthropic', type: 'anthropic' }]);
    expect(config.services.report).toEqual({ primary: { provider: 'anthropic' }, fallbacks: [] });
    expect(secrets.values.get('provider:anthropic')).toBe('sk-ant-legacy');
    expect(fs.readFileSync(store.filePath, 'utf8')).not.toContain('sk-ant-legacy');

    // Removed by the user afterwards: not added back at the next start.
    store.save({ ...config, providers: [], services: {} });
    expect(await migrateLegacyAnthropicKey(store, secrets)).toBe(false);
    expect(store.getState().config.providers).toEqual([]);
  });

  it('does not override a report model already chosen', async () => {
    const secrets = new MemorySecrets();
    secrets.values.set('anthropic', 'sk-ant-legacy');
    store.save({ ...store.getState().config, services: { report: { primary: { provider: 'claude-cli' }, fallbacks: [] } } });

    expect(await migrateLegacyAnthropicKey(store, secrets)).toBe(true);
    expect(store.getState().config.services.report?.primary).toEqual({ provider: 'claude-cli' });
  });
});
