/**
 * Earlier versions sent recorded narration to OpenAI whenever an OpenAI key
 * was saved in the settings. That key now backs an ordinary "openai"
 * transcription provider in providers.json:
 * - at startup, a key saved by an earlier version becomes that provider once;
 * - a key typed later (onboarding, settings) is copied to it.
 * In both cases the provider is selected, as saving an OpenAI key used to
 * select OpenAI transcription. Without a key, local Whisper stays the default.
 */

import {
  modelsFor,
  providerSecretService,
  type ProviderConfig,
  type ProviderEntryConfig,
} from '../../shared/providerConfig';
import { LOCAL_WHISPER_PROVIDER_ID, type AppSettings } from '../../shared/types';
import type { ProviderConfigStore } from './ProviderConfigStore';
import type { ProviderSecretStorage } from './providerSecrets';

export const LEGACY_OPENAI_SECRET = 'openai';
export const LEGACY_OPENAI_PROVIDER_ID = 'openai';

export interface TranscriptionSelection {
  get(key: 'transcriptionProvider'): AppSettings['transcriptionProvider'];
  set(key: 'transcriptionProvider', value: AppSettings['transcriptionProvider']): void;
}

const OPENAI_PROVIDER: ProviderEntryConfig = {
  id: LEGACY_OPENAI_PROVIDER_ID,
  name: 'OpenAI',
  type: 'openai-compatible',
  baseUrl: 'https://api.openai.com/v1',
  apiKey: { keychain: LEGACY_OPENAI_SECRET },
  models: [{ id: 'whisper-1', capabilities: ['transcription'], timestamps: true }],
};

/**
 * Startup: turn a key saved by an earlier version into the "openai" provider,
 * once. Returns true when the provider was added.
 */
export async function migrateLegacyOpenAiTranscription(
  store: ProviderConfigStore,
  storage: ProviderSecretStorage,
  selection: TranscriptionSelection,
): Promise<boolean> {
  const legacyKey = (await storage.getApiKey(LEGACY_OPENAI_SECRET))?.trim();
  if (!legacyKey) return false;
  // Already done once: the user may have removed or changed the provider since.
  if (await storage.hasApiKey(providerSecretService(LEGACY_OPENAI_SECRET))) return false;
  return adoptOpenAiKey(store, storage, selection, legacyKey);
}

/**
 * A key was typed in the OpenAI field: store it for the provider, add the
 * provider if the file has none by that id, and select it.
 * Returns true when the provider is configured and selected.
 */
export async function adoptOpenAiKey(
  store: ProviderConfigStore,
  storage: ProviderSecretStorage,
  selection: TranscriptionSelection,
  key: string,
): Promise<boolean> {
  const trimmed = key.trim();
  if (!trimmed) return false;
  await storage.setApiKey(providerSecretService(LEGACY_OPENAI_SECRET), trimmed);

  const state = store.getState();
  // Never rewrite a file the user is fixing by hand.
  if (state.issues.length > 0) return false;

  const existing = state.config.providers.find((p) => p.id === LEGACY_OPENAI_PROVIDER_ID);
  if (!existing) {
    const config: ProviderConfig = {
      ...state.config,
      providers: [...state.config.providers, structuredClone(OPENAI_PROVIDER)],
    };
    const result = store.save(config);
    if (!result.success) return false;
  } else if (modelsFor(existing, 'transcription').length === 0) {
    // The user turned "openai" into something else: leave it as it is.
    return false;
  }

  if (selection.get('transcriptionProvider') === LOCAL_WHISPER_PROVIDER_ID) {
    selection.set('transcriptionProvider', LEGACY_OPENAI_PROVIDER_ID);
  }
  return true;
}
