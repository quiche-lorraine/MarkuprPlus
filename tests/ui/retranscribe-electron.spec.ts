import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createElectronHarnessEnvironment } from '../fixtures/electronHarness';

const root = resolve(import.meta.dirname, '../..');

function isWorkspacePage(page: Page): boolean {
  return page.url().includes('window=workspace');
}

test('transcribes a saved session again with a provider, after confirming the edits are replaced', async () => {
  // A local server standing in for an OpenAI-compatible transcription API.
  const requests: string[] = [];
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      requests.push(request.url ?? '');
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({
        text: 'The checkout total is wrong. The coupon field is hidden.',
        segments: [
          { text: 'The checkout total is wrong.', start: 1, end: 3 },
          { text: 'The coupon field is hidden.', start: 12, end: 14 },
        ],
      }));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as AddressInfo).port;

  const harness = await createElectronHarnessEnvironment();
  const sessionId = 'retranscribe-session';
  const sessionDir = join(harness.outputRoot, sessionId);
  await mkdir(sessionDir, { recursive: true });
  await writeFile(join(sessionDir, 'session-audio.webm'), Buffer.from('not really audio'));
  await writeFile(join(sessionDir, 'metadata.json'), JSON.stringify({
    sessionId,
    startTime: 1_700_000_000_000,
    endTime: 1_700_000_030_000,
    itemCount: 1,
    screenshotCount: 0,
    source: { id: 'window:retranscribe', name: 'Checkout Page' },
    environment: { os: 'test', version: '1' },
    reviewedAt: '2026-12-01T10:00:00.000Z',
    reviewFeedbackItems: [{
      id: 'item-1',
      transcription: 'Edited by hand before the new transcription.',
      timestamp: 1_700_000_001_000,
      reviewItemKind: 'feedback',
      screenshots: [],
    }],
  }), 'utf8');
  await writeFile(join(sessionDir, 'feedback-report.md'), '# Checkout Page\n\nEdited by hand before the new transcription.\n', 'utf8');
  await writeFile(join(harness.userDataDir, 'providers.json'), JSON.stringify({
    version: 1,
    transcriptionProviders: [{
      id: 'local-speech', name: 'Local Speech', type: 'openai-compatible',
      baseUrl: `http://127.0.0.1:${port}/v1`, model: 'whisper-1',
    }],
    reportProviders: [],
    profiles: [],
  }), 'utf8');

  const application = await electron.launch({ args: [root], env: harness.env });
  try {
    const popover = await application.firstWindow();
    await popover.waitForLoadState('domcontentloaded');
    const opened = application.waitForEvent('window', { predicate: isWorkspacePage, timeout: 15_000 });
    await popover.getByRole('button', { name: 'Open Workspace' }).click();
    const workspace = await opened;
    await workspace.waitForLoadState('domcontentloaded');
    await workspace.getByRole('navigation', { name: 'Workspace' })
      .getByRole('button', { name: 'Sessions', exact: true }).click();
    await workspace.getByRole('button', { name: /Checkout Page/ }).click();

    await workspace.getByRole('combobox', { name: 'Transcription engine' }).selectOption('provider:local-speech:whisper-1');
    await workspace.getByRole('button', { name: 'Transcribe Again' }).click();

    // The session was edited by hand: nothing happens before the user confirms.
    const dialog = workspace.getByRole('dialog', { name: 'Replace your edits?' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    expect(requests).toEqual([]);

    await workspace.getByRole('button', { name: 'Transcribe Again' }).click();
    await dialog.getByRole('button', { name: 'Replace and Transcribe' }).click();
    await expect(workspace.getByRole('status').filter({ hasText: 'Transcribed again with Local Speech' }))
      .toContainText('2 items');
    expect(requests).toEqual(['/v1/audio/transcriptions']);

    const report = await readFile(join(sessionDir, 'feedback-report.md'), 'utf8');
    expect(report).toContain('The checkout total is wrong.');
    expect(report).toContain('The coupon field is hidden.');
    expect(report).not.toContain('Edited by hand');
    const metadata = JSON.parse(await readFile(join(sessionDir, 'metadata.json'), 'utf8')) as {
      reviewedAt?: string;
      retranscription?: { engine: string };
      reviewFeedbackItems: Array<{ transcription: string }>;
    };
    expect(metadata.reviewedAt).toBeUndefined();
    expect(metadata.retranscription?.engine).toBe('Local Speech (whisper-1)');
    expect(metadata.reviewFeedbackItems.map((item) => item.transcription)).toEqual([
      'The checkout total is wrong.',
      'The coupon field is hidden.',
    ]);
    await expect(workspace.getByLabel('Formatted report')).toContainText('The coupon field is hidden.');
    await expect(workspace.getByText(/Last transcribed again with Local Speech/)).toBeVisible();
  } finally {
    await application.close();
    await harness.cleanup();
    await new Promise<void>((done) => server.close(() => done()));
  }
});
