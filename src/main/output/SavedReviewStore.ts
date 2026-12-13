/**
 * Keeps the editable review items of a session next to its report, so the
 * workspace window can reopen any past session in the review editor.
 *
 * The items live in metadata.json under `reviewFeedbackItems`, the same key the
 * review editor already writes when it saves.
 */

import * as fs from 'fs/promises';
import { rename, rm, writeFile } from 'fs/promises';
import { isAbsolute, join } from 'path';
import type {
  ReviewFeedbackItem,
  ReviewSession,
  Screenshot,
} from '../../shared/types';

const METADATA_FILE = 'metadata.json';

interface StoredMetadata {
  sessionId?: unknown;
  startTime?: unknown;
  endTime?: unknown;
  source?: { name?: unknown };
  reviewFeedbackItems?: unknown;
  [key: string]: unknown;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await fs.access(path);
    return true;
  } catch {
    return false;
  }
}

async function readMetadata(sessionDir: string): Promise<StoredMetadata | null> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(join(sessionDir, METADATA_FILE), 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as StoredMetadata
      : null;
  } catch {
    return null;
  }
}

async function writeMetadata(sessionDir: string, metadata: StoredMetadata): Promise<void> {
  const path = join(sessionDir, METADATA_FILE);
  const temporaryPath = `${path}.store-${process.pid}-${Date.now()}.tmp`;
  try {
    await writeFile(temporaryPath, `${JSON.stringify(metadata, null, 2)}\n`, 'utf8');
    await rename(temporaryPath, path);
  } finally {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
  }
}

/**
 * Drops inline image data and points each screenshot at its saved file, as an
 * absolute path, when the in-memory path is missing or relative. `savedFiles` maps screenshot ids to files.
 */
async function storableScreenshot(
  sessionDir: string,
  screenshot: Screenshot,
  savedFiles: ReadonlyMap<string, string>,
): Promise<Screenshot> {
  const rest: Screenshot = { ...screenshot };
  delete rest.base64;
  const given = rest.imagePath || savedFiles.get(rest.id) || '';
  // Marked issues keep their file relative to the session folder.
  const candidate = given && !isAbsolute(given) ? join(sessionDir, given) : given;
  return { ...rest, imagePath: candidate && await fileExists(candidate) ? candidate : '' };
}

/**
 * Review session whose screenshot paths are absolute: marked issues keep their
 * file relative to the session folder, which a window cannot load as is.
 */
export function withSessionScreenshotPaths(sessionDir: string, review: ReviewSession): ReviewSession {
  return {
    ...review,
    feedbackItems: review.feedbackItems.map((item) => ({
      ...item,
      screenshots: item.screenshots.map((shot) => (
        shot.imagePath && !isAbsolute(shot.imagePath)
          ? { ...shot, imagePath: join(sessionDir, shot.imagePath) }
          : shot
      )),
    })),
  };
}

/**
 * Writes the review items of a freshly processed session into metadata.json.
 * Leaves items already there untouched, so edits made in the review editor
 * are never replaced.
 */
export async function persistReviewItems(
  sessionDir: string,
  review: ReviewSession,
  savedFiles: ReadonlyMap<string, string> = new Map(),
): Promise<boolean> {
  const metadata = await readMetadata(sessionDir);
  if (!metadata || metadata.sessionId !== review.id || Array.isArray(metadata.reviewFeedbackItems)) {
    return false;
  }
  const items: ReviewFeedbackItem[] = await Promise.all(review.feedbackItems.map(async (item) => ({
    ...item,
    screenshots: await Promise.all(item.screenshots.map((shot) => storableScreenshot(sessionDir, shot, savedFiles))),
  })));
  await writeMetadata(sessionDir, { ...metadata, reviewFeedbackItems: items });
  return true;
}

/**
 * Saved screenshot file of each feedback item, as FileManager names them:
 * `screenshots/fb-NNN.png`, numbered by the item's position in the session.
 */
export function savedScreenshotFiles(
  sessionDir: string,
  feedbackItems: ReadonlyArray<{ screenshot?: { id: string } | null }>,
): Map<string, string> {
  const files = new Map<string, string>();
  feedbackItems.forEach((item, index) => {
    if (item.screenshot) {
      files.set(
        item.screenshot.id,
        join(sessionDir, 'screenshots', `fb-${(index + 1).toString().padStart(3, '0')}.png`),
      );
    }
  });
  return files;
}

/**
 * Rebuilds the review session saved in a session folder, or null when the
 * session was saved before review items were kept on disk.
 */
export async function readSavedReviewSession(sessionDir: string): Promise<ReviewSession | null> {
  const metadata = await readMetadata(sessionDir);
  if (!metadata || typeof metadata.sessionId !== 'string' || !Array.isArray(metadata.reviewFeedbackItems)) {
    return null;
  }
  const startTime = Number(metadata.startTime);
  const endTime = Number(metadata.endTime);
  const sourceName = typeof metadata.source?.name === 'string' ? metadata.source.name : undefined;
  return {
    id: metadata.sessionId,
    startTime: Number.isFinite(startTime) ? startTime : 0,
    endTime: Number.isFinite(endTime) ? endTime : undefined,
    feedbackItems: metadata.reviewFeedbackItems as ReviewFeedbackItem[],
    metadata: sourceName ? { sourceName } : undefined,
  };
}
