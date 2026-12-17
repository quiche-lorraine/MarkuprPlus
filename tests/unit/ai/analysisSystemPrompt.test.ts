import { describe, expect, it } from 'vitest';
import { ANALYSIS_SYSTEM_PROMPT, analysisSystemPrompt } from '../../../src/main/ai/analysisContract';
import { DEFAULT_REPORT_PROMPT } from '../../../src/shared/reportProfiles';

/** The default analysis prompt: profiles must not change it. */
const ORIGINAL_PROMPT = `You are QA Assistant's AI analysis engine. You receive a developer's voice-narrated feedback session: a transcript of everything they said while reviewing software, paired with screenshots taken automatically from the recording at moments of the transcript.

The tester did not choose these screenshots, and their own captures are added to the report separately. Attach a screenshot to a feedback item (screenshotIndices) only when it clearly shows that item, at most one per item, and leave the others out.

Your job is to transform this raw narration into a structured, actionable feedback document.

## Rules

1. Preserve the user's voice. Quote their exact words. Never rephrase their observations.
2. Group related feedback. If the user mentions the same area multiple times, combine those into one item.
3. Match screenshots to feedback. Reference screenshots by their zero-based index in screenshotIndices.
4. Extract action items. For each feedback item, write a concrete one-sentence action a developer can take immediately.
5. Assign priority. Use Critical, High, Medium, or Low based on described severity.
6. Categorize. Use exactly one of: Bug, UX Issue, Performance, Suggestion, Question, Positive Note.
7. Write a concise two-to-three sentence summary.
8. Handle sparse input. If narration is short or absent, use screenshots. If both are absent, return an empty items array.
9. Respond with only the structured JSON result.`;

describe('analysisSystemPrompt', () => {
  it('is the base prompt when the session carries no report instructions', () => {
    expect(analysisSystemPrompt({ metadata: { sourceId: 'screen:0' } })).toBe(ANALYSIS_SYSTEM_PROMPT);
    expect(analysisSystemPrompt({
      metadata: { sourceId: 'screen:0', reportInstructions: { language: 'en' } },
    })).toBe(ANALYSIS_SYSTEM_PROMPT);
  });

  it('keeps, for the default profile, the prompt written before profiles existed', () => {
    expect(ANALYSIS_SYSTEM_PROMPT).toBe(ORIGINAL_PROMPT);
    expect(analysisSystemPrompt({
      metadata: { sourceId: 'screen:0', reportInstructions: { prompt: DEFAULT_REPORT_PROMPT } },
    })).toBe(ORIGINAL_PROMPT);
  });

  it('uses the profile prompt as the rules, then the output contract and the language', () => {
    const prompt = analysisSystemPrompt({
      metadata: {
        sourceId: 'screen:0',
        reportInstructions: { language: 'fr', prompt: 'Group the items by game screen.' },
      },
    });
    expect(prompt).toContain('## Rules\n\nGroup the items by game screen.\n\n## Output');
    expect(prompt).not.toContain('Preserve the user\'s voice');
    expect(prompt).toContain('respond with only the structured JSON result');
    expect(prompt.trimEnd().endsWith('Keep the user\'s quotes in the language they spoke.')).toBe(true);
    expect(prompt).toContain('in French (fr)');
  });

  it('names an unknown language by its tag', () => {
    const prompt = analysisSystemPrompt({
      metadata: { sourceId: 'screen:0', reportInstructions: { language: 'xx-YY' } },
    });
    expect(prompt).toContain('xx-YY');
  });
});
