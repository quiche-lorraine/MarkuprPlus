import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BrowserWindow, ipcMain, shell } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '../../../src/shared/types';
import { registerProviderConfigHandlers } from '../../../src/main/ipc/providerConfigHandlers';
import { ProviderConfigStore } from '../../../src/main/providers/ProviderConfigStore';

function handler(channel: string) {
  const found = vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channel)?.[1];
  if (!found) throw new Error(`No handler for ${channel}`);
  return (...args: unknown[]) => found({} as Electron.IpcMainInvokeEvent, ...args);
}

describe('provider configuration IPC', () => {
  let directory: string;
  let store: ProviderConfigStore;
  let window: BrowserWindow;
  const secrets = new Map<string, string>();
  const storage = {
    getApiKey: vi.fn(async (service: string) => secrets.get(service) ?? null),
    setApiKey: vi.fn(async (service: string, key: string) => { secrets.set(service, key); }),
    deleteApiKey: vi.fn(async (service: string) => { secrets.delete(service); }),
    hasApiKey: vi.fn(async (service: string) => secrets.has(service)),
  };

  beforeEach(() => {
    vi.mocked(ipcMain.handle).mockClear();
    secrets.clear();
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'providers-ipc-'));
    store = new ProviderConfigStore(directory, { debounceMs: 20 });
    window = new BrowserWindow();
    registerProviderConfigHandlers(
      { getMainWindow: () => window, getPopover: () => null, getSettingsManager: () => null } as never,
      { store, getSecretStorage: () => storage, getWindows: () => [window] },
    );
  });

  afterEach(() => {
    store.dispose();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('creates the file at registration and returns its state', async () => {
    const state = await handler(IPC_CHANNELS.PROVIDERS_CONFIG_GET)();
    expect(state).toMatchObject({ path: path.join(directory, 'providers.json'), issues: [] });
    expect(fs.existsSync(path.join(directory, 'providers.json'))).toBe(true);
  });

  it('saves to the file and broadcasts the change to every window', async () => {
    const config = {
      version: 2,
      providers: [{
        id: 'eden', name: 'Eden AI', type: 'eden-ai',
        baseUrl: 'https://api.edenai.run/v2', apiKey: { keychain: 'eden' },
        models: [{ id: 'openai/gpt-4o', capabilities: ['report'] }],
      }],
    };
    const result = await handler(IPC_CHANNELS.PROVIDERS_CONFIG_SAVE)(config);
    expect(result).toMatchObject({ success: true });
    expect(JSON.parse(fs.readFileSync(store.filePath, 'utf8')).providers[0].id).toBe('eden');
    expect(window.webContents.send).toHaveBeenCalledWith(
      IPC_CHANNELS.PROVIDERS_CONFIG_CHANGED,
      expect.objectContaining({ issues: [] }),
    );
  });

  it('returns the problems of an invalid configuration without writing it', async () => {
    const result = await handler(IPC_CHANNELS.PROVIDERS_CONFIG_SAVE)({ version: 2, profiles: [{ id: 'Bad Id' }] });
    expect(result).toMatchObject({ success: false });
    expect((result as { issues: unknown[] }).issues.length).toBeGreaterThan(0);
  });

  it('stores keys in the keychain under the provider prefix, never in the file', async () => {
    await expect(handler(IPC_CHANNELS.PROVIDERS_SECRET_SET)('eden', ' sk-123 ')).resolves.toBe(true);
    expect(storage.setApiKey).toHaveBeenCalledWith('provider:eden', 'sk-123');
    await expect(handler(IPC_CHANNELS.PROVIDERS_SECRET_HAS)('eden')).resolves.toBe(true);
    expect(fs.readFileSync(store.filePath, 'utf8')).not.toContain('sk-123');
    await expect(handler(IPC_CHANNELS.PROVIDERS_SECRET_DELETE)('eden')).resolves.toBe(true);
    await expect(handler(IPC_CHANNELS.PROVIDERS_SECRET_HAS)('eden')).resolves.toBe(false);
  });

  it('refuses invalid key names and empty keys', async () => {
    await expect(handler(IPC_CHANNELS.PROVIDERS_SECRET_SET)('../openai', 'sk')).resolves.toBe(false);
    await expect(handler(IPC_CHANNELS.PROVIDERS_SECRET_SET)('eden', '   ')).resolves.toBe(false);
    expect(storage.setApiKey).not.toHaveBeenCalledWith('provider:../openai', expect.anything());
  });

  it('shows the file in the file manager', async () => {
    await handler(IPC_CHANNELS.PROVIDERS_CONFIG_REVEAL)();
    expect(shell.showItemInFolder).toHaveBeenCalledWith(store.filePath);
  });
});
