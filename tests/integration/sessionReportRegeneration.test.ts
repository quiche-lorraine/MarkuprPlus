/**
 * Writing the report of a saved session again, on real session folders: the
 * new report keeps marked issues, preserved sections and screenshots, and a
 * failed analysis leaves the session untouched.
 */

import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  appendMissingScreenshots,
  regenerateSessionReport,
  sessionFromReview,
  type RegeneratedReport,
} from '../../src/main/output/SessionReportRegenerator';
import type { Session } from '../../src/main/SessionController';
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

const PREVIOUS_REPORT = [
  '# Checkout',
  '',
  '### FB-001: Edited title',
  '',
  'Edited by hand: the button is grey.',
  '',
  '![FB-001](./screenshots/fb-001.png)',
  '',
  '## Session Audio',
  '',
  '- [session-audio.webm](./session-audio.webm)',
  '',
].join('\n');

async function savedSession(options: { review?: boolean } = {}) {
  const outputRoot = await mkdtemp(join(tmpdir(), 'markuprx-report-again-'));
  directories.push(outputRoot);
  const sessionDir = join(outputRoot, 'checkout-20261213-100000');
  await mkdir(join(sessionDir, 'screenshots'), { recursive: true });
  await writeFile(join(sessionDir, 'metadata.json'), JSON.stringify({
    sessionId: SESSION_ID,
    startTime: START,
    endTime: START + 60_000,
    source: { id: 'window:1', name: 'Checkout' },
    markedIssues: [markedIssue],
    reviewedAt: '2026-12-01T10:00:00.000Z',
    ...(options.review === false ? {} : {
      reviewFeedbackItems: [
        {
          id: 'item-2',
          transcription: 'The total is wrong.',
          timestamp: START + 40_000,
          reviewItemKind: 'feedback',
          screenshots: [],
        },
        {
          id: 'item-1',
          transcription: 'Edited by hand: the button is grey.',
          timestamp: START + 5_000,
          reviewItemKind: 'feedback',
          screenshots: [],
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
  await writeFile(join(sessionDir, 'feedback-report.md'), PREVIOUS_REPORT);
  return { outputRoot, sessionDir };
}

async function readJson(path: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
}

function aiReport(content: string): RegeneratedReport {
  return {
    document: { content },
    pipelineOutput: { aiEnhanced: true, providerLabel: 'Report Server', actualModel: 'model-a' },
  };
}

describe('regenerateSessionReport', () => {
  it('writes the new report from the saved items and records the run', async () => {
    const { outputRoot, sessionDir } = await savedSession();
    let analyzed: Session | undefined;
    const analyze = vi.fn(async (session: Session) => {
      analyzed = session;
      return aiReport('# Checkout\n\n> AI-analyzed by Report Server\n\n## Summary\n\nLe bouton reste gris.\n');
    });

    const result = await regenerateSessionReport(sessionDir, {
      provider: 'report:server',
      model: 'model-a',
      profile: 'Playtest',
      instructions: { prompt: 'Group by screen.', language: 'fr' },
    }, { outputRoot, analyze, now: () => new Date('2026-12-13T12:00:00.000Z') });

    const record = { provider: 'Report Server', model: 'model-a', profile: 'Playtest', at: '2026-12-13T12:00:00.000Z' };
    expect(result).toEqual({ success: true, record });
    expect(analyzed?.feedbackItems.map((item) => item.text)).toEqual([
      'Edited by hand: the button is grey.',
      'The total is wrong.',
    ]);
    expect(analyzed?.transcriptBuffer[0]).toMatchObject({ timestamp: (START + 5_000) / 1_000, isFinal: true });
    expect(analyzed?.metadata).toMatchObject({
      sourceName: 'Checkout',
      markedIssues: [markedIssue],
      reportInstructions: { prompt: 'Group by screen.', language: 'fr' },
    });

    const report = await readFile(join(sessionDir, 'feedback-report.md'), 'utf8');
    expect(report).toContain('Le bouton reste gris.');
    expect(report).toContain('My comment on the mark.');
    expect(report).toContain('## Session Audio');
    expect(report).toContain('## Screenshots');
    expect(report).toContain('![FB-001](./screenshots/fb-001.png)');

    const metadata = await readJson(join(sessionDir, 'metadata.json'));
    expect(metadata.reportRun).toEqual(record);
    expect(metadata.reviewedAt).toBe('2026-12-01T10:00:00.000Z');
    expect(metadata.reviewFeedbackItems).toHaveLength(3);
  });

  it('also writes the structured analysis for a json profile, and drops it for a markdown one', async () => {
    const { outputRoot, sessionDir } = await savedSession();
    const analysis = {
      summary: 'Le paiement bloque.',
      items: [],
      themes: [],
      positiveNotes: [],
      metadata: { totalItems: 0, criticalCount: 0, highCount: 0 },
    };
    const analyze = async () => ({
      ...aiReport('# Checkout\n\nLe paiement bloque.\n'),
      pipelineOutput: { ...aiReport('').pipelineOutput, analysis },
    });
    const choice = {
      provider: 'report:server',
      model: 'model-a',
      profile: 'Playtest JSON',
      instructions: { prompt: 'Group by screen.', language: 'fr' },
      format: 'json' as const,
    };
    expect(await regenerateSessionReport(sessionDir, choice, { outputRoot, analyze })).toMatchObject({ success: true });
    const written = await readJson(join(sessionDir, 'feedback-report.json'));
    expect(written).toMatchObject({
      sessionId: expect.any(String),
      profile: 'Playtest JSON',
      language: 'fr',
      provider: 'Report Server',
      model: 'model-a',
      analysis,
    });

    expect(await regenerateSessionReport(sessionDir, { ...choice, format: 'markdown' }, { outputRoot, analyze }))
      .toMatchObject({ success: true });
    await expect(readFile(join(sessionDir, 'feedback-report.json'), 'utf8')).rejects.toThrow();
  });

  it('leaves the session unchanged when the provider falls back to the rules', async () => {
    const { outputRoot, sessionDir } = await savedSession();
    const metadataBefore = await readFile(join(sessionDir, 'metadata.json'), 'utf8');

    const result = await regenerateSessionReport(sessionDir, { provider: 'ollama', model: null, profile: null }, {
      outputRoot,
      analyze: async () => ({
        document: { content: '# Rules' },
        pipelineOutput: { aiEnhanced: false, providerLabel: 'Ollama', fallbackReason: 'Ollama is not running' },
      }),
    });

    expect(result).toEqual({
      success: false,
      error: 'Ollama could not write the report: Ollama is not running. The session was left unchanged.',
    });
    expect(await readFile(join(sessionDir, 'feedback-report.md'), 'utf8')).toBe(PREVIOUS_REPORT);
    expect(await readFile(join(sessionDir, 'metadata.json'), 'utf8')).toBe(metadataBefore);
  });

  it('leaves the session unchanged when the analysis throws', async () => {
    const { outputRoot, sessionDir } = await savedSession();
    const result = await regenerateSessionReport(sessionDir, { provider: 'rules', model: null, profile: null }, {
      outputRoot,
      analyze: async () => { throw new Error('disk full'); },
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain('disk full');
    expect(await readFile(join(sessionDir, 'feedback-report.md'), 'utf8')).toBe(PREVIOUS_REPORT);
  });

  it('accepts the rule-based report when Local Rules is chosen', async () => {
    const { outputRoot, sessionDir } = await savedSession();
    const result = await regenerateSessionReport(sessionDir, { provider: 'rules', model: null, profile: null }, {
      outputRoot,
      analyze: async () => ({
        document: { content: '# Checkout\n\nRule report.\n' },
        pipelineOutput: { aiEnhanced: false, providerLabel: 'Local Rules', actualModel: null },
      }),
    });
    expect(result).toMatchObject({ success: true, record: { provider: 'Local Rules', model: null } });
  });

  it('refuses a session saved without its feedback items', async () => {
    const { outputRoot, sessionDir } = await savedSession({ review: false });
    const analyze = vi.fn();
    const result = await regenerateSessionReport(sessionDir, { provider: 'rules', model: null, profile: null }, {
      outputRoot,
      analyze,
    });
    expect(result.success).toBe(false);
    expect(analyze).not.toHaveBeenCalled();
  });

  it('refuses a folder outside the output directory', async () => {
    const { sessionDir } = await savedSession();
    const otherRoot = await mkdtemp(join(tmpdir(), 'markuprx-other-root-'));
    directories.push(otherRoot);
    await expect(regenerateSessionReport(sessionDir, { provider: 'rules', model: null, profile: null }, {
      outputRoot: otherRoot,
      analyze: vi.fn(),
    })).rejects.toThrow('outside the configured output directory');
  });
});

describe('sessionFromReview', () => {
  it('leaves instructions out when the profile sets none', () => {
    const session = sessionFromReview(
      { id: 's', startTime: START, feedbackItems: [] },
      { source: { id: 'screen:0' } },
      {},
    );
    expect(session.metadata).toEqual({ sourceId: 'screen:0', markedIssues: [] });
  });
});

describe('appendMissingScreenshots', () => {
  it('lists each missing image once and keeps the report unchanged otherwise', () => {
    const previous = '![a](./screenshots/a.png)\n\n![b](./screenshots/b.png)\n![a2](./screenshots/a.png)\n';
    expect(appendMissingScreenshots('# New\n\n![a](./screenshots/a.png)\n', previous))
      .toBe('# New\n\n![a](./screenshots/a.png)\n\n## Screenshots\n\nScreenshots of the previous report.\n\n![b](./screenshots/b.png)\n');
    expect(appendMissingScreenshots('# New\n', '# Old\n')).toBe('# New\n');
  });
});
