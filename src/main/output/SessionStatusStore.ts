/**
 * Writes the workflow status, and other fields, of a saved session in its
 * metadata.json.
 */

import * as fs from 'fs/promises';
import { join } from 'path';
import type { SessionStatus } from '../../shared/sessionStatus';

const METADATA_FILE = 'metadata.json';

/** Reads a session's metadata.json as a plain object. */
export async function readSessionMetadata(sessionDir: string): Promise<Record<string, unknown>> {
  const parsed: unknown = JSON.parse(await fs.readFile(join(sessionDir, METADATA_FILE), 'utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Session metadata is not an object');
  }
  return parsed as Record<string, unknown>;
}

/**
 * Merges `fields` into the session's metadata.json, keeping every other field.
 * The file is replaced atomically so a crash never leaves it half written.
 */
export async function updateSessionMetadata(
  sessionDir: string,
  fields: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const path = join(sessionDir, METADATA_FILE);
  const next = { ...(await readSessionMetadata(sessionDir)), ...fields };
  const temporaryPath = `${path}.update-${process.pid}-${Date.now()}.tmp`;
  try {
    await fs.writeFile(temporaryPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    await fs.rename(temporaryPath, path);
  } finally {
    await fs.rm(temporaryPath, { force: true }).catch(() => undefined);
  }
  return next;
}

/** Stores `status` in the session's metadata.json, keeping every other field. */
export async function writeSessionStatus(sessionDir: string, status: SessionStatus): Promise<void> {
  await updateSessionMetadata(sessionDir, { status });
}
