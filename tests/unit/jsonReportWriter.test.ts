import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JSON_REPORT_FILENAME, syncJsonReport } from '../../src/main/output/JsonReportWriter';

describe('syncJsonReport', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'json-report-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const run = {
    sessionId: 's1',
    generatedAt: '2026-12-13T12:00:00.000Z',
    profile: 'Playtest',
    language: 'fr',
    provider: 'Ollama',
    model: 'llama3',
    analysis: {
      summary: 'Résumé.',
      items: [],
      themes: [],
      positiveNotes: [],
      metadata: { totalItems: 0, criticalCount: 0, highCount: 0 },
    },
  };

  it('writes the structured analysis for the json format', async () => {
    await syncJsonReport(dir, 'json', run);
    const written = JSON.parse(await readFile(join(dir, JSON_REPORT_FILENAME), 'utf8'));
    expect(written).toMatchObject({
      version: 1,
      sessionId: 's1',
      profile: 'Playtest',
      language: 'fr',
      provider: 'Ollama',
      model: 'llama3',
      markdownReport: 'feedback-report.md',
      analysis: { summary: 'Résumé.' },
    });
    expect(written.note).toBeUndefined();
  });

  it('says so when Local Rules left no structured analysis', async () => {
    await syncJsonReport(dir, 'json', { ...run, analysis: null });
    const written = JSON.parse(await readFile(join(dir, JSON_REPORT_FILENAME), 'utf8'));
    expect(written.analysis).toBeNull();
    expect(written.note).toMatch(/Local Rules/);
  });

  it('removes a JSON report left by an earlier run for the markdown format', async () => {
    await writeFile(join(dir, JSON_REPORT_FILENAME), '{}');
    await syncJsonReport(dir, 'markdown', run);
    await expect(readFile(join(dir, JSON_REPORT_FILENAME), 'utf8')).rejects.toThrow();
    await syncJsonReport(dir, 'markdown', run);
  });
});
