import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { normalizeServiceUrl, parseRemoteSessionState } from '../../src/shared/feedbackService';
import { FeedbackServiceClient, FeedbackServiceError } from '../../src/main/feedbackService/FeedbackServiceClient';
import type { FetchLike } from '../../src/main/feedbackService/FeedbackServiceClient';
import { buildSessionUpload, sniffImageType } from '../../src/main/feedbackService/SessionPayloadBuilder';
import { FeedbackSync } from '../../src/main/feedbackService/FeedbackSync';
import { readSessionMetadata, updateSessionMetadata } from '../../src/main/output/SessionStatusStore';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
const START = Date.UTC(2026, 11, 15, 20, 0, 0);

interface Call {
  method: string;
  path: string;
  body: unknown;
  auth: string | undefined;
}

interface FakeSession {
  status: string;
  statusNote: string | null;
  pullRequestUrl: string | null;
  statusUpdatedAt: string;
  contentUpdatedAt: string;
  screenshots: Set<string>;
  manifest: string[];
}

/** An in-memory feedback service that answers like qa-assistant-web. */
class FakeService {
  calls: Call[] = [];
  sessions = new Map<string, FakeSession>();
  pages: Array<{ sessions: unknown[]; cursor: string | null }> = [];
  failStatus: number | null = null;
  clock = Date.UTC(2026, 11, 16, 8, 0, 0);

  private tick(): string {
    this.clock += 1000;
    return new Date(this.clock).toISOString();
  }

  view(id: string): Record<string, unknown> {
    const session = this.sessions.get(id)!;
    return {
      sessionId: id,
      status: session.status,
      statusNote: session.statusNote,
      pullRequestUrl: session.pullRequestUrl,
      statusUpdatedAt: session.statusUpdatedAt,
      contentUpdatedAt: session.contentUpdatedAt,
      missingScreenshots: session.manifest.filter((name) => !session.screenshots.has(name)),
    };
  }

  fetch: FetchLike = async (input, init) => {
    const url = new URL(input);
    const method = init?.method ?? 'GET';
    const headers = (init?.headers ?? {}) as Record<string, string>;
    let body: unknown = init?.body;
    if (typeof body === 'string') {
      body = JSON.parse(body);
    }
    this.calls.push({ method, path: `${url.pathname}${url.search}`, body, auth: headers.Authorization });
    const json = (status: number, value: unknown): Response =>
      new Response(value === null ? null : JSON.stringify(value), { status });

    if (headers.Authorization !== 'Bearer qaw_good') {
      return json(401, { error: 'Invalid token.' });
    }
    if (url.pathname === '/api/v1/me') {
      return json(200, { login: 'tester' });
    }
    if (url.pathname === '/api/v1/statuses') {
      return json(200, this.pages.shift() ?? { sessions: [], cursor: null });
    }
    const shot = url.pathname.match(/^\/api\/v1\/sessions\/([^/]+)\/screenshots\/([^/]+)$/);
    if (shot && method === 'PUT') {
      this.sessions.get(decodeURIComponent(shot[1]))!.screenshots.add(decodeURIComponent(shot[2]));
      return json(204, null);
    }
    const status = url.pathname.match(/^\/api\/v1\/sessions\/([^/]+)\/status$/);
    if (status && method === 'PUT') {
      if (this.failStatus !== null) {
        return json(this.failStatus, { error: 'Failure.' });
      }
      const id = decodeURIComponent(status[1]);
      const session = this.sessions.get(id);
      if (!session) {
        return json(404, { error: 'Not found.' });
      }
      const change = body as { status: string; expectedStatusUpdatedAt?: string | null };
      if (change.expectedStatusUpdatedAt && change.expectedStatusUpdatedAt !== session.statusUpdatedAt) {
        return json(409, { error: 'Changed.', current: this.view(id) });
      }
      session.status = change.status;
      session.statusUpdatedAt = this.tick();
      return json(200, this.view(id));
    }
    const put = url.pathname.match(/^\/api\/v1\/sessions\/([^/]+)$/);
    if (put && method === 'PUT') {
      const id = decodeURIComponent(put[1]);
      const payload = body as { initialStatus?: string; screenshots: Array<{ name: string }> };
      const existing = this.sessions.get(id);
      const now = this.tick();
      if (existing) {
        existing.manifest = payload.screenshots.map((entry) => entry.name);
        existing.contentUpdatedAt = now;
        return json(200, this.view(id));
      }
      this.sessions.set(id, {
        status: payload.initialStatus ?? 'triage',
        statusNote: null,
        pullRequestUrl: null,
        statusUpdatedAt: now,
        contentUpdatedAt: now,
        screenshots: new Set(),
        manifest: payload.screenshots.map((entry) => entry.name),
      });
      return json(201, this.view(id));
    }
    return json(404, { error: 'Not found.' });
  };
}

async function makeSession(root: string, sessionId: string, extra: Record<string, unknown> = {}): Promise<string> {
  const dir = join(root, sessionId);
  await fs.mkdir(join(dir, 'screenshots'), { recursive: true });
  await fs.writeFile(join(dir, 'screenshots', 'fb-001.png'), PNG);
  await fs.writeFile(join(dir, 'screenshots', 'fb-002.jpg'), JPEG);
  await fs.writeFile(join(dir, 'screenshots', 'notes.txt'), 'not an image');
  await fs.writeFile(join(dir, 'recording.webm'), 'video bytes');
  await fs.writeFile(join(dir, 'feedback-report.md'), '# Report\n\nThe jump is too short.');
  await fs.writeFile(join(dir, 'metadata.json'), JSON.stringify({
    sessionId,
    startTime: START,
    endTime: START + 90_000,
    source: { id: 'window:1', name: 'Level 3 playtest' },
    environment: { os: 'Windows', version: '11' },
    status: 'triage',
    reviewFeedbackItems: [
      {
        transcription: 'The jump is too short.',
        timestamp: START + 12_000,
        screenshots: [{ imagePath: join(dir, 'screenshots', 'fb-001.png'), timestamp: START + 12_500, width: 1920, height: 1080 }],
      },
      { transcription: '  ', timestamp: START + 20_000, screenshots: [] },
      { transcription: 'The door does not open.', timestamp: START + 40_000, screenshots: [] },
    ],
    ...extra,
  }, null, 2));
  return dir;
}

describe('normalizeServiceUrl', () => {
  it('keeps https addresses and strips the trailing slash', () => {
    expect(normalizeServiceUrl(' https://qa.example.com/ ')).toBe('https://qa.example.com');
    expect(normalizeServiceUrl('https://example.com/qa/')).toBe('https://example.com/qa');
  });

  it('allows http only to this computer', () => {
    expect(normalizeServiceUrl('http://localhost:8000')).toBe('http://localhost:8000');
    expect(normalizeServiceUrl('http://127.0.0.1:8000/')).toBe('http://127.0.0.1:8000');
    expect(normalizeServiceUrl('http://qa.example.com')).toBeNull();
  });

  it('refuses credentials, queries, fragments and other schemes', () => {
    expect(normalizeServiceUrl('https://user:pass@qa.example.com')).toBeNull();
    expect(normalizeServiceUrl('https://qa.example.com/?a=1')).toBeNull();
    expect(normalizeServiceUrl('https://qa.example.com/#x')).toBeNull();
    expect(normalizeServiceUrl('ftp://qa.example.com')).toBeNull();
    expect(normalizeServiceUrl('not a url')).toBeNull();
    expect(normalizeServiceUrl('')).toBeNull();
  });
});

describe('parseRemoteSessionState', () => {
  it('reads a stored state and rejects anything else', () => {
    expect(parseRemoteSessionState(null)).toBeNull();
    expect(parseRemoteSessionState({ statusUpdatedAt: 'x' })).toBeNull();
    expect(parseRemoteSessionState({
      uploadedAt: '2026-12-16T08:00:00.000Z',
      statusUpdatedAt: null,
      statusNote: null,
      pullRequestUrl: null,
      pendingStatus: true,
    })).toMatchObject({ uploadedAt: '2026-12-16T08:00:00.000Z', pendingStatus: true });
  });
});

describe('FeedbackServiceClient', () => {
  it('sends the token and reads the account', async () => {
    const service = new FakeService();
    const client = new FeedbackServiceClient('https://qa.example.com', 'qaw_good', service.fetch);
    await expect(client.me()).resolves.toEqual({ login: 'tester' });
    expect(service.calls[0]).toMatchObject({ method: 'GET', path: '/api/v1/me', auth: 'Bearer qaw_good' });
  });

  it('explains a refused token', async () => {
    const service = new FakeService();
    const client = new FeedbackServiceClient('https://qa.example.com', 'qaw_bad', service.fetch);
    const error = await client.me().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(FeedbackServiceError);
    expect((error as FeedbackServiceError).status).toBe(401);
    expect((error as Error).message).toMatch(/refused the token/);
  });

  it('reports a service it cannot reach', async () => {
    const client = new FeedbackServiceClient('https://qa.example.com', 'qaw_good', async () => {
      throw new Error('getaddrinfo ENOTFOUND');
    });
    await expect(client.me()).rejects.toThrow(/Could not reach the feedback service: getaddrinfo ENOTFOUND/);
  });

  it('returns the service state on a status conflict', async () => {
    const service = new FakeService();
    service.sessions.set('s1', {
      status: 'done',
      statusNote: 'Fixed in #12',
      pullRequestUrl: 'https://github.com/o/r/pull/12',
      statusUpdatedAt: '2026-12-16T09:00:00.000Z',
      contentUpdatedAt: '2026-12-16T07:00:00.000Z',
      screenshots: new Set(),
      manifest: [],
    });
    const client = new FeedbackServiceClient('https://qa.example.com', 'qaw_good', service.fetch);
    const result = await client.putStatus('s1', { status: 'todo', expectedStatusUpdatedAt: '2026-12-16T07:00:00.000Z' });
    expect(result.conflict).toBe(true);
    expect(result.view).toMatchObject({ status: 'done', statusNote: 'Fixed in #12' });
  });
});

describe('buildSessionUpload', () => {
  let root: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'qa-assistant-upload-'));
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('sniffs the image types it sends', () => {
    expect(sniffImageType(PNG)).toBe('image/png');
    expect(sniffImageType(JPEG)).toBe('image/jpeg');
    expect(sniffImageType(Buffer.from('RIFF0000WEBPVP8 '))).toBe('image/webp');
    expect(sniffImageType(Buffer.from('GIF89a'))).toBeNull();
  });

  it('builds the payload from the session folder, without the video', async () => {
    const dir = await makeSession(root, 'session-1');
    const { payload, files } = await buildSessionUpload(dir, '0.5.1');

    expect(payload).toMatchObject({
      formatVersion: 1,
      sessionId: 'session-1',
      title: 'Level 3 playtest',
      recordedAt: new Date(START).toISOString(),
      durationMs: 90_000,
      source: { app: 'qa-assistant', appVersion: '0.5.1', os: 'Windows 11' },
      reportMarkdown: '# Report\n\nThe jump is too short.',
      initialStatus: 'triage',
    });
    expect(payload.transcript?.text).toBe('The jump is too short.\n\nThe door does not open.');
    expect(payload.transcript?.segments?.map((segment) => segment.startMs)).toEqual([12_000, 40_000]);
    expect(payload.screenshots.map((shot) => [shot.name, shot.contentType])).toEqual([
      ['fb-001.png', 'image/png'],
      ['fb-002.jpg', 'image/jpeg'],
    ]);
    expect(payload.screenshots[0]).toMatchObject({ width: 1920, height: 1080, timestampMs: 12_500, bytes: PNG.length });
    expect(payload.screenshots[0].sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(payload.screenshots[1].width).toBeUndefined();
    expect([...files.keys()]).toEqual(['fb-001.png', 'fb-002.jpg']);
    expect(JSON.stringify(payload)).not.toContain('recording.webm');
  });

  it('falls back when the report is missing', async () => {
    const dir = await makeSession(root, 'session-2');
    await fs.rm(join(dir, 'feedback-report.md'));
    const { payload } = await buildSessionUpload(dir, '');
    expect(payload.reportMarkdown).toBe('_No report was generated for this session._');
    expect(payload.source.appVersion).toBe('unknown');
  });

  it('refuses a session without a usable identifier', async () => {
    const dir = await makeSession(root, 'session-3', { sessionId: '../escape' });
    await expect(buildSessionUpload(dir, '0.5.1')).rejects.toThrow(/no identifier/);
  });
});

describe('FeedbackSync', () => {
  let root: string;
  let service: FakeService;
  let lastSync: string;
  let changes: number;
  let sync: FeedbackSync;
  let dirs: string[];

  beforeEach(async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'qa-assistant-sync-'));
    service = new FakeService();
    lastSync = '';
    changes = 0;
    dirs = [];
    sync = new FeedbackSync({
      getServiceUrl: () => 'https://qa.example.com/',
      getToken: async () => 'qaw_good',
      getLastSync: () => lastSync,
      setLastSync: (value) => { lastSync = value; },
      listSessions: async () => Promise.all(dirs.map(async (dir) => ({ dir, metadata: await readSessionMetadata(dir) }))),
      appVersion: '0.5.1',
      fetchImpl: service.fetch,
      onSessionsChanged: () => { changes += 1; },
    });
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('tests a typed token before it is saved', async () => {
    await expect(sync.testConnection('https://qa.example.com', 'qaw_bad')).resolves.toMatchObject({ ok: false });
    await expect(sync.testConnection('http://qa.example.com', 'qaw_good')).resolves.toMatchObject({ ok: false });
    await expect(sync.testConnection('https://qa.example.com', 'qaw_good')).resolves.toEqual({ ok: true, login: 'tester' });
  });

  it('uploads a session and only the screenshots the service lacks', async () => {
    const dir = await makeSession(root, 'session-1');
    const first = await sync.uploadSession(dir);
    expect(first).toMatchObject({ ok: true, uploadedScreenshots: 2 });

    const metadata = await readSessionMetadata(dir);
    expect(parseRemoteSessionState(metadata.remote)).toMatchObject({ statusUpdatedAt: expect.any(String) });
    expect(changes).toBe(1);

    const again = await sync.uploadSession(dir);
    expect(again).toMatchObject({ ok: true, uploadedScreenshots: 0 });
    const shotPuts = service.calls.filter((call) => call.path.includes('/screenshots/'));
    expect(shotPuts).toHaveLength(2);
  });

  it('reports an upload failure without touching the session', async () => {
    const dir = await makeSession(root, 'session-1');
    sync = new FeedbackSync({
      getServiceUrl: () => 'https://qa.example.com',
      getToken: async () => 'qaw_bad',
      getLastSync: () => '',
      setLastSync: () => undefined,
      listSessions: async () => [],
      appVersion: '0.5.1',
      fetchImpl: service.fetch,
    });
    const result = await sync.uploadSession(dir);
    expect(result.ok).toBe(false);
    expect((await readSessionMetadata(dir)).remote).toBeUndefined();
  });

  it('sends a local status change, and keeps it pending when the service fails', async () => {
    const dir = await makeSession(root, 'session-1');
    dirs.push(dir);
    await sync.uploadSession(dir);

    await sync.pushStatus(dir, 'in_progress');
    expect(service.sessions.get('session-1')?.status).toBe('in_progress');
    expect((await readSessionMetadata(dir)).status).toBe('in_progress');

    service.failStatus = 503;
    await expect(sync.pushStatus(dir, 'done')).rejects.toThrow();
    expect(parseRemoteSessionState((await readSessionMetadata(dir)).remote)?.pendingStatus).toBe(true);

    // The pending change is sent at the next sync.
    service.failStatus = null;
    await updateSessionMetadata(dir, { status: 'done' });
    await expect(sync.sync()).resolves.toMatchObject({ ok: true });
    expect(service.sessions.get('session-1')?.status).toBe('done');
    expect(parseRemoteSessionState((await readSessionMetadata(dir)).remote)?.pendingStatus).toBeUndefined();
  });

  it('lets the service win a conflict', async () => {
    const dir = await makeSession(root, 'session-1');
    await sync.uploadSession(dir);
    const remote = service.sessions.get('session-1')!;
    remote.status = 'done';
    remote.statusNote = 'Fixed by the agent';
    remote.statusUpdatedAt = '2026-12-16T12:00:00.000Z';

    await sync.pushStatus(dir, 'ignored');
    const metadata = await readSessionMetadata(dir);
    expect(metadata.status).toBe('done');
    expect(parseRemoteSessionState(metadata.remote)?.statusNote).toBe('Fixed by the agent');
    expect(remote.status).toBe('done');
  });

  it('forgets the link when the session was deleted on the service', async () => {
    const dir = await makeSession(root, 'session-1');
    await sync.uploadSession(dir);
    service.sessions.delete('session-1');
    await sync.pushStatus(dir, 'todo');
    expect((await readSessionMetadata(dir)).remote).toBeNull();
  });

  it('leaves sessions that were never sent alone', async () => {
    const dir = await makeSession(root, 'session-1');
    await sync.pushStatus(dir, 'todo');
    expect(service.calls).toHaveLength(0);
  });

  it('reads changed statuses page by page and remembers where it stopped', async () => {
    const one = await makeSession(root, 'session-1');
    const two = await makeSession(root, 'session-2');
    dirs.push(one, two);
    await sync.uploadSession(one);
    await sync.uploadSession(two);
    changes = 0;

    const view = (id: string, status: string, at: string, note: string | null = null) => ({
      sessionId: id,
      status,
      statusNote: note,
      pullRequestUrl: note ? 'https://github.com/o/r/pull/3' : null,
      statusUpdatedAt: at,
      contentUpdatedAt: at,
    });
    service.pages = [
      { sessions: [view('session-1', 'done', '2026-12-16T10:00:00.000Z', 'Fixed')], cursor: 'next' },
      { sessions: [view('session-2', 'in_progress', '2026-12-16T11:00:00.000Z'), view('unknown', 'done', '2026-12-16T11:30:00.000Z')], cursor: null },
    ];

    await expect(sync.sync()).resolves.toEqual({ ok: true, updated: 2 });
    expect(service.calls.filter((call) => call.path.startsWith('/api/v1/statuses')).map((call) => call.path)).toEqual([
      '/api/v1/statuses?since=',
      '/api/v1/statuses?cursor=next',
    ]);
    expect(lastSync).toBe('2026-12-16T11:30:00.000Z');
    expect(changes).toBe(1);
    const first = await readSessionMetadata(one);
    expect(first.status).toBe('done');
    expect(parseRemoteSessionState(first.remote)).toMatchObject({ statusNote: 'Fixed', pullRequestUrl: 'https://github.com/o/r/pull/3' });
    expect((await readSessionMetadata(two)).status).toBe('in_progress');

    await expect(sync.sync()).resolves.toEqual({ ok: true, updated: 0 });
    expect(service.calls.at(-1)?.path).toBe(`/api/v1/statuses?since=${encodeURIComponent('2026-12-16T11:30:00.000Z')}`);
  });

  it('does not overwrite a status change still waiting to be sent', async () => {
    const dir = await makeSession(root, 'session-1');
    dirs.push(dir);
    await sync.uploadSession(dir);
    service.failStatus = 503;
    // The app writes the local status first, then sends it.
    await updateSessionMetadata(dir, { status: 'todo' });
    await expect(sync.pushStatus(dir, 'todo')).rejects.toThrow();
    service.pages = [{
      sessions: [{
        sessionId: 'session-1',
        status: 'done',
        statusNote: null,
        pullRequestUrl: null,
        statusUpdatedAt: '2026-12-16T10:00:00.000Z',
        contentUpdatedAt: '2026-12-16T10:00:00.000Z',
      }],
      cursor: null,
    }];
    await expect(sync.sync()).resolves.toEqual({ ok: true, updated: 0 });
    const metadata = await readSessionMetadata(dir);
    expect(metadata.status).toBe('todo');
    expect(parseRemoteSessionState(metadata.remote)?.pendingStatus).toBe(true);
  });
});
