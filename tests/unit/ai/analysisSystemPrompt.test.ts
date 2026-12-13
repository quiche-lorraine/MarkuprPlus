import { describe, expect, it } from 'vitest';
import { ANALYSIS_SYSTEM_PROMPT, analysisSystemPrompt } from '../../../src/main/ai/analysisContract';

describe('analysisSystemPrompt', () => {
  it('is the base prompt when the session carries no report instructions', () => {
    expect(analysisSystemPrompt({ metadata: { sourceId: 'screen:0' } })).toBe(ANALYSIS_SYSTEM_PROMPT);
    expect(analysisSystemPrompt({
      metadata: { sourceId: 'screen:0', reportInstructions: { language: 'en' } },
    })).toBe(ANALYSIS_SYSTEM_PROMPT);
  });

  it('asks for the profile language and appends the profile prompt after the rules', () => {
    const prompt = analysisSystemPrompt({
      metadata: {
        sourceId: 'screen:0',
        reportInstructions: { language: 'fr', prompt: 'Group the items by game screen.' },
      },
    });
    expect(prompt.startsWith(ANALYSIS_SYSTEM_PROMPT)).toBe(true);
    expect(prompt).toContain('in French (fr)');
    expect(prompt).toContain('## Report Profile Instructions');
    expect(prompt.trimEnd().endsWith('Group the items by game screen.')).toBe(true);
  });

  it('names an unknown language by its tag', () => {
    const prompt = analysisSystemPrompt({
      metadata: { sourceId: 'screen:0', reportInstructions: { language: 'xx-YY' } },
    });
    expect(prompt).toContain('xx-YY');
  });
});
