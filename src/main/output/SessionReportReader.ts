/**
 * Reads the saved report of a past session for the workspace window.
 */

import * as fs from 'fs/promises';
import { join, resolve, sep } from 'path';
import type { SessionReportContent } from '../../shared/types';
import { readSavedReviewSession } from './SavedReviewStore';

export const SESSION_REPORT_FILE = 'feedback-report.md';
const SCREENSHOT_PATTERN = /\.(png|jpe?g|webp)$/i;

/** True when `target` is `baseDir` itself or a path inside it. */
export function isInsideDirectory(target: string, baseDir: string): boolean {
  const resolvedTarget = resolve(target);
  const resolvedBase = resolve(baseDir);
  return resolvedTarget === resolvedBase || resolvedTarget.startsWith(resolvedBase + sep);
}

async function listScreenshots(sessionFolder: string): Promise<string[]> {
  const screenshotsDir = join(sessionFolder, 'screenshots');
  try {
    const files = await fs.readdir(screenshotsDir);
    return files
      .filter((file) => SCREENSHOT_PATTERN.test(file))
      .sort()
      .map((file) => join(screenshotsDir, file));
  } catch {
    return [];
  }
}

/**
 * Reads a session's report and screenshot list. Refuses folders outside the
 * output directory, so the renderer cannot read arbitrary files.
 */
export async function readSessionReport(
  id: string,
  sessionFolder: string,
  outputDirectory: string,
): Promise<SessionReportContent> {
  if (!isInsideDirectory(sessionFolder, outputDirectory) || resolve(sessionFolder) === resolve(outputDirectory)) {
    throw new Error('Session folder is outside the output directory');
  }

  const reportPath = join(sessionFolder, SESSION_REPORT_FILE);
  let markdown: string | null;
  try {
    markdown = await fs.readFile(reportPath, 'utf-8');
  } catch {
    markdown = null;
  }

  return {
    id,
    folder: sessionFolder,
    reportPath,
    markdown,
    screenshots: await listScreenshots(sessionFolder),
    review: await readSavedReviewSession(sessionFolder),
  };
}
