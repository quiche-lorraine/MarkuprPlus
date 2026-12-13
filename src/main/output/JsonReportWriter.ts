/**
 * The JSON report of a session, written next to feedback-report.md when the
 * report profile asks for the json format: the structured result of the
 * analysis, for scripts and agents that would rather not parse Markdown.
 */

import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { AIAnalysisResult } from '../ai/types';
import type { ReportFormat } from '../../shared/providerConfig';
import { atomicWrite } from './SavedReviewUpdater';

export const JSON_REPORT_FILENAME = 'feedback-report.json';
export const JSON_REPORT_VERSION = 1;

export interface JsonReportRun {
  sessionId: string;
  generatedAt: string;
  /** Profile name, or null without a profile. */
  profile: string | null;
  language: string;
  provider: string;
  model: string | null;
  /** The structured result, or null when Local Rules wrote the report. */
  analysis: AIAnalysisResult | null | undefined;
}

export function buildJsonReport(run: JsonReportRun): Record<string, unknown> {
  return {
    version: JSON_REPORT_VERSION,
    sessionId: run.sessionId,
    generatedAt: run.generatedAt,
    profile: run.profile,
    language: run.language,
    provider: run.provider,
    model: run.model,
    markdownReport: 'feedback-report.md',
    analysis: run.analysis ?? null,
    ...(run.analysis
      ? {}
      : { note: 'Local Rules wrote this report without a structured analysis: see feedback-report.md.' }),
  };
}

/**
 * Writes the JSON report for the json format. For the markdown format, a
 * JSON report left by an earlier run is removed so it never goes stale.
 */
export async function syncJsonReport(
  sessionDir: string,
  format: ReportFormat,
  run: JsonReportRun,
): Promise<void> {
  const path = join(sessionDir, JSON_REPORT_FILENAME);
  if (format === 'json') {
    await atomicWrite(path, `${JSON.stringify(buildJsonReport(run), null, 2)}\n`);
  } else {
    await rm(path, { force: true });
  }
}
