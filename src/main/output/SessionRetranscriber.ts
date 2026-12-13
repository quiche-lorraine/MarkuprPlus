/**
 * Transcribes a saved session again from its recorded audio, with an engine
 * chosen in the workspace, and rebuilds its feedback items and report.
 *
 * Marked issues are kept as saved: their comments are the user's own words.
 * Narration spoken while an issue was being marked stays with that issue and
 * is not turned into ordinary items. Screenshots of the former ordinary items
 * move to the new item closest in time, so none is lost.
 */

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  MarkedIssuePayload,
  RetranscriptionRecord,
  RetranscriptionResult,
  ReviewFeedbackCategory,
  ReviewFeedbackItem,
  ReviewFeedbackSeverity,
  Screenshot,
} from '../../shared/types';
import { feedbackAnalyzer } from '../analysis';
import { readSavedReviewSession } from './SavedReviewStore';
import { updateSavedReviewSession } from './SavedReviewUpdater';

/** Same pause as the live pipeline: longer silences start a new item. */
const GROUP_GAP_MS = 2_200;
/** Limits of the review editor (SavedReviewUpdater). */
const MAX_REVIEW_ITEMS = 200;
const MAX_SCREENSHOTS_PER_ITEM = 20;

const AUDIO_FILE_PATTERN = /^session-audio\.(webm|ogg|m4a|mp4|wav)$/i;
const AUDIO_MIME_TYPES: Record<string, string> = {
  webm: 'audio/webm',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  mp4: 'audio/mp4',
  wav: 'audio/wav',
};

/** A transcribed span, at an absolute time (epoch milliseconds). */
export interface RetranscribedSegment {
  text: string;
  startMs: number;
}

export interface SessionAudioFile {
  path: string;
  mimeType: string;
  durationMs: number;
}

export interface SessionTranscript {
  /** Spans in seconds from the start of the audio. */
  segments: Array<{ text: string; startSec: number }>;
  /** Readable name of the engine that produced them. */
  engine: string;
}

export interface SessionRetranscriberDependencies {
  /** Transcribes the audio; throws with a message safe to show on failure. */
  transcribe(audio: SessionAudioFile): Promise<SessionTranscript>;
  outputRoot: string;
  now?: () => Date;
}

type MarkedWindow = Pick<MarkedIssuePayload, 'startedAt' | 'completedAt'>;

/** Time windows of the marked issues saved in metadata.json. */
async function readMarkedIssueWindows(sessionDir: string): Promise<MarkedWindow[]> {
  try {
    const metadata = JSON.parse(await readFile(join(sessionDir, 'metadata.json'), 'utf8')) as {
      markedIssues?: unknown;
    };
    if (!Array.isArray(metadata.markedIssues)) return [];
    return metadata.markedIssues
      .filter((issue): issue is MarkedWindow => Boolean(issue)
        && Number.isFinite((issue as MarkedWindow).startedAt)
        && Number.isFinite((issue as MarkedWindow).completedAt))
      .map((issue) => ({ startedAt: issue.startedAt, completedAt: issue.completedAt }));
  } catch {
    return [];
  }
}

/** The recorded audio of a session folder, or null when it has none. */
export async function findSessionAudio(sessionDir: string): Promise<{ path: string; mimeType: string } | null> {
  let files: string[];
  try {
    files = await readdir(sessionDir);
  } catch {
    return null;
  }
  const file = files.sort().find((name) => AUDIO_FILE_PATTERN.test(name));
  if (!file) return null;
  const extension = file.split('.').pop()?.toLowerCase() ?? '';
  return { path: join(sessionDir, file), mimeType: AUDIO_MIME_TYPES[extension] ?? 'application/octet-stream' };
}

function category(value: ReturnType<typeof feedbackAnalyzer.analyze>['category']): ReviewFeedbackCategory {
  switch (value) {
    case 'bug': return 'Bug';
    case 'ux-issue': return 'UX Issue';
    case 'suggestion': return 'Suggestion';
    case 'performance': return 'Performance';
    case 'question': return 'Question';
    default: return 'General';
  }
}

function severity(value: ReturnType<typeof feedbackAnalyzer.analyze>['severity']): ReviewFeedbackSeverity {
  switch (value) {
    case 'critical': return 'Critical';
    case 'high': return 'High';
    case 'medium': return 'Medium';
    default: return 'Low';
  }
}

interface SegmentGroup {
  startMs: number;
  endMs: number;
  texts: string[];
}

function insideMarkedIssue(timeMs: number, windows: readonly MarkedWindow[]): boolean {
  return windows.some((window) => timeMs >= window.startedAt && timeMs <= window.completedAt);
}

/** Groups segments separated by short pauses, merging the closest groups past `limit`. */
function groupSegments(segments: readonly RetranscribedSegment[], limit: number): SegmentGroup[] {
  const groups: SegmentGroup[] = [];
  for (const segment of segments) {
    const previous = groups[groups.length - 1];
    if (previous && segment.startMs - previous.endMs <= GROUP_GAP_MS) {
      previous.texts.push(segment.text);
      previous.endMs = segment.startMs;
    } else {
      groups.push({ startMs: segment.startMs, endMs: segment.startMs, texts: [segment.text] });
    }
  }
  while (groups.length > Math.max(1, limit)) {
    let closest = 0;
    for (let index = 1; index < groups.length - 1; index += 1) {
      if (groups[index + 1].startMs - groups[index].endMs < groups[closest + 1].startMs - groups[closest].endMs) {
        closest = index;
      }
    }
    const [first, second] = [groups[closest], groups[closest + 1]];
    groups.splice(closest, 2, {
      startMs: first.startMs,
      endMs: second.endMs,
      texts: [...first.texts, ...second.texts],
    });
  }
  return groups;
}

function distanceToGroup(timeMs: number, group: SegmentGroup): number {
  if (timeMs < group.startMs) return group.startMs - timeMs;
  if (timeMs > group.endMs) return timeMs - group.endMs;
  return 0;
}

/**
 * Rebuilds the feedback items of a session from a new transcript. Returns the
 * marked issue items unchanged, after the new ordinary items.
 */
export function rebuildFeedbackItems(
  previousItems: readonly ReviewFeedbackItem[],
  segments: readonly RetranscribedSegment[],
  markedIssues: readonly MarkedWindow[] = [],
): ReviewFeedbackItem[] {
  const markedItems = previousItems.filter((item) => item.reviewItemKind === 'marked-issue');
  const ordinaryItems = previousItems.filter((item) => item.reviewItemKind !== 'marked-issue');
  const usable = segments
    .map((segment) => ({ text: segment.text.replace(/\s+/g, ' ').trim(), startMs: Math.round(segment.startMs) }))
    .filter((segment) => segment.text && Number.isFinite(segment.startMs) && !insideMarkedIssue(segment.startMs, markedIssues))
    .sort((a, b) => a.startMs - b.startMs);
  const groups = groupSegments(usable, MAX_REVIEW_ITEMS - markedItems.length);
  if (groups.length === 0) return [];

  const screenshots: Screenshot[][] = groups.map(() => []);
  const movedShots = ordinaryItems.flatMap((item) => item.screenshots.map((shot) => ({
    shot,
    timeMs: Number.isFinite(shot.timestamp) && shot.timestamp > 0 ? shot.timestamp : item.timestamp,
  })));
  for (const { shot, timeMs } of movedShots) {
    const byDistance = groups
      .map((group, index) => ({ index, distance: distanceToGroup(timeMs, group) }))
      .sort((a, b) => a.distance - b.distance);
    const target = byDistance.find(({ index }) => screenshots[index].length < MAX_SCREENSHOTS_PER_ITEM)
      ?? byDistance[0];
    screenshots[target.index].push(shot);
  }

  const takenIds = new Set(markedItems.map((item) => item.id));
  let nextNumber = 1;
  const nextId = (): string => {
    while (takenIds.has(`transcript-${nextNumber}`)) nextNumber += 1;
    const id = `transcript-${nextNumber}`;
    nextNumber += 1;
    return id;
  };

  const rebuilt = groups.map((group, index): ReviewFeedbackItem => {
    const transcription = group.texts.join(' ');
    const analysis = feedbackAnalyzer.analyze(transcription);
    return {
      id: nextId(),
      transcription,
      timestamp: group.startMs,
      screenshots: [...screenshots[index]].sort((a, b) => a.timestamp - b.timestamp),
      title: analysis.suggestedTitle,
      keywords: analysis.keywords,
      category: category(analysis.category),
      severity: severity(analysis.severity),
      reviewItemKind: 'feedback',
    };
  });
  return [...rebuilt, ...markedItems];
}

/**
 * Transcribes a saved session again and rewrites its items, report, summary
 * and metadata. Leaves the session untouched when anything fails.
 */
export async function retranscribeSession(
  sessionDir: string,
  deps: SessionRetranscriberDependencies,
): Promise<RetranscriptionResult> {
  const review = await readSavedReviewSession(sessionDir);
  if (!review) {
    return { success: false, error: 'This session was saved before its feedback items were kept, so it cannot be transcribed again.' };
  }
  const audio = await findSessionAudio(sessionDir);
  if (!audio) {
    return { success: false, error: 'This session has no recorded audio to transcribe.' };
  }

  const durationMs = review.endTime && review.endTime > review.startTime ? review.endTime - review.startTime : 0;
  let transcript: SessionTranscript;
  try {
    transcript = await deps.transcribe({ ...audio, durationMs });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { success: false, error: `Transcription failed: ${message}. The session was left unchanged.` };
  }

  const segments = transcript.segments.map((segment) => ({
    text: segment.text,
    startMs: review.startTime + Math.max(0, segment.startSec) * 1_000,
  }));
  const feedbackItems = rebuildFeedbackItems(
    review.feedbackItems,
    segments,
    await readMarkedIssueWindows(sessionDir),
  );
  const ordinaryCount = feedbackItems.filter((item) => item.reviewItemKind !== 'marked-issue').length;
  if (ordinaryCount === 0) {
    return { success: false, error: `${transcript.engine} detected no speech outside the marked issues. The session was left unchanged.` };
  }

  const record: RetranscriptionRecord = {
    engine: transcript.engine,
    at: (deps.now?.() ?? new Date()).toISOString(),
  };
  const saved = await updateSavedReviewSession(
    { ...review, feedbackItems },
    sessionDir,
    deps.outputRoot,
    { retranscription: record },
  );
  if (!saved.success) {
    return { success: false, error: saved.error ?? 'The new transcription could not be saved.' };
  }
  return { success: true, itemCount: feedbackItems.length };
}
