/**
 * Transcribing a saved session again, on real session folders: the new items,
 * report, summary and metadata, and a session left untouched on failure.
 */

import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { retranscribeSession } from '../../src/main/output/SessionRetranscriber';
import { transcribeSessionAudio } from '../../src/main/transcription/SessionAudioTranscriber';
import { ProviderTranscriptionError } from '../../src/main/transcription/cloudTranscription';
import type { ProviderConfigState } from '../../src/shared/providerConfig';
import type { MarkedIssuePayload } from '../../src/shared/types';

const START = 1_700_000_000_000;
const SESSION_ID = '123e4567-e89b-42d3-a456-426614174000';
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

const markedIssue: MarkedIssuePayload = {
  id: 'marked-issue-001',
  ordinal: 1,
  startedAt: START + 20_000,
  markedAt: START + 20_500,
  completedAt: START + 22_000,
  strokeIds: ['stroke-1'],
  tools: ['circle'],
  colors: ['#ff3b30'],
  fallbackVideoTimestamp: 20,
  transcriptionStatus: 'available',
  snapshotRevision: 1,
  transcriptSegmentIds: [],
  comment: 'My comment on the mark.',
  screenshotPath: 'screenshots/marked-issue-001.png',
};

async function savedSession(options: { audio?: boolean; review?: boolean; reviewedAt?: string } = {}) {
  const outputRoot = await mkdtemp(join(tmpdir(), 'markuprx-retranscribe-'));
  directories.push(outputRoot);
  const sessionDir = join(outputRoot, 'checkout-20261213-100000');
  await mkdir(join(sessionDir, 'screenshots'), { recursive: true });
  const shotPath = join(sessionDir, 'screenshots', 'fb-001.png');
  await writeFile(shotPath, 'png');
  if (options.audio !== false) {
    await writeFile(join(sessionDir, 'session-audio.webm'), 'webm audio');
  }
  await writeFile(join(sessionDir, 'metadata.json'), JSON.stringify({
    sessionId: SESSION_ID,
    startTime: START,
    endTime: START + 60_000,
    itemCount: 2,
    screenshotCount: 2,
    source: { id: 'window:1', name: 'Checkout' },
    markedIssues: [markedIssue],
    ...(options.reviewedAt ? { reviewedAt: options.reviewedAt } : {}),
    ...(options.review === false ? {} : {
      reviewFeedbackItems: [
        {
          id: 'item-1',
          transcription: 'Edited by hand: the button is grey.',
          timestamp: START + 5_000,
          reviewItemKind: 'feedback',
          screenshots: [{ id: 'shot-1', timestamp: START + 5_000, imagePath: shotPath, width: 10, height: 10 }],
        },
        {
          id: markedIssue.id,
          transcription: markedIssue.comment,
          timestamp: markedIssue.markedAt,
          reviewItemKind: 'marked-issue',
          markedIssueOrdinal: 1,
          screenshots: [],
        },
      ],
    }),
  }, null, 2));
  await writeFile(join(sessionDir, 'feedback-report.md'), [
    '# Checkout',
    '',
    'Edited by hand: the button is grey.',
    '',
    '## Session Audio',
    '',
    '- [session-audio.webm](./session-audio.webm)',
    '',
    '## Transcription Error',
    '',
    'Local Whisper failed.',
    '',
  ].join('\n'));
  return { outputRoot, sessionDir };
}

async function readJson(path: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
}

describe('retranscribeSession', () => {
  it('rebuilds the items, report and metadata from the new transcript', async () => {
    const { outputRoot, sessionDir } = await savedSession({ reviewedAt: '2026-12-01T10:00:00.000Z' });
    const transcribe = vi.fn(async () => ({
      engine: 'Local Whisper (small)',
      segments: [
        { text: 'The save button stays grey', startSec: 4 },
        { text: 'after the form is valid.', startSec: 5.5 },
        { text: 'Narration while marking.', startSec: 21 },
        { text: 'The total is wrong.', startSec: 40 },
      ],
    }));

    const result = await retranscribeSession(sessionDir, {
      outputRoot,
      transcribe,
      now: () => new Date('2026-12-13T12:00:00.000Z'),
    });

    expect(result).toEqual({ success: true, itemCount: 3 });
    expect(transcribe).toHaveBeenCalledWith({
      path: join(sessionDir, 'session-audio.webm'),
      mimeType: 'audio/webm',
      durationMs: 60_000,
    });

    const metadata = await readJson(join(sessionDir, 'metadata.json'));
    expect(metadata.reviewedAt).toBeUndefined();
    expect(metadata.retranscription).toEqual({ engine: 'Local Whisper (small)', at: '2026-12-13T12:00:00.000Z' });
    expect(metadata.markedIssues).toEqual([markedIssue]);
    const items = metadata.reviewFeedbackItems as Array<{
      id: string;
      transcription: string;
      timestamp: number;
      screenshots: Array<{ id: string }>;
    }>;
    expect(items.map((entry) => entry.transcription)).toEqual([
      'The save button stays grey after the form is valid.',
      'The total is wrong.',
      markedIssue.comment,
    ]);
    expect(items[0].timestamp).toBe(START + 4_000);
    expect(items[0].screenshots.map((screenshot) => screenshot.id)).toEqual(['shot-1']);

    const report = await readFile(join(sessionDir, 'feedback-report.md'), 'utf8');
    expect(report).toContain('The save button stays grey after the form is valid.');
    expect(report).not.toContain('Edited by hand');
    expect(report).toContain('## Session Audio');
    expect(report).not.toContain('## Transcription Error');
    expect(report).not.toContain('Narration while marking.');
    const summary = await readFile(join(sessionDir, 'feedback-summary.md'), 'utf8');
    expect(summary).toContain('The total is wrong.');
  });

  it('leaves the session untouched when the transcription fails', async () => {
    const { outputRoot, sessionDir } = await savedSession();
    const before = await Promise.all([
      readFile(join(sessionDir, 'metadata.json'), 'utf8'),
      readFile(join(sessionDir, 'feedback-report.md'), 'utf8'),
    ]);

    const failed = await retranscribeSession(sessionDir, {
      outputRoot,
      transcribe: async () => { throw new Error('Groq: no answer within 60 s'); },
    });
    const silent = await retranscribeSession(sessionDir, {
      outputRoot,
      transcribe: async () => ({ engine: 'Groq', segments: [{ text: 'Only while marking.', startSec: 21 }] }),
    });

    expect(failed).toEqual({
      success: false,
      error: 'Transcription failed: Groq: no answer within 60 s. The session was left unchanged.',
    });
    expect(silent.success).toBe(false);
    expect(silent.error).toMatch(/no speech outside the marked issues/);
    expect(await readFile(join(sessionDir, 'metadata.json'), 'utf8')).toBe(before[0]);
    expect(await readFile(join(sessionDir, 'feedback-report.md'), 'utf8')).toBe(before[1]);
  });

  it('refuses sessions without audio or without saved items', async () => {
    const transcribe = vi.fn();
    const noAudio = await savedSession({ audio: false });
    const noReview = await savedSession({ review: false });

    expect(await retranscribeSession(noAudio.sessionDir, { outputRoot: noAudio.outputRoot, transcribe }))
      .toMatchObject({ success: false, error: expect.stringMatching(/no recorded audio/) });
    expect(await retranscribeSession(noReview.sessionDir, { outputRoot: noReview.outputRoot, transcribe }))
      .toMatchObject({ success: false, error: expect.stringMatching(/saved before/) });
    expect(transcribe).not.toHaveBeenCalled();
  });
});

describe('transcribeSessionAudio', () => {
  const state: ProviderConfigState = {
    path: '/config/providers.json',
    issues: [],
    config: {
      version: 2,
      providers: [{
        id: 'groq',
        name: 'Groq',
        type: 'openai-compatible',
        baseUrl: 'https://api.groq.com/openai/v1',
        apiKey: { keychain: 'groq' },
        models: [{ id: 'whisper-large-v3', capabilities: ['transcription'] }],
      }],
      services: {},
      profiles: [],
    },
  };
  const secrets = {
    getApiKey: vi.fn(async (name: string) => (name === 'provider:groq' || name === 'groq' ? 'secret-key' : null)),
    setApiKey: vi.fn(),
    deleteApiKey: vi.fn(),
    hasApiKey: vi.fn(),
  };
  const audio = { path: '/out/session/session-audio.webm', mimeType: 'audio/webm', durationMs: 30_000 };

  function deps(overrides: Partial<Parameters<typeof transcribeSessionAudio>[2]> = {}) {
    return {
      store: { getState: () => state },
      secrets,
      getLanguage: () => 'fr',
      env: {},
      readAudio: vi.fn(async () => Buffer.from('webm audio')),
      whisperModelPath: vi.fn((model: string) => `/models/ggml-${model}.bin`),
      transcribeWithWhisper: vi.fn(async () => [{ text: 'Bonjour.', startTime: 1.5 }]),
      transcribeWithProvider: vi.fn(async () => [{ text: 'Salut.', start: 2, end: 3 }]),
      ...overrides,
    };
  }

  it('uses the chosen Whisper model', async () => {
    const dependencies = deps();

    const transcript = await transcribeSessionAudio({ kind: 'whisper', model: 'small' }, audio, dependencies);

    expect(dependencies.transcribeWithWhisper).toHaveBeenCalledWith(audio.path, '/models/ggml-small.bin');
    expect(transcript).toEqual({ engine: 'Local Whisper (small)', segments: [{ text: 'Bonjour.', startSec: 1.5 }] });
  });

  it('sends the audio file to the chosen provider with its key and language', async () => {
    const dependencies = deps();

    const transcript = await transcribeSessionAudio({ kind: 'provider', providerId: 'groq' }, audio, dependencies);

    expect(dependencies.transcribeWithProvider).toHaveBeenCalledWith(
      {
        id: 'groq',
        name: 'Groq',
        type: 'openai-compatible',
        baseUrl: 'https://api.groq.com/openai/v1',
        apiKey: { keychain: 'groq' },
        model: 'whisper-large-v3',
      },
      'secret-key',
      { buffer: Buffer.from('webm audio'), mimeType: 'audio/webm', fileName: 'session-audio.webm', durationMs: 30_000 },
      { language: 'fr' },
    );
    expect(transcript).toEqual({ engine: 'Groq (whisper-large-v3)', segments: [{ text: 'Salut.', startSec: 2 }] });
  });

  it('names the provider when it is missing or fails', async () => {
    await expect(transcribeSessionAudio({ kind: 'provider', providerId: 'gone' }, audio, deps()))
      .rejects.toThrow(/"gone" is not in providers\.json/);
    await expect(transcribeSessionAudio({ kind: 'provider', providerId: 'groq' }, audio, deps({
      transcribeWithProvider: vi.fn(async () => { throw new ProviderTranscriptionError('HTTP 401', false); }),
    }))).rejects.toThrow('Groq: HTTP 401');
  });
});
