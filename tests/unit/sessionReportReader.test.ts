import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  isInsideDirectory,
  readSessionReport,
} from '../../src/main/output/SessionReportReader';

describe('SessionReportReader', () => {
  let outputDir: string;

  beforeEach(async () => {
    outputDir = await fs.mkdtemp(join(tmpdir(), 'qa-assistant-report-'));
  });

  afterEach(async () => {
    await fs.rm(outputDir, { recursive: true, force: true });
  });

  it('reads the report and lists screenshots in name order', async () => {
    const session = join(outputDir, 'session-1');
    await fs.mkdir(join(session, 'screenshots'), { recursive: true });
    await fs.writeFile(join(session, 'feedback-report.md'), '# Report\n');
    await fs.writeFile(join(session, 'screenshots', 'shot-2.png'), '');
    await fs.writeFile(join(session, 'screenshots', 'shot-1.jpg'), '');
    await fs.writeFile(join(session, 'screenshots', 'notes.txt'), '');

    const content = await readSessionReport('s1', session, outputDir);

    expect(content).toEqual({
      id: 's1',
      folder: session,
      reportPath: join(session, 'feedback-report.md'),
      markdown: '# Report\n',
      screenshots: [
        join(session, 'screenshots', 'shot-1.jpg'),
        join(session, 'screenshots', 'shot-2.png'),
      ],
      review: null,
      reviewedAt: null,
      hasAudio: false,
      retranscription: null,
      reportRun: null,
    });
  });

  it('reports the edit date, the audio file and the last retranscription', async () => {
    const session = join(outputDir, 'session-edited');
    await fs.mkdir(session);
    await fs.writeFile(join(session, 'session-audio.webm'), 'audio');
    await fs.writeFile(join(session, 'metadata.json'), JSON.stringify({
      sessionId: 'edited',
      reviewedAt: '2026-12-01T10:00:00.000Z',
      retranscription: { engine: 'Local Whisper (small)', at: '2026-12-02T10:00:00.000Z' },
      reportRun: { provider: 'Ollama', model: 'llama3', profile: null, at: '2026-12-03T10:00:00.000Z' },
    }));

    const content = await readSessionReport('edited', session, outputDir);

    expect(content.reviewedAt).toBe('2026-12-01T10:00:00.000Z');
    expect(content.hasAudio).toBe(true);
    expect(content.retranscription).toEqual({ engine: 'Local Whisper (small)', at: '2026-12-02T10:00:00.000Z' });
    expect(content.reportRun).toEqual({ provider: 'Ollama', model: 'llama3', profile: null, at: '2026-12-03T10:00:00.000Z' });
  });

  it('returns a null report and no screenshots when the files are missing', async () => {
    const session = join(outputDir, 'empty');
    await fs.mkdir(session);

    const content = await readSessionReport('s2', session, outputDir);

    expect(content.markdown).toBeNull();
    expect(content.screenshots).toEqual([]);
  });

  it('refuses folders outside the output directory', async () => {
    await expect(readSessionReport('x', tmpdir(), outputDir)).rejects.toThrow(/outside/);
    await expect(readSessionReport('x', outputDir, outputDir)).rejects.toThrow(/outside/);
    await expect(readSessionReport('x', `${outputDir}-other`, outputDir)).rejects.toThrow(/outside/);
  });

  it('matches only real sub-paths', () => {
    expect(isInsideDirectory('/data/out/session', '/data/out')).toBe(true);
    expect(isInsideDirectory('/data/out', '/data/out')).toBe(true);
    expect(isInsideDirectory('/data/out-2/session', '/data/out')).toBe(false);
    expect(isInsideDirectory('/data/out/../secret', '/data/out')).toBe(false);
  });
});
