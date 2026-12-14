import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  persistReviewItems,
  readSavedReviewSession,
  savedScreenshotFiles,
  withSessionScreenshotPaths,
} from '../../src/main/output/SavedReviewStore';
import type { ReviewSession } from '../../src/shared/types';

function review(overrides: Partial<ReviewSession> = {}): ReviewSession {
  return {
    id: 'session-1',
    startTime: 1_000,
    endTime: 9_000,
    feedbackItems: [
      {
        id: 'item-1',
        transcription: 'The button is grey.',
        timestamp: 2_000,
        reviewItemKind: 'feedback',
        screenshots: [{ id: 'shot-1', timestamp: 2_000, imagePath: '', base64: 'AAAA', width: 10, height: 10 }],
      },
      {
        id: 'marked-issue-001',
        transcription: 'Marked area.',
        timestamp: 3_000,
        reviewItemKind: 'marked-issue',
        markedIssueOrdinal: 1,
        screenshots: [{ id: 'mx-1', timestamp: 3_000, imagePath: 'screenshots/marked-issue-001.png', width: 10, height: 10 }],
      },
    ],
    ...overrides,
  };
}

describe('SavedReviewStore', () => {
  let sessionDir: string;

  beforeEach(async () => {
    sessionDir = await fs.mkdtemp(join(tmpdir(), 'qa-assistant-review-store-'));
    await fs.mkdir(join(sessionDir, 'screenshots'));
    await fs.writeFile(join(sessionDir, 'screenshots', 'fb-001.png'), '');
    await fs.writeFile(join(sessionDir, 'screenshots', 'marked-issue-001.png'), '');
    await fs.writeFile(join(sessionDir, 'metadata.json'), JSON.stringify({
      sessionId: 'session-1',
      startTime: 1_000,
      endTime: 9_000,
      source: { id: 'screen:1', name: 'Checkout' },
    }));
  });

  afterEach(async () => {
    await fs.rm(sessionDir, { recursive: true, force: true });
  });

  async function metadata(): Promise<Record<string, unknown>> {
    return JSON.parse(await fs.readFile(join(sessionDir, 'metadata.json'), 'utf8'));
  }

  it('keeps the review items without inline images, pointing at the saved files', async () => {
    const files = savedScreenshotFiles(sessionDir, [{ screenshot: { id: 'shot-1' } }]);

    await expect(persistReviewItems(sessionDir, review(), files)).resolves.toBe(true);

    const saved = await metadata();
    expect(saved.source).toEqual({ id: 'screen:1', name: 'Checkout' });
    const items = saved.reviewFeedbackItems as ReviewSession['feedbackItems'];
    expect(items.map((item) => item.id)).toEqual(['item-1', 'marked-issue-001']);
    expect(items[0].screenshots[0]).toEqual({
      id: 'shot-1',
      timestamp: 2_000,
      imagePath: join(sessionDir, 'screenshots', 'fb-001.png'),
      width: 10,
      height: 10,
    });
    expect(items[1].screenshots[0].imagePath).toBe(join(sessionDir, 'screenshots', 'marked-issue-001.png'));
  });

  it('leaves an image path empty when its file does not exist', async () => {
    await persistReviewItems(sessionDir, review());

    const items = (await metadata()).reviewFeedbackItems as ReviewSession['feedbackItems'];
    expect(items[0].screenshots[0].imagePath).toBe('');
  });

  it('never replaces items already saved by the review editor', async () => {
    await fs.writeFile(join(sessionDir, 'metadata.json'), JSON.stringify({
      sessionId: 'session-1',
      reviewFeedbackItems: [{ id: 'edited', transcription: 'Edited.', timestamp: 1, screenshots: [] }],
    }));

    await expect(persistReviewItems(sessionDir, review())).resolves.toBe(false);
    expect((await metadata()).reviewFeedbackItems).toEqual([
      { id: 'edited', transcription: 'Edited.', timestamp: 1, screenshots: [] },
    ]);
  });

  it('refuses a review that belongs to another session', async () => {
    await expect(persistReviewItems(sessionDir, review({ id: 'other' }))).resolves.toBe(false);
    expect((await metadata()).reviewFeedbackItems).toBeUndefined();
  });

  it('reads the saved review back as a review session', async () => {
    await persistReviewItems(sessionDir, review());

    const restored = await readSavedReviewSession(sessionDir);

    expect(restored).toMatchObject({
      id: 'session-1',
      startTime: 1_000,
      endTime: 9_000,
      metadata: { sourceName: 'Checkout' },
    });
    expect(restored?.feedbackItems).toHaveLength(2);
  });

  it('reads nothing for a session saved before review items were kept', async () => {
    await expect(readSavedReviewSession(sessionDir)).resolves.toBeNull();
    await expect(readSavedReviewSession(join(sessionDir, 'missing'))).resolves.toBeNull();
  });

  it('makes screenshot paths absolute for windows that load them', () => {
    const resolved = withSessionScreenshotPaths('/sessions/one', review({
      feedbackItems: [
        ...review().feedbackItems,
        {
          id: 'item-2',
          transcription: 'Already absolute.',
          timestamp: 4_000,
          reviewItemKind: 'feedback',
          screenshots: [{ id: 'shot-2', timestamp: 4_000, imagePath: '/elsewhere/shot.png', width: 10, height: 10 }],
        },
      ],
    }));
    const paths = resolved.feedbackItems.map((item) => item.screenshots[0].imagePath);
    expect(paths).toEqual(['', join('/sessions/one', 'screenshots/marked-issue-001.png'), '/elsewhere/shot.png']);
    expect(resolved.feedbackItems[0].screenshots[0].base64).toBe('AAAA');
  });
});
