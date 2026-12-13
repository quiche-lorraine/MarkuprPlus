import { app } from 'electron';
import { ProviderConfigStore } from './ProviderConfigStore';

export { ProviderConfigStore, serializeProviderConfig } from './ProviderConfigStore';
export { resolveApiKeyReference, type ProviderSecretStorage } from './providerSecrets';

let store: ProviderConfigStore | null = null;

/** The provider configuration file of this app, in the user data directory. */
export function getProviderConfigStore(): ProviderConfigStore {
  if (!store) {
    store = new ProviderConfigStore(app.getPath('userData'));
  }
  return store;
}

export function disposeProviderConfigStore(): void {
  store?.dispose();
  store = null;
}
