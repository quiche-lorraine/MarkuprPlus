import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  DEFAULT_SESSION_STATUS,
  isSessionStatus,
  normalizeSessionStatus,
  SESSION_STATUSES,
} from '../../src/shared/sessionStatus';
import { writeSessionStatus } from '../../src/main/output/SessionStatusStore';

describe('session status', () => {
  it('lists the five workflow statuses, to triage first', () => {
    expect(SESSION_STATUSES).toEqual(['triage', 'todo', 'in_progress', 'done', 'ignored']);
    expect(DEFAULT_SESSION_STATUS).toBe('triage');
  });

  it('reads a missing or unknown status as to triage', () => {
    expect(normalizeSessionStatus(undefined)).toBe('triage');
    expect(normalizeSessionStatus('archived')).toBe('triage');
    expect(normalizeSessionStatus(3)).toBe('triage');
    expect(normalizeSessionStatus('done')).toBe('done');
    expect(isSessionStatus('in_progress')).toBe(true);
    expect(isSessionStatus('In progress')).toBe(false);
  });
});

describe('writeSessionStatus', () => {
  let sessionDir: string;

  beforeEach(async () => {
    sessionDir = await fs.mkdtemp(join(tmpdir(), 'qa-assistant-status-'));
  });

  afterEach(async () => {
    await fs.rm(sessionDir, { recursive: true, force: true });
  });

  it('stores the status and keeps every other metadata field', async () => {
    const metadata = { sessionId: 's-1', startTime: 1, itemCount: 2, reviewFeedbackItems: [{ id: 'x' }] };
    await fs.writeFile(join(sessionDir, 'metadata.json'), JSON.stringify(metadata));

    await writeSessionStatus(sessionDir, 'in_progress');

    const stored = JSON.parse(await fs.readFile(join(sessionDir, 'metadata.json'), 'utf8'));
    expect(stored).toEqual({ ...metadata, status: 'in_progress' });
    expect(await fs.readdir(sessionDir)).toEqual(['metadata.json']);
  });

  it('refuses metadata that is not an object and leaves it untouched', async () => {
    await fs.writeFile(join(sessionDir, 'metadata.json'), '[1,2]');
    await expect(writeSessionStatus(sessionDir, 'done')).rejects.toThrow();
    expect(await fs.readFile(join(sessionDir, 'metadata.json'), 'utf8')).toBe('[1,2]');
  });

  it('fails when the session has no metadata', async () => {
    await expect(writeSessionStatus(sessionDir, 'done')).rejects.toThrow();
  });
});
