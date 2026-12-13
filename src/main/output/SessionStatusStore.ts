/**
 * Writes the workflow status of a saved session in its metadata.json.
 */

import * as fs from 'fs/promises';
import { join } from 'path';
import type { SessionStatus } from '../../shared/sessionStatus';

const METADATA_FILE = 'metadata.json';

/**
 * Stores `status` in the session's metadata.json, keeping every other field.
 * The file is replaced atomically so a crash never leaves it half written.
 */
export async function writeSessionStatus(sessionDir: string, status: SessionStatus): Promise<void> {
  const path = join(sessionDir, METADATA_FILE);
  const parsed: unknown = JSON.parse(await fs.readFile(path, 'utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Session metadata is not an object');
  }
  const next = { ...(parsed as Record<string, unknown>), status };
  const temporaryPath = `${path}.status-${process.pid}-${Date.now()}.tmp`;
  try {
    await fs.writeFile(temporaryPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    await fs.rename(temporaryPath, path);
  } finally {
    await fs.rm(temporaryPath, { force: true }).catch(() => undefined);
  }
}
