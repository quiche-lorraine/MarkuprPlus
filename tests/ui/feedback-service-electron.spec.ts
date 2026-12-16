import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createElectronHarnessEnvironment } from '../fixtures/electronHarness';

const root = resolve(import.meta.dirname, '../..');
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function isWorkspacePage(page: Page): boolean {
  return page.url().includes('window=workspace');
}

function readBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise((done) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => done(Buffer.concat(chunks)));
  });
}

test('connects to the feedback service, sends a session and shows the status the agent set', async () => {
  // A local server standing in for QA Assistant Web.
  const requests: string[] = [];
  const screenshots = new Set<string>();
  let uploaded: { title?: string; screenshots?: Array<{ name: string }> } | null = null;
  const state = {
    status: 'triage',
    statusNote: null as string | null,
    pullRequestUrl: null as string | null,
    statusUpdatedAt: '2026-12-15T21:00:00.000Z',
    contentUpdatedAt: '2026-12-15T21:00:00.000Z',
  };
  const view = () => ({
    sessionId: 'feedback-session',
    ...state,
    missingScreenshots: (uploaded?.screenshots ?? []).map((shot) => shot.name).filter((name) => !screenshots.has(name)),
  });
  const server = createServer((request, response) => {
    void readBody(request).then((body) => {
      const url = new URL(request.url ?? '/', 'http://localhost');
      requests.push(`${request.method} ${url.pathname}`);
      response.setHeader('content-type', 'application/json');
      if (request.headers.authorization !== 'Bearer qaw_test_token') {
        response.statusCode = 401;
        response.end(JSON.stringify({ error: 'Invalid token.' }));
        return;
      }
      if (url.pathname === '/api/v1/me') {
        response.end(JSON.stringify({ login: 'tester' }));
      } else if (url.pathname === '/api/v1/statuses') {
        response.end(JSON.stringify({ sessions: uploaded ? [view()] : [], cursor: null }));
      } else if (url.pathname === '/api/v1/sessions/feedback-session' && request.method === 'PUT') {
        uploaded = JSON.parse(body.toString('utf8')) as typeof uploaded;
        response.statusCode = 201;
        response.end(JSON.stringify(view()));
      } else if (url.pathname.startsWith('/api/v1/sessions/feedback-session/screenshots/')) {
        screenshots.add(decodeURIComponent(url.pathname.split('/').pop() ?? ''));
        response.statusCode = 204;
        response.end();
      } else {
        response.statusCode = 404;
        response.end(JSON.stringify({ error: 'Not found.' }));
      }
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as AddressInfo).port;

  const harness = await createElectronHarnessEnvironment();
  const sessionDir = join(harness.outputRoot, 'feedback-session');
  await mkdir(join(sessionDir, 'screenshots'), { recursive: true });
  await writeFile(join(sessionDir, 'screenshots', 'fb-001.png'), PNG);
  await writeFile(join(sessionDir, 'recording.webm'), 'video bytes', 'utf8');
  await writeFile(join(sessionDir, 'metadata.json'), JSON.stringify({
    sessionId: 'feedback-session',
    startTime: 1_765_828_800_000,
    endTime: 1_765_828_890_000,
    itemCount: 1,
    screenshotCount: 1,
    source: { id: 'window:level-3', name: 'Level 3 Playtest' },
    environment: { os: 'test', version: '1' },
    reviewFeedbackItems: [{
      id: 'item-1',
      transcription: 'The jump before the boss door is too short.',
      timestamp: 1_765_828_812_000,
      reviewItemKind: 'feedback',
      screenshots: [{ imagePath: join(sessionDir, 'screenshots', 'fb-001.png'), timestamp: 1_765_828_812_500, width: 1, height: 1 }],
    }],
  }), 'utf8');
  await writeFile(join(sessionDir, 'feedback-report.md'), '# Level 3 Playtest\n\nThe jump before the boss door is too short.\n', 'utf8');

  const application = await electron.launch({ args: [root], env: harness.env });
  try {
    const popover = await application.firstWindow();
    await popover.waitForLoadState('domcontentloaded');
    const opened = application.waitForEvent('window', { predicate: isWorkspacePage, timeout: 15_000 });
    await popover.getByRole('button', { name: 'Open Workspace' }).click();
    const workspace = await opened;
    await workspace.waitForLoadState('domcontentloaded');
    const rail = workspace.getByRole('navigation', { name: 'Workspace' });

    // Without an address and a token, nothing offers to send.
    await rail.getByRole('button', { name: 'Sessions', exact: true }).click();
    await workspace.getByRole('button', { name: /Level 3 Playtest/ }).click();
    await expect(workspace.getByRole('button', { name: 'Send', exact: true })).toHaveCount(0);

    await rail.getByRole('button', { name: 'Settings', exact: true }).click();
    await workspace.getByRole('navigation', { name: 'Settings sections' })
      .getByRole('button', { name: 'Feedback Service' }).click();
    const section = workspace.locator('#markuprx-settings-feedback-service');
    await expect(section.getByRole('heading', { name: 'Feedback Service' })).toBeInViewport();

    await section.getByLabel('Service address').fill('http://qa.example.com');
    await expect(section.getByText('Use an https address, without a login, query or #.')).toBeVisible();
    await section.getByLabel('Service address').fill(`http://127.0.0.1:${port}/`);
    await section.getByLabel('API token').fill('qaw_wrong');
    await section.getByRole('button', { name: 'Test Connection' }).click();
    await expect(section.getByText(/refused the token/)).toBeVisible();

    await section.getByLabel('API token').fill('qaw_test_token');
    await section.getByRole('button', { name: 'Test Connection' }).click();
    await expect(section.getByText('Connected as tester')).toBeVisible();
    await expect(section.getByLabel('API token')).toHaveValue('');
    await expect(section.getByText('A token is saved in the system keychain. Paste a new one to replace it.')).toBeVisible();
    await expect(section.getByLabel('Service address')).toHaveValue(`http://127.0.0.1:${port}`);
    await section.screenshot({ path: test.info().outputPath('feedback-service-settings.png') });

    // The token is never written to the settings file.
    const settingsFile = await readFile(join(harness.userDataDir, 'settings.json'), 'utf8').catch(() => '');
    expect(settingsFile).not.toContain('qaw_test_token');

    await rail.getByRole('button', { name: 'Sessions', exact: true }).click();
    await workspace.getByRole('button', { name: /Level 3 Playtest/ }).click();
    await workspace.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(workspace.getByRole('status').filter({ hasText: 'Session sent to the feedback service' })).toBeVisible();
    expect(uploaded?.title).toBe('Level 3 Playtest');
    expect([...screenshots]).toEqual(['fb-001.png']);
    expect(requests).not.toContain('PUT /api/v1/sessions/feedback-session/screenshots/recording.webm');
    await expect(workspace.getByRole('button', { name: 'Send Again' })).toBeVisible();
    await expect(workspace.getByTitle('Sent to the feedback service')).toBeVisible();
    await workspace.screenshot({ path: test.info().outputPath('feedback-service-sent.png') });

    // The agent fixed the issue on the service; a sync brings its status back.
    Object.assign(state, {
      status: 'done',
      statusNote: 'Jump height raised from 2.4 to 2.8 units.',
      pullRequestUrl: 'https://github.com/example/level-3/pull/42',
      statusUpdatedAt: '2026-12-16T10:00:00.000Z',
    });
    await workspace.getByRole('button', { name: 'Sync statuses with the feedback service' }).click();
    await expect(workspace.getByRole('status').filter({ hasText: '1 session updated from the service' })).toBeVisible();
    const remote = workspace.getByRole('region', { name: 'Feedback service' });
    await expect(remote.getByText('Jump height raised from 2.4 to 2.8 units.')).toBeVisible();
    await expect(remote.getByRole('link', { name: 'github.com/example/level-3/pull/42' })).toBeVisible();
    await expect(workspace.getByRole('combobox', { name: 'Session status' })).toHaveValue('done');
    await workspace.screenshot({ path: test.info().outputPath('feedback-service-synced.png') });

    const metadata = JSON.parse(await readFile(join(sessionDir, 'metadata.json'), 'utf8')) as {
      status?: string;
      remote?: { statusNote?: string };
    };
    expect(metadata.status).toBe('done');
    expect(metadata.remote?.statusNote).toBe('Jump height raised from 2.4 to 2.8 units.');
  } finally {
    await application.close();
    await harness.cleanup();
    await new Promise<void>((done) => server.close(() => done()));
  }
});
