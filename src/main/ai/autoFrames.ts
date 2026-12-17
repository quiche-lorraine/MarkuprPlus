import { promises as fs } from 'fs';
import { basename } from 'path';
import { nativeImage } from 'electron';
import type { Screenshot } from '../SessionController';
import type { AIAnalysisResult } from './types';

/** Most automatic frames sent to the report AI (ImageOptimizer's own cap). */
export const MAX_AUTO_FRAMES = 20;

/**
 * Loads the frames extracted from the recording as screenshots the report AI
 * can pick from. Frames of marked issues are the tester's own and stay out.
 */
export async function loadAutoFrames(
  frames: Array<{ path: string; timestamp: number; markedIssueId?: string }>,
  videoStartMs: number,
): Promise<Screenshot[]> {
  const ordinary = frames
    .filter((frame) => !frame.markedIssueId)
    .sort((a, b) => a.timestamp - b.timestamp);
  // shortcut: keeps the first 20 frames of a long session, spread them evenly if sessions often have more.
  const screenshots: Screenshot[] = [];
  for (const frame of ordinary.slice(0, MAX_AUTO_FRAMES)) {
    try {
      const buffer = await fs.readFile(frame.path);
      const { width, height } = nativeImage.createFromBuffer(buffer).getSize();
      if (!width || !height) continue;
      const filename = basename(frame.path);
      screenshots.push({
        id: filename,
        filename,
        timestamp: videoStartMs + Math.round(frame.timestamp * 1000),
        buffer,
        width,
        height,
        trigger: 'auto',
      });
    } catch {
      // A missing or unreadable frame is left out; the report never links it.
    }
  }
  return screenshots;
}

/**
 * The automatic frames the AI attached to a feedback item, or null when it
 * attached none: then it may not have seen them, and every frame is kept.
 */
export function framesChosenByAi(
  analysis: AIAnalysisResult | undefined,
  screenshots: Screenshot[],
): Set<string> | null {
  const chosen = new Set<string>();
  for (const item of analysis?.items ?? []) {
    for (const index of item.screenshotIndices) {
      const filename = screenshots[index]?.filename;
      if (filename) chosen.add(filename);
    }
  }
  return chosen.size > 0 ? chosen : null;
}
