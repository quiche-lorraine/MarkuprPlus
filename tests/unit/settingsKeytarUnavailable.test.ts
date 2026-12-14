/**
 * keytar's native addon needs libsecret on Linux. When it cannot load, the
 * settings manager must still work and keep API keys in the encrypted store.
 */

import { describe, expect, it, vi } from 'vitest';

const { secureStores } = vi.hoisted(() => ({
  secureStores: [] as Array<Map<string, unknown>>,
}));

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => '/tmp/qa-assistant-keytar-test'),
    getName: vi.fn(() => 'markuprx'),
    getVersion: vi.fn(() => '3.2.0'),
    isReady: vi.fn(() => true),
  },
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() },
  safeStorage: {
    isEncryptionAvailable: vi.fn(() => true),
    encryptString: vi.fn((value: string) => Buffer.from(`encrypted:${value}`)),
    decryptString: vi.fn((value: Buffer) => value.toString().replace('encrypted:', '')),
  },
}));

vi.mock('electron-store', () => ({
  default: vi.fn().mockImplementation((options?: { name?: string; defaults?: Record<string, unknown> }) => {
    const data = new Map<string, unknown>(Object.entries(options?.defaults ?? {}));
    if (options?.name === 'secure-keys') secureStores.push(data);
    return {
      get: vi.fn((key: string, fallback?: unknown) => (data.has(key) ? data.get(key) : fallback)),
      set: vi.fn((key: string | Record<string, unknown>, value?: unknown) => {
        if (typeof key === 'object') {
          for (const [entryKey, entryValue] of Object.entries(key)) data.set(entryKey, entryValue);
        } else {
          data.set(key, value);
        }
      }),
      delete: vi.fn((key: string) => data.delete(key)),
      clear: vi.fn(() => data.clear()),
      has: vi.fn((key: string) => data.has(key)),
      get store() {
        return Object.fromEntries(data);
      },
      path: '/tmp/qa-assistant-keytar-test/settings.json',
    };
  }),
}));

vi.mock('keytar', () => {
  throw new Error('libsecret-1.so.0: cannot open shared object file: No such file or directory');
});

vi.mock('fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('fs/promises')>()),
  chmod: vi.fn(() => Promise.resolve()),
}));

describe('SettingsManager without keytar', () => {
  it('loads, then stores and reads API keys through the encrypted fallback', async () => {
    const { SettingsManager } = await import('../../src/main/settings/SettingsManager');
    const settings = new SettingsManager();

    await settings.setApiKey('openai', 'sk-fallback-key');

    expect(await settings.getApiKey('openai')).toBe('sk-fallback-key');
    expect(JSON.stringify([...secureStores.flatMap((store) => [...store.values()])]))
      .not.toContain('sk-fallback-key');
  });
});
