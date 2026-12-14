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

const ANALYSIS = {
  summary: 'Le total du panier est faux et le champ du code promo est caché.',
  items: [{
    title: 'Total du panier faux',
    category: 'Bug',
    priority: 'High',
    quote: 'Edited by hand: the checkout total is wrong.',
    screenshotIndices: [],
    actionItem: 'Recalculer le total après chaque changement de quantité.',
    area: 'Panier',
  }],
  themes: ['Panier'],
  positiveNotes: [],
  metadata: { totalItems: 1, criticalCount: 0, highCount: 1 },
};

test('writes the report of a saved session again with a profile, after confirming the edits are replaced', async () => {
  // A local server standing in for an OpenAI-compatible chat API.
  const requests: Array<{ url: string; system: string }> = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages: Array<{ role: string; content: string }>;
      };
      requests.push({
        url: request.url ?? '',
        system: body.messages.find((message) => message.role === 'system')?.content ?? '',
      });
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(ANALYSIS) } }] }));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as AddressInfo).port;

  const harness = await createElectronHarnessEnvironment();
  const sessionId = 'regenerate-session';
  const sessionDir = join(harness.outputRoot, sessionId);
  await mkdir(sessionDir, { recursive: true });
  await writeFile(join(sessionDir, 'metadata.json'), JSON.stringify({
    sessionId,
    startTime: 1_700_000_000_000,
    endTime: 1_700_000_030_000,
    itemCount: 1,
    screenshotCount: 0,
    source: { id: 'window:regenerate', name: 'Checkout Page' },
    environment: { os: 'test', version: '1' },
    reviewedAt: '2026-12-01T10:00:00.000Z',
    reviewFeedbackItems: [{
      id: 'item-1',
      transcription: 'Edited by hand: the checkout total is wrong.',
      timestamp: 1_700_000_001_000,
      reviewItemKind: 'feedback',
      screenshots: [],
    }],
  }), 'utf8');
  await writeFile(join(sessionDir, 'feedback-report.md'), '# Checkout Page\n\nEdited by hand: the checkout total is wrong.\n', 'utf8');
  await writeFile(join(harness.userDataDir, 'providers.json'), JSON.stringify({
    version: 1,
    transcriptionProviders: [],
    reportProviders: [{
      id: 'report-server', name: 'Report Server', type: 'openai-compatible',
      baseUrl: `http://127.0.0.1:${port}/v1`, model: 'report-model',
    }],
    profiles: [{
      id: 'playtest-fr', name: 'Playtest FR', reportProvider: 'report-server',
      prompt: 'Group the items by game screen.', language: 'fr', format: 'json',
    }],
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

    await workspace.getByRole('combobox', { name: 'Report profile' }).selectOption('playtest-fr');
    await expect(workspace.getByRole('combobox', { name: 'Report provider' })).toHaveValue('report:report-server');
    await workspace.getByRole('button', { name: 'Write Report Again' }).click();

    // The session was edited by hand: nothing happens before the user confirms.
    const dialog = workspace.getByRole('dialog', { name: 'Replace the edited report?' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    expect(requests).toEqual([]);

    await workspace.getByRole('button', { name: 'Write Report Again' }).click();
    await dialog.getByRole('button', { name: 'Replace and Write' }).click();
    await expect(workspace.getByRole('status').filter({ hasText: 'Report written again with Report Server' }))
      .toBeVisible();
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.every((entry) => entry.url === '/v1/chat/completions')).toBe(true);
    expect(requests[0].system).toContain('in French (fr)');
    expect(requests[0].system).toContain('Group the items by game screen.');
    // The profile's instructions replace the built-in rules; the result format is still asked for.
    expect(requests[0].system).toContain('## Output');
    expect(requests[0].system).not.toContain("Preserve the user's voice.");

    const report = await readFile(join(sessionDir, 'feedback-report.md'), 'utf8');
    expect(report).toContain('Le total du panier est faux');
    expect(report).toContain('AI-analyzed by Report Server');
    const metadata = JSON.parse(await readFile(join(sessionDir, 'metadata.json'), 'utf8')) as {
      reviewedAt?: string;
      reportRun?: { provider: string; model: string | null; profile: string | null };
      reviewFeedbackItems: Array<{ transcription: string }>;
    };
    const jsonReport = JSON.parse(await readFile(join(sessionDir, 'feedback-report.json'), 'utf8')) as {
      profile: string; language: string; provider: string; analysis: unknown;
    };
    expect(jsonReport).toMatchObject({ profile: 'Playtest FR', language: 'fr', provider: 'Report Server' });
    expect(jsonReport.analysis).not.toBeNull();
    expect(metadata.reportRun).toMatchObject({ provider: 'Report Server', model: 'report-model', profile: 'Playtest FR' });
    expect(metadata.reviewedAt).toBe('2026-12-01T10:00:00.000Z');
    expect(metadata.reviewFeedbackItems.map((item) => item.transcription))
      .toEqual(['Edited by hand: the checkout total is wrong.']);
    await expect(workspace.getByLabel('Formatted report')).toContainText('Le total du panier est faux');
    await expect(workspace.getByText(/Last report written with Report Server \(report-model, profile Playtest FR\)/))
      .toBeVisible();
  } finally {
    await application.close();
    await harness.cleanup();
    await new Promise<void>((done) => server.close(() => done()));
  }
});
