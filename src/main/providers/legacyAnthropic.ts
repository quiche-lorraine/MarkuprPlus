/**
 * Earlier versions had a built-in "Anthropic API" report provider, which read
 * the key saved in Settings > Advanced, and was the default report model. It
 * is now an ordinary provider of type "anthropic" in providers.json. At
 * startup, a key saved by an earlier version becomes that provider, once, and
 * the report service keeps using it when the file named no report model.
 */

import {
  ANTHROPIC_SECRET_NAME,
  anthropicProviderEntry,
  DEFAULT_ANTHROPIC_MODEL,
  freeId,
  providerSecretService,
} from '../../shared/providerConfig';
import type { ProviderConfigStore } from './ProviderConfigStore';
import type { ProviderSecretStorage } from './providerSecrets';

/** Returns true when the provider file was changed. */
export async function migrateLegacyAnthropicKey(
  store: ProviderConfigStore,
  storage: ProviderSecretStorage,
): Promise<boolean> {
  const legacyKey = (await storage.getApiKey(ANTHROPIC_SECRET_NAME))?.trim();
  if (!legacyKey) return false;
  const secret = providerSecretService(ANTHROPIC_SECRET_NAME);
  // Already done once: the user may have removed or changed the provider since.
  if (await storage.hasApiKey(secret)) return false;
  await storage.setApiKey(secret, legacyKey);

  const state = store.getState();
  // Never rewrite a file the user is fixing by hand.
  if (state.issues.length > 0) return false;
  const config = structuredClone(state.config);
  let provider = config.providers.find((entry) => entry.type === 'anthropic');
  if (!provider) {
    const taken = new Set(config.providers.map((entry) => entry.id));
    provider = anthropicProviderEntry(freeId('anthropic', taken), [DEFAULT_ANTHROPIC_MODEL]);
    config.providers.push(provider);
  }
  config.services.report ??= { primary: { provider: provider.id }, fallbacks: [] };
  return store.save(config).success;
}
