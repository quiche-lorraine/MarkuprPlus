/**
 * Builds the upload for the hosted feedback service from a saved session
 * folder: metadata.json, feedback-report.md, feedback-report.json, the review
 * items and the screenshots. Videos and audio are never sent.
 */

import { createHash } from 'crypto';
import * as fs from 'fs/promises';
import { basename, join } from 'path';
import { normalizeSessionStatus } from '../../shared/sessionStatus';
import type { SessionStatus } from '../../shared/sessionStatus';
import { JSON_REPORT_FILENAME } from '../output/JsonReportWriter';
import { readSessionMetadata } from '../output/SessionStatusStore';

export const FEEDBACK_FORMAT_VERSION = 1;
const REPORT_FILE = 'feedback-report.md';
const MAX_SCREENSHOTS = 500;
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
/** Dates after this are epoch milliseconds rather than offsets in the recording. */
const EPOCH_MS_THRESHOLD = 1_000_000_000_000;

type ScreenshotContentType = 'image/png' | 'image/jpeg' | 'image/webp';

export interface ScreenshotManifestEntry {
  name: string;
  contentType: ScreenshotContentType;
  sha256: string;
  bytes: number;
  width?: number;
  height?: number;
  timestampMs?: number;
}

export interface SessionUploadPayload {
  formatVersion: typeof FEEDBACK_FORMAT_VERSION;
  sessionId: string;
  title: string;
  recordedAt: string;
  durationMs?: number;
  source: { app: string; appVersion: string; os: string };
  reportMarkdown: string;
  transcript?: {
    text: string;
    segments?: Array<{ startMs: number; endMs: number; text: string }>;
  };
  analysis?: Record<string, unknown>;
  initialStatus: SessionStatus;
  screenshots: ScreenshotManifestEntry[];
}

export interface BuiltSessionUpload {
  payload: SessionUploadPayload;
  /** Absolute path of each screenshot, by manifest name. */
  files: Map<string, string>;
}

interface ReviewScreenshot {
  imagePath?: unknown;
  timestamp?: unknown;
  width?: unknown;
  height?: unknown;
}

interface ReviewItem {
  transcription?: unknown;
  timestamp?: unknown;
  screenshots?: unknown;
}

/** Content type from the file's first bytes, or null for anything else. */
export function sniffImageType(data: Buffer): ScreenshotContentType | null {
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png';
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return 'image/jpeg';
  }
  if (data.length >= 12 && data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

/** Offset in the recording, when `value` is an epoch date inside it. */
function offsetInRecording(value: unknown, startTime: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < EPOCH_MS_THRESHOLD || startTime <= 0) {
    return undefined;
  }
  const offset = Math.round(value - startTime);
  return offset >= 0 ? offset : undefined;
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

function clip(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max);
}

function buildTranscript(items: ReviewItem[], startTime: number): SessionUploadPayload['transcript'] {
  const spoken = items
    .map((item) => ({
      text: typeof item.transcription === 'string' ? item.transcription.trim() : '',
      startMs: offsetInRecording(item.timestamp, startTime),
    }))
    .filter((item) => item.text.length > 0);
  if (spoken.length === 0) {
    return undefined;
  }
  const text = spoken.map((item) => item.text).join('\n\n');
  if (spoken.some((item) => item.startMs === undefined)) {
    return { text };
  }
  const segments = spoken.map((item, index) => {
    const startMs = item.startMs as number;
    const next = spoken[index + 1]?.startMs;
    return { startMs, endMs: next !== undefined && next >= startMs ? next : startMs, text: item.text };
  });
  return { text, segments };
}

async function readOptionalText(path: string): Promise<string | null> {
  try {
    return await fs.readFile(path, 'utf8');
  } catch {
    return null;
  }
}

async function readAnalysis(sessionDir: string): Promise<Record<string, unknown> | undefined> {
  const text = await readOptionalText(join(sessionDir, JSON_REPORT_FILENAME));
  if (!text) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reads the session folder and returns what to send. Screenshots whose file
 * name the service would refuse, or that are not PNG, JPEG or WebP, are left out.
 */
export async function buildSessionUpload(sessionDir: string, appVersion: string): Promise<BuiltSessionUpload> {
  const metadata = await readSessionMetadata(sessionDir);
  const sessionId = metadata.sessionId;
  if (typeof sessionId !== 'string' || !NAME_PATTERN.test(sessionId)) {
    throw new Error('This session has no identifier the feedback service accepts.');
  }
  const startTime = typeof metadata.startTime === 'number' ? metadata.startTime : 0;
  const endTime = typeof metadata.endTime === 'number' ? metadata.endTime : 0;
  const source = (metadata.source ?? {}) as { name?: unknown };
  const environment = (metadata.environment ?? {}) as { os?: unknown; version?: unknown };
  const items = Array.isArray(metadata.reviewFeedbackItems) ? (metadata.reviewFeedbackItems as ReviewItem[]) : [];

  const shotDetails = new Map<string, ReviewScreenshot>();
  for (const item of items) {
    for (const shot of Array.isArray(item.screenshots) ? (item.screenshots as ReviewScreenshot[]) : []) {
      if (typeof shot.imagePath === 'string') {
        shotDetails.set(basename(shot.imagePath), shot);
      }
    }
  }

  const screenshotsDir = join(sessionDir, 'screenshots');
  let names: string[] = [];
  try {
    names = (await fs.readdir(screenshotsDir)).filter((name) => NAME_PATTERN.test(name) && !name.includes('..')).sort();
  } catch {
    names = [];
  }

  const screenshots: ScreenshotManifestEntry[] = [];
  const files = new Map<string, string>();
  for (const name of names) {
    if (screenshots.length >= MAX_SCREENSHOTS) {
      break;
    }
    const path = join(screenshotsDir, name);
    let data: Buffer;
    try {
      const stat = await fs.stat(path);
      if (!stat.isFile()) {
        continue;
      }
      data = await fs.readFile(path);
    } catch {
      continue;
    }
    const contentType = sniffImageType(data);
    if (!contentType) {
      continue;
    }
    const detail = shotDetails.get(name);
    const entry: ScreenshotManifestEntry = {
      name,
      contentType,
      sha256: createHash('sha256').update(data).digest('hex'),
      bytes: data.length,
    };
    const width = positiveInteger(detail?.width);
    const height = positiveInteger(detail?.height);
    const timestampMs = offsetInRecording(detail?.timestamp, startTime);
    if (width !== undefined && height !== undefined) {
      entry.width = width;
      entry.height = height;
    }
    if (timestampMs !== undefined) {
      entry.timestampMs = timestampMs;
    }
    screenshots.push(entry);
    files.set(name, path);
  }

  const title = typeof source.name === 'string' && source.name.trim().length > 0 ? source.name.trim() : 'Feedback session';
  const os = [environment.os, environment.version].filter((part) => typeof part === 'string' && part.length > 0).join(' ');
  const report = await readOptionalText(join(sessionDir, REPORT_FILE));

  const payload: SessionUploadPayload = {
    formatVersion: FEEDBACK_FORMAT_VERSION,
    sessionId,
    title: clip(title, 300),
    recordedAt: new Date(startTime > 0 ? startTime : Date.now()).toISOString(),
    source: {
      app: 'qa-assistant',
      appVersion: clip(appVersion || 'unknown', 40),
      os: clip(os || process.platform, 60),
    },
    reportMarkdown: report && report.trim().length > 0 ? report : '_No report was generated for this session._',
    initialStatus: normalizeSessionStatus(metadata.status),
    screenshots,
  };
  if (startTime > 0 && endTime > startTime) {
    payload.durationMs = Math.round(endTime - startTime);
  }
  const transcript = buildTranscript(items, startTime);
  if (transcript) {
    payload.transcript = transcript;
  }
  const analysis = await readAnalysis(sessionDir);
  if (analysis) {
    payload.analysis = analysis;
  }
  return { payload, files };
}
