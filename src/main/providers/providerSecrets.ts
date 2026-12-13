/**
 * Resolves the API key a provider names in the configuration file.
 *
 * The file only holds a reference: {"keychain": name} points at a secret
 * saved by the app in the system keychain (or its encrypted fallback), and
 * {"env": NAME} at an environment variable.
 */

import {
  providerSecretService,
  type ApiKeyReference,
} from '../../shared/providerConfig';

/** The part of the settings manager that stores secrets. */
export interface ProviderSecretStorage {
  getApiKey(service: string): Promise<string | null>;
  setApiKey(service: string, key: string): Promise<void>;
  deleteApiKey(service: string): Promise<void>;
  hasApiKey(service: string): Promise<boolean>;
}

export async function resolveApiKeyReference(
  reference: ApiKeyReference | undefined,
  storage: ProviderSecretStorage,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  if (!reference) return null;
  if ('env' in reference) {
    const value = env[reference.env]?.trim();
    return value ? value : null;
  }
  const value = (await storage.getApiKey(providerSecretService(reference.keychain)))?.trim();
  return value ? value : null;
}
