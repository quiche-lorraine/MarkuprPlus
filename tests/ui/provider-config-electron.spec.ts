import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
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

function isWorkspacePage(page: Page): boolean {
  return page.url().includes('window=workspace');
}

async function showProvidersTab(application: ElectronApplication): Promise<Page> {
  const popover = await application.firstWindow();
  await popover.waitForLoadState('domcontentloaded');
  const opened = application.waitForEvent('window', { predicate: isWorkspacePage, timeout: 15_000 });
  await application.evaluate(({ BrowserWindow }, url) => {
    BrowserWindow.getAllWindows().find((window) => window.webContents.getURL() === url)?.show();
  }, popover.url());
  await popover.getByRole('button', { name: 'Open Workspace' }).click();
  const workspace = await opened;
  await workspace.waitForLoadState('domcontentloaded');
  await workspace.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Settings', exact: true }).click();
  await workspace.locator('#markuprx-settings-tab-providers').click();
  return workspace;
}

test('adds, tests, edits and removes a report provider from the Providers tab', async () => {
  // A local server standing in for an OpenAI-compatible API.
  const requests: Array<{ url: string; authorization: string; body: string }> = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      requests.push({ url: request.url ?? '', authorization: request.headers.authorization ?? '', body });
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'OK' } }] }));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as AddressInfo).port;

  const harness = await createElectronHarnessEnvironment();
  const application = await electron.launch({ args: [root], env: harness.env });
  try {
    const page = await showProvidersTab(application);
    const filePath = resolve(harness.userDataDir, 'providers.json');
    await expect(page.getByText(filePath)).toBeVisible();

    await page.getByRole('button', { name: 'Add report provider' }).click();
    const form = page.getByRole('form', { name: 'New report provider' });
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(form.getByRole('alert')).toHaveText('Give the provider a name.');

    await form.getByLabel('Name').fill('Local Router');
    await form.getByLabel('API address').fill(`http://127.0.0.1:${port}/v1`);
    await form.getByLabel('Model').fill('test-model');
    await form.getByLabel('Key', { exact: true }).fill('sk-local-secret');
    await form.getByRole('button', { name: 'Test connection' }).click();
    await expect(form.getByRole('status')).toContainText(`Local Router answered with test-model on 127.0.0.1:${port}`);
    expect(requests.at(-1)).toMatchObject({ url: '/v1/chat/completions', authorization: 'Bearer sk-local-secret' });

    await form.getByRole('button', { name: 'Save' }).click();
    const row = page.getByRole('group', { name: 'Local Router report provider' });
    await expect(row).toContainText(`127.0.0.1:${port} · test-model`);
    await expect(row).toContainText('Key saved in the system keychain');
    const written = await readFile(filePath, 'utf8');
    expect(JSON.parse(written).reportProviders).toEqual([{
      id: 'local-router', name: 'Local Router', type: 'openai-compatible',
      baseUrl: `http://127.0.0.1:${port}/v1`, model: 'test-model', apiKey: { keychain: 'local-router' },
    }]);
    expect(written).not.toContain('sk-local-secret');

    await row.getByRole('button', { name: 'Test', exact: true }).click();
    await expect(row.getByRole('status')).toContainText('Local Router answered with test-model');

    await row.getByRole('button', { name: 'Edit' }).click();
    const edit = page.getByRole('form', { name: 'Edit report provider' });
    await edit.getByLabel('Model').fill('other-model');
    await edit.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('group', { name: 'Local Router report provider' })).toContainText('other-model');
    expect(JSON.parse(await readFile(filePath, 'utf8')).reportProviders[0]).toMatchObject({
      id: 'local-router', model: 'other-model', apiKey: { keychain: 'local-router' },
    });

    page.once('dialog', (dialog) => void dialog.accept());
    await page.getByRole('button', { name: 'Remove Local Router' }).click();
    await expect(page.getByRole('group', { name: 'Local Router report provider' })).toHaveCount(0);
    expect(JSON.parse(await readFile(filePath, 'utf8')).reportProviders).toEqual([]);
    expect(await page.evaluate(() => window.markuprx.providers.hasSecret('local-router'))).toBe(false);
  } finally {
    await application.close();
    await harness.cleanup();
    await new Promise<void>((done) => server.close(() => done()));
  }
});
