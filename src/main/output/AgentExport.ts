/**
 * Agent export: gathers several saved sessions into one Markdown file that an
 * AI coding agent (Claude Code, Codex…) can read on its own.
 *
 * Relative links in each report (./screenshots/fb-001.png) are rewritten to
 * absolute paths, so the file works wherever it is opened from, and every
 * screenshot of a session is listed even if the report does not link it.
 */

import * as fs from 'fs/promises';
import { isAbsolute, join, resolve } from 'path';

export const AGENT_EXPORT_DIRECTORY = 'exports';

export interface AgentExportSession {
  id: string;
  sourceName: string;
  startTime: number;
  endTime?: number;
  status?: string;
  folder: string;
  reportPath: string;
  /** Report Markdown, or null when the session has no report file. */
  markdown: string | null;
  /** Absolute screenshot paths. */
  screenshots: string[];
}

const EXTERNAL_TARGET = /^(?:[a-z][a-z0-9+.-]*:|#|\/|\\|<)/i;
const WINDOWS_DRIVE = /^[a-z]:[\\/]/i;
const LINK_TARGET = /(!?\[[^\]\n]*\]\()([^)\s]+)((?:\s+"[^"\n]*")?\))/g;

/** Writes a path so a Markdown link keeps it whole, even with spaces. */
export function markdownPathTarget(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  return /[\s()<>]/.test(normalized) ? `<${normalized}>` : normalized;
}

/** Turns relative link targets into absolute paths inside `sessionFolder`. */
export function absolutizeMarkdownLinks(markdown: string, sessionFolder: string): string {
  return transformOutsideCode(markdown, (text) => text.replace(LINK_TARGET, (match, open: string, target: string, close: string) => {
    if (EXTERNAL_TARGET.test(target) || WINDOWS_DRIVE.test(target) || isAbsolute(target)) {
      return match;
    }
    let decoded = target;
    try {
      decoded = decodeURI(target);
    } catch {
      // Keep the target as written.
    }
    return `${open}${markdownPathTarget(resolve(sessionFolder, decoded))}${close}`;
  }));
}

/** Pushes every heading down `levels` levels (capped at h6), outside code. */
export function demoteHeadings(markdown: string, levels: number): string {
  return transformOutsideCode(markdown, (text) => text.replace(/^(#{1,6})(?=\s)/gm, (hashes: string) =>
    '#'.repeat(Math.min(6, hashes.length + levels))));
}

function transformOutsideCode(markdown: string, transform: (text: string) => string): string {
  const lines = markdown.split('\n');
  const out: string[] = [];
  let buffer: string[] = [];
  let fence: string | null = null;
  const flush = () => {
    if (buffer.length) out.push(transform(buffer.join('\n')));
    buffer = [];
  };
  for (const line of lines) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence === null && marker) {
      flush();
      fence = marker[0].repeat(marker.length);
      out.push(line);
    } else if (fence !== null) {
      out.push(line);
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = null;
    } else {
      buffer.push(line);
    }
  }
  flush();
  return out.join('\n');
}

function formatDuration(startTime: number, endTime?: number): string {
  if (!endTime || endTime < startTime) return 'unknown duration';
  const seconds = Math.round((endTime - startTime) / 1000);
  const minutes = Math.floor(seconds / 60);
  return minutes > 0 ? `${minutes} min ${seconds % 60} s` : `${seconds} s`;
}

/** Builds the combined Markdown document. Sessions keep the given order. */
export function buildAgentExportMarkdown(sessions: AgentExportSession[], generatedAt = new Date()): string {
  const parts: string[] = [
    `# Feedback sessions for an agent`,
    '',
    `Generated ${generatedAt.toISOString()} · ${sessions.length} session${sessions.length === 1 ? '' : 's'}.`,
    '',
    'Screenshot links are absolute paths: open them to see each moment described.',
    '',
    '## Contents',
    '',
    ...sessions.map((session, index) => `${index + 1}. ${session.sourceName} (${new Date(session.startTime).toISOString()})`),
  ];

  sessions.forEach((session, index) => {
    parts.push(
      '',
      '---',
      '',
      `## Session ${index + 1}: ${session.sourceName}`,
      '',
      `- Recorded: ${new Date(session.startTime).toISOString()} (${formatDuration(session.startTime, session.endTime)})`,
      ...(session.status ? [`- Status: ${session.status}`] : []),
      `- Session folder: ${markdownPathTarget(session.folder)}`,
      `- Original report: ${markdownPathTarget(session.reportPath)}`,
      '',
    );
    if (session.markdown === null) {
      parts.push('_This session has no report file._');
    } else {
      parts.push(demoteHeadings(absolutizeMarkdownLinks(session.markdown.trim(), session.folder), 2));
    }
    if (session.screenshots.length) {
      parts.push('', `### Screenshots of session ${index + 1}`, '');
      for (const shot of session.screenshots) parts.push(`- ${markdownPathTarget(shot)}`);
    }
  });

  return `${parts.join('\n')}\n`;
}

/** Writes the document under `<outputDirectory>/exports/` and returns its path. */
export async function writeAgentExport(
  outputDirectory: string,
  sessions: AgentExportSession[],
  now = new Date(),
): Promise<string> {
  const directory = join(outputDirectory, AGENT_EXPORT_DIRECTORY);
  await fs.mkdir(directory, { recursive: true });
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const filePath = join(directory, `agent-export-${stamp}.md`);
  await fs.writeFile(filePath, buildAgentExportMarkdown(sessions, now), 'utf-8');
  return filePath;
}
