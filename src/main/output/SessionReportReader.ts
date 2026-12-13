/**
 * Reads the saved report of a past session for the workspace window.
 */

import * as fs from 'fs/promises';
import { join, resolve, sep } from 'path';
import type { ReportRunRecord, RetranscriptionRecord, SessionReportContent } from '../../shared/types';
import { readSavedReviewSession } from './SavedReviewStore';
import { findSessionAudio } from './SessionRetranscriber';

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

interface ReportMetadata {
  reviewedAt: string | null;
  retranscription: RetranscriptionRecord | null;
  reportRun: ReportRunRecord | null;
}

async function readReportMetadata(sessionFolder: string): Promise<ReportMetadata> {
  try {
    const metadata = JSON.parse(await fs.readFile(join(sessionFolder, 'metadata.json'), 'utf-8')) as {
      reviewedAt?: unknown;
      retranscription?: { engine?: unknown; at?: unknown };
      reportRun?: { provider?: unknown; model?: unknown; profile?: unknown; at?: unknown };
    };
    const run = metadata.reportRun;
    const record = metadata.retranscription;
    return {
      reviewedAt: typeof metadata.reviewedAt === 'string' ? metadata.reviewedAt : null,
      retranscription: record && typeof record.engine === 'string' && typeof record.at === 'string'
        ? { engine: record.engine, at: record.at }
        : null,
      reportRun: run && typeof run.provider === 'string' && typeof run.at === 'string'
        ? {
            provider: run.provider,
            model: typeof run.model === 'string' ? run.model : null,
            profile: typeof run.profile === 'string' ? run.profile : null,
            at: run.at,
          }
        : null,
    };
  } catch {
    return { reviewedAt: null, retranscription: null, reportRun: null };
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

  const [screenshots, review, metadata, audio] = await Promise.all([
    listScreenshots(sessionFolder),
    readSavedReviewSession(sessionFolder),
    readReportMetadata(sessionFolder),
    findSessionAudio(sessionFolder),
  ]);
  return {
    id,
    folder: sessionFolder,
    reportPath,
    markdown,
    screenshots,
    review,
    reviewedAt: metadata.reviewedAt,
    hasAudio: audio !== null,
    retranscription: metadata.retranscription,
    reportRun: metadata.reportRun,
  };
}
