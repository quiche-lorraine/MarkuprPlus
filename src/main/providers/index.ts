import { app } from 'electron';
import { getSettingsManager, type SettingsManager } from '../settings/SettingsManager';
import { ProviderConfigStore } from './ProviderConfigStore';
import {
  applySelection,
  isServiceSelectionSetting,
  selectionFromConfig,
} from './serviceSelection';
import type { LegacyServiceSelection } from '../../shared/providerConfig';
import type { AnalysisModelSelections } from '../../shared/types';

export { ProviderConfigStore, serializeProviderConfig } from './ProviderConfigStore';
export { resolveApiKeyReference, type ProviderSecretStorage } from './providerSecrets';

let store: ProviderConfigStore | null = null;

/** What the settings selected before providers.json held the services. */
export function legacySelectionOf(settings: Pick<SettingsManager, 'getStored'>): LegacyServiceSelection {
  return {
    transcriptionProvider: settings.getStored('transcriptionProvider'),
    analysisProvider: settings.getStored('analysisProvider'),
    analysisModels: settings.getStored('analysisModelsByProvider') as Record<string, string> | undefined,
  };
}

/**
 * Makes the three selection settings read and write the services of the
 * provider file (see serviceSelection.ts).
 */
export function connectServiceSelection(settings: SettingsManager, configStore: ProviderConfigStore): void {
  settings.setOverlay({
    handles: isServiceSelectionSetting,
    read: (stored) => selectionFromConfig(configStore.getState().config, stored.analysisModelsByProvider),
    write: (key, value, stored) => {
      if (!isServiceSelectionSetting(key)) return false;
      const state = configStore.getState();
      if (state.issues.length > 0) {
        throw new Error('Fix the errors in providers.json before changing the provider.');
      }
      const models = (key === 'analysisModelsByProvider' ? value : stored.analysisModelsByProvider) as AnalysisModelSelections;
      const next = applySelection(state.config, key, value, models ?? {});
      if (next !== state.config) {
        const result = configStore.save(next);
        if (!result.success) {
          throw new Error(result.issues.map((issue) => issue.message).join(' '));
        }
      }
      // The models remembered for each built-in provider stay in the settings.
      return key !== 'analysisModelsByProvider';
    },
  });
}

/** The provider configuration file of this app, in the user data directory. */
/** The store if the app has already loaded it, without creating it. */
export function peekProviderConfigStore(): ProviderConfigStore | null {
  return store;
}

export function getProviderConfigStore(): ProviderConfigStore {
  if (!store) {
    const settings = getSettingsManager();
    store = new ProviderConfigStore(app.getPath('userData'), {
      legacySelection: () => legacySelectionOf(settings),
    });
    try {
      store.load();
    } catch (error) {
      console.error('[ProviderConfig] Failed to load the provider file:', error);
    }
    connectServiceSelection(settings, store);
  }
  return store;
}

export function disposeProviderConfigStore(): void {
  if (store) {
    getSettingsManager().setOverlay(null);
  }
  store?.dispose();
  store = null;
}
