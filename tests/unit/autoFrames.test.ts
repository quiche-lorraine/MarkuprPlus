import { describe, expect, it } from 'vitest';
import { framesChosenByAi } from '../../src/main/ai/autoFrames';
import { replaceReportBody } from '../../src/main/output/MarkdownPatcher';
import type { Screenshot } from '../../src/main/SessionController';
import type { AIAnalysisResult } from '../../src/main/ai/types';

const frame = (filename: string): Screenshot => ({
  id: filename, filename, timestamp: 0, buffer: Buffer.alloc(0), width: 1, height: 1, trigger: 'auto',
});
const analysis = (indices: number[][]) => ({
  items: indices.map((screenshotIndices) => ({ screenshotIndices })),
}) as unknown as AIAnalysisResult;

describe('framesChosenByAi', () => {
  const frames = [frame('frame-1.png'), frame('frame-2.png'), frame('frame-3.png')];

  it('returns the frames the AI attached to an item', () => {
    expect(framesChosenByAi(analysis([[2], [], [2, 9]]), frames)).toEqual(new Set(['frame-3.png']));
  });

  it('returns null when the AI attached none, so every frame is kept', () => {
    expect(framesChosenByAi(analysis([[], []]), frames)).toBeNull();
    expect(framesChosenByAi(undefined, frames)).toBeNull();
  });
});

describe('replaceReportBody', () => {
  const rules = '# Report\n\nRule body\n';
  const recording = '\n## Session Recording\n- [Open full recording](./session-recording.webm)\n';
  const audio = '\n## Session Audio\n- [Open narration audio](./session-audio.wav)\n';

  it('keeps the sections appended after save that the new body lacks', () => {
    const ai = '# Report\n\nAI body\n\n## Session Recording\n- [Open full recording](./session-recording.webm)\n';
    expect(replaceReportBody(rules + recording + audio, rules, ai)).toBe(ai + audio);
  });

  it('returns the new body alone when the saved report was changed', () => {
    expect(replaceReportBody('other', rules, 'AI')).toBe('AI');
  });
});
