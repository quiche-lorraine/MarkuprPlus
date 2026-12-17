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
    expect(JSON.parse(await readFile(filePath, 'utf8'))).toMatchObject({ version: 2, providers: [] });

    // A key saved in the app goes to the keychain; the file only names it.
    expect(await page.evaluate(() => window.markuprx.providers.setSecret('openrouter', 'sk-or-test-123'))).toBe(true);
    const saved = await page.evaluate(() => window.markuprx.providers.saveConfig({
      version: 2,
      providers: [{
        id: 'openrouter', name: 'OpenRouter', type: 'openai-compatible',
        baseUrl: 'https://openrouter.ai/api/v1', apiKey: { keychain: 'openrouter' },
        models: [{ id: 'anthropic/claude', capabilities: ['report'] }],
      }],
      services: {},
      profiles: [],
    }));
    expect(saved.success).toBe(true);
    const written = await readFile(filePath, 'utf8');
    expect(JSON.parse(written).providers[0].apiKey).toEqual({ keychain: 'openrouter' });
    expect(written).not.toContain('sk-or-test-123');
    expect(await page.evaluate(() => window.markuprx.providers.hasSecret('openrouter'))).toBe(true);

    // A key written in clear is refused with a clear message.
    const refused = await page.evaluate(() => window.markuprx.providers.saveConfig({
      version: 2,
      providers: [{
        id: 'x', name: 'X', type: 'openai-compatible', baseUrl: 'https://x.test/v1', apiKey: 'sk-clear',
        models: [{ id: 'm', capabilities: ['report'] }],
      }],
      services: {},
      profiles: [],
    } as never));
    expect(refused).toMatchObject({ success: false });
    expect(await readFile(filePath, 'utf8')).not.toContain('sk-clear');

    // An edit made by hand reaches the app.
    await page.evaluate(() => {
      const store = window as unknown as { __providerChanges: unknown[] };
      store.__providerChanges = [];
      window.markuprx.providers.onConfigChanged((state) => store.__providerChanges.push(state));
    });
    const edited = JSON.parse(written);
    edited.profiles = [{ id: 'playtest', name: 'Playtest', model: { provider: 'openrouter' }, language: 'fr' }];
    await writeFile(filePath, JSON.stringify(edited, null, 2));
    await expect.poll(
      () => page.evaluate(() => window.markuprx.providers.getConfig().then((state) => state.config.profiles.length)),
    ).toBe(1);
    await expect.poll(
      () => page.evaluate(() => (window as unknown as { __providerChanges: unknown[] }).__providerChanges.length),
    ).toBeGreaterThan(0);

    // A broken file is reported, and the last valid configuration stays in use.
    await writeFile(filePath, '{ "version": 2,\n  oops }');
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
  await workspace.locator('#markuprx-settings-providers').scrollIntoViewIfNeeded();
  return workspace;
}

test('adds, tests, edits and removes a provider, then chooses it for the report service', async () => {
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

    await page.getByRole('button', { name: 'Add provider' }).click();
    const form = page.getByRole('form', { name: 'New provider' });
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(form.getByRole('alert')).toHaveText('Give the provider a name.');

    await form.getByLabel('Name').fill('Local Router');
    await form.getByLabel('API address').fill(`http://127.0.0.1:${port}/v1`);
    await form.getByLabel('Model 1', { exact: true }).fill('test-model');
    await form.getByLabel('Key', { exact: true }).fill('sk-local-secret');
    await form.getByRole('button', { name: 'Test connection' }).click();
    await expect(form.getByRole('status')).toContainText(`Local Router answered with test-model on 127.0.0.1:${port}`);
    expect(requests.at(-1)).toMatchObject({ url: '/v1/chat/completions', authorization: 'Bearer sk-local-secret' });

    await form.getByRole('button', { name: 'Save' }).click();
    const row = page.getByRole('group', { name: 'Local Router provider' });
    await expect(row).toContainText(`127.0.0.1:${port}`);
    await expect(row).toContainText('test-model · report');
    await expect(row).toContainText('Key saved in the system keychain');
    const written = await readFile(filePath, 'utf8');
    expect(JSON.parse(written).providers).toEqual([{
      id: 'local-router', name: 'Local Router', type: 'openai-compatible',
      baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: { keychain: 'local-router' },
      models: [{ id: 'test-model', capabilities: ['report'] }],
    }]);
    expect(written).not.toContain('sk-local-secret');

    await row.getByRole('button', { name: 'Test', exact: true }).click();
    await expect(row.getByRole('status')).toContainText('Local Router answered with test-model');

    await row.getByRole('button', { name: 'Edit' }).click();
    const edit = page.getByRole('form', { name: 'Edit provider Local Router' });
    await edit.getByLabel('Model 1', { exact: true }).fill('other-model');
    await edit.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('group', { name: 'Local Router provider' })).toContainText('other-model');
    expect(JSON.parse(await readFile(filePath, 'utf8')).providers[0]).toMatchObject({
      id: 'local-router', models: [{ id: 'other-model' }], apiKey: { keychain: 'local-router' },
    });

    // The report service uses it, with Local Rules as the fallback.
    const report = page.getByRole('group', { name: 'Report service' });
    await report.getByLabel('Report primary model').selectOption('local-router|other-model');
    await report.getByLabel('Add a report fallback').selectOption('rules|');
    await expect(report.getByRole('button', { name: 'Remove fallback Local Rules' })).toBeVisible();
    await expect.poll(async () => JSON.parse(await readFile(filePath, 'utf8')).services?.report).toEqual({
      primary: { provider: 'local-router', model: 'other-model' },
      fallbacks: [{ provider: 'rules' }],
    });

    page.once('dialog', (dialog) => void dialog.accept());
    await page.getByRole('button', { name: 'Remove Local Router' }).click();
    await expect(page.getByRole('group', { name: 'Local Router provider' })).toHaveCount(0);
    const afterRemoval = JSON.parse(await readFile(filePath, 'utf8'));
    expect(afterRemoval.providers).toEqual([]);
    expect(afterRemoval.services.report).toEqual({ primary: { provider: 'rules' }, fallbacks: [] });
    expect(await page.evaluate(() => window.markuprx.providers.hasSecret('local-router'))).toBe(false);
  } finally {
    await application.close();
    await harness.cleanup();
    await new Promise<void>((done) => server.close(() => done()));
  }
});

test('declares an Anthropic provider for reports only', async () => {
  const harness = await createElectronHarnessEnvironment();
  const application = await electron.launch({ args: [root], env: harness.env });
  try {
    const page = await showProvidersTab(application);
    await page.getByRole('button', { name: 'Add provider' }).click();
    const form = page.getByRole('form', { name: 'New provider' });
    await form.getByLabel('Name').fill('Anthropic');
    await form.getByLabel('Type').selectOption('anthropic');
    await expect(form.getByLabel('API address')).toHaveValue('https://api.anthropic.com');
    await form.getByLabel('Model 1', { exact: true }).fill('claude-sonnet-4-5');
    await form.getByLabel('Key', { exact: true }).fill('sk-ant-secret');
    await expect(form.getByText('Transcription', { exact: true })).toHaveCount(0);
    if (process.env.QA_ASSISTANT_SCREENSHOT_DIR) {
      await form.screenshot({ path: resolve(process.env.QA_ASSISTANT_SCREENSHOT_DIR, 'anthropic-provider.png') });
    }

    await form.getByRole('button', { name: 'Save' }).click();
    const row = page.getByRole('group', { name: 'Anthropic provider' });
    await expect(row).toContainText('claude-sonnet-4-5 · report');
    const text = await readFile(resolve(harness.userDataDir, 'providers.json'), 'utf8');
    expect(text).not.toContain('sk-ant-secret');
    const saved = JSON.parse(text);
    expect(saved.providers[0]).toMatchObject({
      type: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      models: [{ id: 'claude-sonnet-4-5', capabilities: ['report'] }],
    });
  } finally {
    await application.close();
    await harness.cleanup();
  }
});

test('adds, edits and removes report profiles, and resets the default one', async () => {
  const harness = await createElectronHarnessEnvironment();
  const application = await electron.launch({ args: [root], env: harness.env });
  try {
    const page = await showProvidersTab(application);
    const filePath = resolve(harness.userDataDir, 'providers.json');
    const profilesInFile = async () => {
      try {
        return JSON.parse(await readFile(filePath, 'utf8')).profiles ?? [];
      } catch {
        return [];
      }
    };

    const defaultRow = page.getByRole('group', { name: 'Default report profile' });
    await expect(defaultRow).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reset the default profile' })).toHaveCount(0);

    await page.getByRole('button', { name: 'Add report profile' }).click();
    const form = page.getByRole('form', { name: 'New report profile' });
    await form.getByLabel('Language').fill('');
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(form.getByRole('alert')).toHaveText('Give the profile a name.');

    await form.getByLabel('Name').fill('Playtest FR');
    await form.getByLabel('Language').fill('fr');
    await form.getByLabel('Format').selectOption('json');
    await form.getByLabel('Instructions').fill('Group the items by game screen.');
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('group', { name: 'Playtest FR report profile' })).toBeVisible();
    expect(await profilesInFile()).toEqual([{
      id: 'playtest-fr', name: 'Playtest FR', prompt: 'Group the items by game screen.', format: 'json', language: 'fr',
    }]);

    await page.getByRole('group', { name: 'Playtest FR report profile' }).getByRole('button', { name: 'Edit' }).click();
    const edit = page.getByRole('form', { name: 'Edit report profile Playtest FR' });
    await edit.getByLabel('Report provider').selectOption('claude-cli');
    await edit.getByLabel('Model').fill('test-model');
    await edit.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('group', { name: 'Playtest FR report profile' })).toContainText('test-model');
    expect((await profilesInFile())[0]).toMatchObject({
      id: 'playtest-fr', model: { provider: 'claude-cli', model: 'test-model' }, language: 'fr',
    });

    await defaultRow.getByRole('button', { name: 'Edit' }).click();
    const editDefault = page.getByRole('form', { name: 'Edit report profile Default' });
    await editDefault.getByLabel('Language').fill('fr');
    await editDefault.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('button', { name: 'Reset the default profile' })).toBeVisible();
    const withDefault = await profilesInFile();
    expect(withDefault.find((profile: { id: string }) => profile.id === 'default')).toMatchObject({ language: 'fr' });
    expect(withDefault.find((profile: { id: string }) => profile.id === 'default')).not.toHaveProperty('prompt');

    page.once('dialog', (dialog) => void dialog.accept());
    await page.getByRole('button', { name: 'Reset the default profile' }).click();
    await expect(page.getByRole('button', { name: 'Reset the default profile' })).toHaveCount(0);
    expect((await profilesInFile()).map((profile: { id: string }) => profile.id)).toEqual(['playtest-fr']);

    page.once('dialog', (dialog) => void dialog.accept());
    await page.getByRole('button', { name: 'Remove Playtest FR' }).click();
    await expect(page.getByRole('group', { name: 'Playtest FR report profile' })).toHaveCount(0);
    expect(await profilesInFile()).toEqual([]);
  } finally {
    await application.close();
    await harness.cleanup();
  }
});
