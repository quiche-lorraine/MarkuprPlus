import { describe, expect, it } from 'vitest';
import { rebuildFeedbackItems } from '../../src/main/output/SessionRetranscriber';
import type { ReviewFeedbackItem, Screenshot } from '../../src/shared/types';

const START = 1_700_000_000_000;

function shot(id: string, timestamp: number): Screenshot {
  return { id, timestamp, imagePath: `/out/session/screenshots/${id}.png`, width: 10, height: 10 };
}

function item(id: string, timestamp: number, screenshots: Screenshot[] = []): ReviewFeedbackItem {
  return { id, transcription: `old ${id}`, timestamp, screenshots, reviewItemKind: 'feedback' };
}

const marked: ReviewFeedbackItem = {
  id: 'marked-issue-001',
  transcription: 'My own comment on the mark.',
  timestamp: START + 20_000,
  screenshots: [{ id: 'mark-shot', timestamp: START + 20_000, imagePath: 'screenshots/marked-issue-001.png', width: 1, height: 1 }],
  reviewItemKind: 'marked-issue',
  markedIssueOrdinal: 1,
};

describe('rebuildFeedbackItems', () => {
  it('groups segments separated by short pauses into items', () => {
    const items = rebuildFeedbackItems([], [
      { text: ' The save button ', startMs: START + 1_000 },
      { text: 'stays grey.', startMs: START + 2_500 },
      { text: 'The menu is slow to open.', startMs: START + 10_000 },
    ]);

    expect(items.map((entry) => [entry.id, entry.transcription, entry.timestamp])).toEqual([
      ['transcript-1', 'The save button stays grey.', START + 1_000],
      ['transcript-2', 'The menu is slow to open.', START + 10_000],
    ]);
    expect(items.every((entry) => entry.reviewItemKind === 'feedback')).toBe(true);
    expect(items[1].category).toBe('Performance');
  });

  it('keeps marked issues unchanged and leaves their narration out of ordinary items', () => {
    const items = rebuildFeedbackItems([item('old-1', START + 1_000), marked], [
      { text: 'First remark.', startMs: START + 1_000 },
      { text: 'Said while marking.', startMs: START + 20_500 },
    ], [{ startedAt: START + 19_000, completedAt: START + 22_000 }]);

    expect(items.map((entry) => entry.transcription)).toEqual(['First remark.', marked.transcription]);
    expect(items[1]).toEqual(marked);
  });

  it('moves the screenshots of former items to the closest new item', () => {
    const items = rebuildFeedbackItems([
      item('old-1', START + 1_000, [shot('a', START + 1_200)]),
      item('old-2', START + 30_000, [shot('b', START + 29_000), shot('c', 0)]),
    ], [
      { text: 'Early remark.', startMs: START + 2_000 },
      { text: 'Late remark.', startMs: START + 28_000 },
    ]);

    expect(items[0].screenshots.map((screenshot) => screenshot.id)).toEqual(['a']);
    // "c" has no time of its own: it takes its former item's time.
    expect(items[1].screenshots.map((screenshot) => screenshot.id).sort()).toEqual(['b', 'c']);
  });

  it('gives new items identifiers that do not collide with marked issues', () => {
    const collidingMark = { ...marked, id: 'transcript-1' };
    const items = rebuildFeedbackItems([collidingMark], [{ text: 'Remark.', startMs: START + 1_000 }]);

    expect(items.map((entry) => entry.id)).toEqual(['transcript-2', 'transcript-1']);
  });

  it('merges the closest groups so the editor limit of 200 items holds', () => {
    const segments = Array.from({ length: 250 }, (_, index) => ({
      text: `Remark ${index}.`,
      startMs: START + index * 10_000 + (index % 2 === 0 ? 0 : 3_000),
    }));

    const items = rebuildFeedbackItems([], segments);

    expect(items).toHaveLength(200);
    expect(items.map((entry) => entry.transcription).join(' ').split('Remark').length - 1).toBe(250);
  });

  it('returns no item when nothing was said outside the marked issues', () => {
    expect(rebuildFeedbackItems([item('old-1', START)], [{ text: '   ', startMs: START }])).toEqual([]);
  });
});
