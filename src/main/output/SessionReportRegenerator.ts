/**
 * Writes the report of a saved session again, with a provider, model and
 * profile chosen in the workspace, from the feedback items kept with it.
 *
 * The items are the input: edits made in the review editor are kept and fed
 * to the analysis. Marked issues are inserted again as saved, and sections the
 * analysis cannot rebuild (recording, audio, extracted frames) are carried
 * over from the previous report. Screenshots the previous report showed and
 * the new one does not are listed at the end, so no evidence is lost.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  MarkedIssuePayload,
  ReportInstructions,
  ReportRunRecord,
  ReportRegenerationResult,
  ReviewFeedbackItem,
} from '../../shared/types';
import type { Session } from '../SessionController';
import { readSavedReviewSession } from './SavedReviewStore';
import {
  appendPreservedSections,
  assertContainedSessionDirectory,
  atomicWrite,
} from './SavedReviewUpdater';
import { insertMarkedIssuesSection } from './MarkedIssueReportBuilder';
import type { AIAnalysisResult } from '../ai/types';
import type { ReportFormat } from '../../shared/providerConfig';
import { syncJsonReport } from './JsonReportWriter';

export const SCREENSHOTS_APPENDIX_HEADING = 'Screenshots';

/** What the analysis returns, as AIPipelineManager.processSession does. */
export interface RegeneratedReport {
  document: { content: string };
  pipelineOutput: {
    aiEnhanced: boolean;
    fallbackReason?: string;
    providerLabel?: string;
    actualModel?: string | null;
    analysis?: AIAnalysisResult;
  };
}

export interface ReportRunChoice {
  /** Provider id, 'rules' for the built-in report. */
  provider: string;
  model: string | null;
  /** Profile name, when one was chosen. */
  profile: string | null;
  instructions?: ReportInstructions;
  /** The json format also writes feedback-report.json. Markdown by default. */
  format?: ReportFormat;
}

export interface SessionReportRegeneratorDependencies {
  outputRoot: string;
  analyze: (session: Session) => Promise<RegeneratedReport>;
  now?: () => Date;
}

interface StoredMetadata {
  sessionId?: unknown;
  source?: { id?: unknown; name?: unknown };
  markedIssues?: MarkedIssuePayload[];
  [key: string]: unknown;
}

/** Rebuild the in-memory session the analysis expects from saved items. */
export function sessionFromReview(
  review: { id: string; startTime: number; endTime?: number; feedbackItems: ReviewFeedbackItem[] },
  metadata: StoredMetadata,
  instructions?: ReportInstructions,
): Session {
  const ordinary = review.feedbackItems
    .filter((item) => item.reviewItemKind !== 'marked-issue')
    .sort((a, b) => a.timestamp - b.timestamp);
  const sourceId = typeof metadata.source?.id === 'string' ? metadata.source.id : 'saved-session';
  const sourceName = typeof metadata.source?.name === 'string' ? metadata.source.name : undefined;
  const hasInstructions = Boolean(instructions?.prompt || instructions?.language);
  return {
    id: review.id,
    startTime: review.startTime,
    endTime: review.endTime,
    state: 'complete',
    sourceId,
    feedbackItems: ordinary.map((item) => ({
      id: item.id,
      timestamp: item.timestamp,
      text: item.transcription,
      confidence: 1,
    })),
    transcriptBuffer: ordinary.map((item) => ({
      text: item.transcription,
      isFinal: true,
      confidence: 1,
      timestamp: item.timestamp / 1_000,
      tier: 'whisper' as const,
    })),
    screenshotBuffer: [],
    metadata: {
      sourceId,
      ...(sourceName ? { sourceName } : {}),
      markedIssues: metadata.markedIssues ?? [],
      ...(hasInstructions ? { reportInstructions: instructions } : {}),
    },
  };
}

const IMAGE_LINE = /^!\[[^\]]*\]\(([^)\s]+)\)\s*$/;

/** Image lines of the previous report whose file the new report no longer shows. */
export function appendMissingScreenshots(report: string, previous: string): string {
  const shown = new Set<string>();
  for (const line of report.split('\n')) {
    const match = IMAGE_LINE.exec(line.trim());
    if (match) shown.add(match[1]);
  }
  const missing: string[] = [];
  for (const line of previous.split('\n')) {
    const match = IMAGE_LINE.exec(line.trim());
    if (match && !shown.has(match[1])) {
      shown.add(match[1]);
      missing.push(line.trim());
    }
  }
  if (missing.length === 0) return report;
  return `${report.trimEnd()}\n\n## ${SCREENSHOTS_APPENDIX_HEADING}\n\n`
    + 'Screenshots of the previous report.\n\n'
    + `${missing.join('\n\n')}\n`;
}

export async function regenerateSessionReport(
  sessionDir: string,
  choice: ReportRunChoice,
  deps: SessionReportRegeneratorDependencies,
): Promise<ReportRegenerationResult> {
  const safeSessionDir = await assertContainedSessionDirectory(sessionDir, deps.outputRoot);
  const review = await readSavedReviewSession(safeSessionDir);
  if (!review) {
    return {
      success: false,
      error: 'This session was saved before its feedback items were kept, so its report cannot be written again.',
    };
  }
  const reportPath = join(safeSessionDir, 'feedback-report.md');
  const metadataPath = join(safeSessionDir, 'metadata.json');
  const [previousReport, metadataText] = await Promise.all([
    readFile(reportPath, 'utf8'),
    readFile(metadataPath, 'utf8'),
  ]);
  const metadata = JSON.parse(metadataText) as StoredMetadata;
  if (metadata.sessionId !== review.id) {
    return { success: false, error: 'The session does not match its saved report.' };
  }

  const session = sessionFromReview(review, metadata, choice.instructions);
  if (session.feedbackItems.length === 0) {
    return {
      success: false,
      error: 'This session has no feedback items outside the marked issues. The report was left unchanged.',
    };
  }

  let result: RegeneratedReport;
  try {
    result = await deps.analyze(session);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      success: false,
      error: `${choice.provider} could not write the report: ${message}. The session was left unchanged.`,
    };
  }
  const providerLabel = result.pipelineOutput.providerLabel || choice.provider;
  if (choice.provider !== 'rules' && !result.pipelineOutput.aiEnhanced) {
    const reason = result.pipelineOutput.fallbackReason || 'no analysis was returned';
    return {
      success: false,
      error: `${providerLabel} could not write the report: ${reason}. The session was left unchanged.`,
    };
  }

  const markedIssues = metadata.markedIssues ?? [];
  let report = result.document.content;
  if (markedIssues.length > 0) {
    report = insertMarkedIssuesSection(report, markedIssues, './screenshots');
  }
  report = appendPreservedSections(report, previousReport);
  report = appendMissingScreenshots(report, previousReport);

  const record: ReportRunRecord = {
    provider: providerLabel,
    model: result.pipelineOutput.actualModel ?? choice.model,
    profile: choice.profile,
    at: (deps.now?.() ?? new Date()).toISOString(),
  };
  await atomicWrite(reportPath, report);
  await syncJsonReport(safeSessionDir, choice.format ?? 'markdown', {
    sessionId: review.id,
    generatedAt: record.at,
    profile: choice.profile,
    language: choice.instructions?.language || 'en',
    provider: providerLabel,
    model: record.model,
    analysis: result.pipelineOutput.analysis,
  });
  await atomicWrite(metadataPath, `${JSON.stringify({ ...metadata, reportRun: record }, null, 2)}\n`);
  return { success: true, record };
}
