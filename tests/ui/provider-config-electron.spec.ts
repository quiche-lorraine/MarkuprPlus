import { _electron as electron, expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { createElectronHarnessEnvironment } from '../fixtures/electronHarness';

const root = resolve(import.meta.dirname, '../..');

test('keeps the provider file and the app in step, without keys in the file', async () => {
  const harness = await createElectronHarnessEnvironment();
  const application = await electron.launch({ args: [root], env: harness.env });
  try {
    const page = await application.firstWindow();
    const filePath = resolve(harness.userDataDir, 'providers.json');

    const initial = await page.evaluate(() => window.markuprx.providers.getConfig());
    expect(initial.path).toBe(filePath);
    expect(initial.issues).toEqual([]);
    expect(JSON.parse(await readFile(filePath, 'utf8'))).toMatchObject({ version: 1, reportProviders: [] });

    // A key saved in the app goes to the keychain; the file only names it.
    expect(await page.evaluate(() => window.markuprx.providers.setSecret('openrouter', 'sk-or-test-123'))).toBe(true);
    const saved = await page.evaluate(() => window.markuprx.providers.saveConfig({
      version: 1,
      reportProviders: [{
        id: 'openrouter', name: 'OpenRouter', type: 'openai-compatible',
        baseUrl: 'https://openrouter.ai/api/v1', model: 'anthropic/claude', apiKey: { keychain: 'openrouter' },
      }],
    }));
    expect(saved.success).toBe(true);
    const written = await readFile(filePath, 'utf8');
    expect(JSON.parse(written).reportProviders[0].apiKey).toEqual({ keychain: 'openrouter' });
    expect(written).not.toContain('sk-or-test-123');
    expect(await page.evaluate(() => window.markuprx.providers.hasSecret('openrouter'))).toBe(true);

    // A key written in clear is refused with a clear message.
    const refused = await page.evaluate(() => window.markuprx.providers.saveConfig({
      version: 1,
      reportProviders: [{
        id: 'x', name: 'X', type: 'openai-compatible', baseUrl: 'https://x.test/v1', model: 'm', apiKey: 'sk-clear',
      }],
    }));
    expect(refused).toMatchObject({ success: false });
    expect(await readFile(filePath, 'utf8')).not.toContain('sk-clear');

    // An edit made by hand reaches the app.
    await page.evaluate(() => {
      const store = window as unknown as { __providerChanges: unknown[] };
      store.__providerChanges = [];
      window.markuprx.providers.onConfigChanged((state) => store.__providerChanges.push(state));
    });
    const edited = JSON.parse(written);
    edited.profiles = [{ id: 'playtest', name: 'Playtest', reportProvider: 'openrouter', language: 'fr' }];
    await writeFile(filePath, JSON.stringify(edited, null, 2));
    await expect.poll(
      () => page.evaluate(() => window.markuprx.providers.getConfig().then((state) => state.config.profiles.length)),
    ).toBe(1);
    await expect.poll(
      () => page.evaluate(() => (window as unknown as { __providerChanges: unknown[] }).__providerChanges.length),
    ).toBeGreaterThan(0);

    // A broken file is reported, and the last valid configuration stays in use.
    await writeFile(filePath, '{ "version": 1,\n  oops }');
    await expect.poll(
      () => page.evaluate(() => window.markuprx.providers.getConfig().then((state) => state.issues[0]?.location ?? '')),
    ).toMatch(/^line 2, column \d+$/);
    const kept = await page.evaluate(() => window.markuprx.providers.getConfig());
    expect(kept.config.profiles[0].id).toBe('playtest');
  } finally {
    await application.close();
    await harness.cleanup();
  }
});
