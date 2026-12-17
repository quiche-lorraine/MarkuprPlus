/**
 * IPC for the provider configuration file: read it, save it from the app,
 * show it in the file manager, and store the keys it refers to.
 */

import { BrowserWindow, ipcMain, shell } from 'electron';
import {
  isValidProviderSecretName,
  providerSecretService,
  type ProviderConfigSaveResult,
  type ProviderConnectionTestResult,
  type ProviderConfigState,
} from '../../shared/providerConfig';
import { IPC_CHANNELS } from '../../shared/types';
import type { ProviderConfigStore } from '../providers/ProviderConfigStore';
import { getProviderConfigStore } from '../providers';
import type { ProviderSecretStorage } from '../providers/providerSecrets';
import {
  migrateLegacyOpenAiTranscription,
  type TranscriptionSelection,
} from '../providers/legacyOpenAi';
import { migrateLegacyAnthropicKey } from '../providers/legacyAnthropic';
import type { IpcContext } from './types';
import { testProviderConnection } from '../providers/providerConnectionTest';

export interface ProviderConfigHandlerDeps {
  store?: ProviderConfigStore;
  getSecretStorage?: () => ProviderSecretStorage | null;
  getWindows?: () => BrowserWindow[];
  getSelection?: () => TranscriptionSelection | null;
}

export function registerProviderConfigHandlers(
  ctx: IpcContext,
  deps: ProviderConfigHandlerDeps = {},
): void {
  const store = deps.store ?? getProviderConfigStore();
  const getSecretStorage = deps.getSecretStorage ?? (() => ctx.getSettingsManager());
  const getWindows = deps.getWindows ?? (() => BrowserWindow.getAllWindows());
  const getSelection = deps.getSelection ?? (() => ctx.getSettingsManager());

  try {
    store.load();
  } catch (error) {
    console.error('[ProviderConfig] Failed to load the provider file:', error);
  }
  const secretStorage = getSecretStorage();
  const selection = getSelection();
  if (secretStorage && selection) {
    // One after the other: each one rewrites the file from the state it reads.
    void migrateLegacyOpenAiTranscription(store, secretStorage, selection)
      .catch((error) => {
        console.warn('[ProviderConfig] Could not move the OpenAI key to a provider:', error);
      })
      .then(() => migrateLegacyAnthropicKey(store, secretStorage))
      .catch((error) => {
        console.warn('[ProviderConfig] Could not move the Anthropic key to a provider:', error);
      });
  }
  store.watch();
  store.onChange((state) => {
    for (const window of getWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(IPC_CHANNELS.PROVIDERS_CONFIG_CHANGED, state);
      }
    }
  });

  ipcMain.handle(IPC_CHANNELS.PROVIDERS_CONFIG_GET, (): ProviderConfigState => store.getState());

  ipcMain.handle(
    IPC_CHANNELS.PROVIDERS_CONFIG_SAVE,
    (_event, config: unknown): ProviderConfigSaveResult => {
      try {
        return store.save(config);
      } catch (error) {
        console.error('[ProviderConfig] Failed to save the provider file:', error);
        return {
          success: false,
          issues: [{
            location: '(file)',
            message: `The file could not be written: ${error instanceof Error ? error.message : String(error)}`,
          }],
        };
      }
    },
  );

  ipcMain.handle(IPC_CHANNELS.PROVIDERS_CONFIG_REVEAL, (): boolean => {
    shell.showItemInFolder(store.filePath);
    return true;
  });

  ipcMain.handle(
    IPC_CHANNELS.PROVIDERS_SECRET_SET,
    async (_event, name: unknown, value: unknown): Promise<boolean> => {
      const storage = getSecretStorage();
      if (!storage || !isValidProviderSecretName(name)) return false;
      if (typeof value !== 'string' || value.trim().length === 0) return false;
      try {
        await storage.setApiKey(providerSecretService(name), value.trim());
        return true;
      } catch (error) {
        console.error(`[ProviderConfig] Failed to store the key "${name}":`, error);
        return false;
      }
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.PROVIDERS_TEST,
    async (_event, kind: unknown, provider: unknown, modelId?: unknown): Promise<ProviderConnectionTestResult> => {
      const storage = getSecretStorage();
      if (!storage) return { ok: false, message: 'Secure key storage is not available.' };
      return testProviderConnection(kind, provider, { secrets: storage }, modelId);
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.PROVIDERS_SECRET_HAS,
    async (_event, name: unknown): Promise<boolean> => {
      const storage = getSecretStorage();
      if (!storage || !isValidProviderSecretName(name)) return false;
      return storage.hasApiKey(providerSecretService(name));
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.PROVIDERS_SECRET_DELETE,
    async (_event, name: unknown): Promise<boolean> => {
      const storage = getSecretStorage();
      if (!storage || !isValidProviderSecretName(name)) return false;
      await storage.deleteApiKey(providerSecretService(name));
      return true;
    },
  );
}
