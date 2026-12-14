import { _electron as electron, expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { mkdir, stat, truncate, writeFile } from 'node:fs/promises';
import { createElectronHarnessEnvironment } from '../fixtures/electronHarness';

const root = resolve(import.meta.dirname, '../..');

test('shows background model progress and download failures in Settings', async () => {
  const harness = await createElectronHarnessEnvironment();
  const application = await electron.launch({ args: [root], env: harness.env });
  try {
    const popover = await application.firstWindow();
    await popover.waitForLoadState('domcontentloaded');
    await application.evaluate(({ ipcMain, BrowserWindow }) => {
      ipcMain.removeHandler('markuprx:whisper:check-model');
      ipcMain.handle('markuprx:whisper:check-model', () => ({
        hasAnyModel: false, defaultModel: null, downloadedModels: [],
        recommendedModel: 'tiny', recommendedModelSizeMB: 75,
        downloadStatus: { model: 'tiny', isDownloading: true, percent: 12, error: null },
      }));
      BrowserWindow.getAllWindows().forEach((window) => window.show());
    });
    const workspacePromise = application.waitForEvent('window', {
      predicate: (candidate) => candidate.url().includes('window=workspace'),
      timeout: 15_000,
    });
    await popover.getByRole('button', { name: 'Open Workspace' }).click();
    const page = await workspacePromise;
    await page.waitForLoadState('domcontentloaded');
    await page.getByRole('navigation', { name: 'Workspace' })
      .getByRole('button', { name: 'Settings', exact: true })
      .click();
    await page.locator('#markuprx-settings-advanced').scrollIntoViewIfNeeded();
    const vocabularyHints = page.getByRole('textbox', { name: 'Whisper vocabulary hints', exact: true });
    await vocabularyHints.fill('card, potion, HUD');
    await vocabularyHints.blur();
    await expect.poll(() => page.evaluate(() => window.markuprx.settings.get('localWhisperPrompt')))
      .toBe('card, potion, HUD');
    await expect(page.getByText('Downloading tiny (12%). You can keep using the app.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Downloading…', exact: true })).toBeDisabled();
    await application.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send('markuprx:whisper:download-progress', { model: 'tiny', percent: 42 });
      }
    });
    await expect(page.getByText('Downloading tiny (42%). You can keep using the app.')).toBeVisible();
    await application.evaluate(({ ipcMain, BrowserWindow }) => {
      ipcMain.removeHandler('markuprx:whisper:check-model');
      ipcMain.handle('markuprx:whisper:check-model', () => ({
        hasAnyModel: false, defaultModel: null, downloadedModels: [],
        recommendedModel: 'tiny', recommendedModelSizeMB: 75,
        downloadStatus: { model: 'tiny', isDownloading: false, percent: 42, error: 'Network unavailable' },
      }));
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send('markuprx:whisper:download-error', { model: 'tiny', error: 'Network unavailable' });
      }
    });
    await expect(page.getByText('Network unavailable', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Repair local transcription', exact: true })).toBeEnabled();
  } finally {
    await application.close();
    await harness.cleanup();
  }
});

test('lists, deletes and chooses the default local Whisper model in Settings', async () => {
  const harness = await createElectronHarnessEnvironment();
  // Sparse files with the expected sizes stand in for downloaded models.
  const modelsDirectory = resolve(harness.userDataDir, 'whisper-models');
  await mkdir(modelsDirectory, { recursive: true });
  for (const [file, size] of [['ggml-tiny.bin', 75_000_000], ['ggml-base.bin', 142_000_000]] as const) {
    await writeFile(resolve(modelsDirectory, file), '');
    await truncate(resolve(modelsDirectory, file), size);
  }
  const application = await electron.launch({ args: [root], env: harness.env });
  try {
    const popover = await application.firstWindow();
    await popover.waitForLoadState('domcontentloaded');
    await application.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().forEach((window) => window.show());
    });
    const workspacePromise = application.waitForEvent('window', {
      predicate: (candidate) => candidate.url().includes('window=workspace'),
      timeout: 15_000,
    });
    await popover.getByRole('button', { name: 'Open Workspace' }).click();
    const page = await workspacePromise;
    await page.waitForLoadState('domcontentloaded');
    await page.getByRole('navigation', { name: 'Workspace' })
      .getByRole('button', { name: 'Settings', exact: true })
      .click();
    await page.locator('#markuprx-settings-advanced').scrollIntoViewIfNeeded();

    const list = page.getByRole('list', { name: 'Whisper models' });
    const row = (model: string) => list.locator(`li[data-model="${model}"]`);
    await expect(list.getByRole('listitem')).toHaveCount(6);
    await expect(row('base')).toContainText('base · in use');
    await expect(row('tiny')).toContainText('downloaded');
    await expect(row('small').getByRole('button', { name: 'Download the small model' })).toBeVisible();

    const defaultModel = page.getByRole('combobox', { name: 'Default Whisper model' });
    await expect(defaultModel).toHaveValue('auto');
    await defaultModel.selectOption('tiny');
    await expect(row('tiny')).toContainText('tiny · in use');
    await expect.poll(() => page.evaluate(() => window.markuprx.settings.get('localWhisperModel'))).toBe('tiny');
    await expect.poll(() => page.evaluate(() => window.markuprx.whisper.checkModel()))
      .toMatchObject({ defaultModel: 'tiny' });

    await row('tiny').getByRole('button', { name: 'Delete the tiny model' }).click();
    await row('tiny').getByRole('button', { name: 'Confirm deleting the tiny model' }).click();
    await expect(row('tiny').getByRole('button', { name: 'Download the tiny model' })).toBeVisible();
    await expect(page.getByText('tiny is not downloaded: the best downloaded model is used instead.')).toBeVisible();
    await expect(row('base')).toContainText('base · in use');
    await expect(stat(resolve(modelsDirectory, 'ggml-tiny.bin'))).rejects.toThrow();

    await defaultModel.selectOption('auto');
    await expect(page.getByText('tiny is not downloaded', { exact: false })).toHaveCount(0);
  } finally {
    await application.close();
    await harness.cleanup();
  }
});

test('downloads and reuses a real Whisper model automatically on desktop startup', async () => {
  test.skip(process.env.QA_ASSISTANT_TEST_WHISPER_DOWNLOAD !== '1', 'Opt-in 75 MB public model download');
  test.setTimeout(180_000);
  const harness = await createElectronHarnessEnvironment();
  const env = { ...harness.env, MARKUPRX_E2E_DOWNLOAD_MODELS: '1' };
  let application = await electron.launch({ args: [root], env });
  try {
    let page = await application.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await expect.poll(
      async () => {
        const status = await page.evaluate(() => window.markuprx.whisper.checkModel());
        if (status.downloadStatus?.error) throw new Error(status.downloadStatus.error);
        return status.hasAnyModel;
      },
      { timeout: 150_000, intervals: [250, 500, 1000] },
    ).toBe(true);
    const modelPath = resolve(harness.userDataDir, 'whisper-models/ggml-tiny.bin');
    const downloaded = await stat(modelPath);
    expect(downloaded.size).toBeGreaterThan(70_000_000);
    await application.close();
    application = await electron.launch({ args: [root], env });
    page = await application.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await expect.poll(() => page.evaluate(() => window.markuprx.whisper.checkModel()))
      .toMatchObject({ hasAnyModel: true, defaultModel: 'tiny', downloadStatus: { isDownloading: false } });
    expect((await stat(modelPath)).mtimeMs).toBe(downloaded.mtimeMs);
  } finally {
    await application.close();
    await harness.cleanup();
  }
});
