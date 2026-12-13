import { describe, expect, it } from 'vitest';
import {
  countSessionsByStatus,
  filterSessions,
  formatSessionDuration,
  resolveSelection,
  type WorkspaceSessionSummary,
} from '../../src/renderer/workspace/sessionList';
import { localPathToFileUrl } from '../../src/renderer/workspace/fileUrl';

function session(id: string, startTime: number, extra: Partial<WorkspaceSessionSummary> = {}): WorkspaceSessionSummary {
  return {
    id,
    startTime,
    endTime: startTime + 65_000,
    itemCount: 1,
    screenshotCount: 1,
    sourceName: `Session ${id}`,
    folder: `/out/${id}`,
    ...extra,
  };
}

describe('workspace session list', () => {
  const sessions = [
    session('a', 1_000, { sourceName: 'Godot editor' }),
    session('b', 3_000, { transcriptionPreview: 'The jump feels floaty' }),
    session('c', 2_000),
  ];

  it('sorts newest first', () => {
    expect(filterSessions(sessions, '').map((s) => s.id)).toEqual(['b', 'c', 'a']);
  });

  it('filters by name or transcript preview, ignoring case', () => {
    expect(filterSessions(sessions, 'godot').map((s) => s.id)).toEqual(['a']);
    expect(filterSessions(sessions, 'FLOATY').map((s) => s.id)).toEqual(['b']);
    expect(filterSessions(sessions, 'nothing')).toEqual([]);
  });

  it('filters by status, sessions without one counting as to triage', () => {
    const withStatus = [
      session('a', 1_000, { status: 'done' }),
      session('b', 3_000, { status: 'todo', sourceName: 'Godot run' }),
      session('c', 2_000),
    ];
    expect(filterSessions(withStatus, '', 'all').map((s) => s.id)).toEqual(['b', 'c', 'a']);
    expect(filterSessions(withStatus, '', 'triage').map((s) => s.id)).toEqual(['c']);
    expect(filterSessions(withStatus, '', 'done').map((s) => s.id)).toEqual(['a']);
    expect(filterSessions(withStatus, 'godot', 'todo').map((s) => s.id)).toEqual(['b']);
    expect(filterSessions(withStatus, 'godot', 'done')).toEqual([]);
    expect(countSessionsByStatus(withStatus)).toEqual({ triage: 1, todo: 1, in_progress: 0, done: 1, ignored: 0 });
  });

  it('keeps an existing selection and otherwise picks the first session', () => {
    expect(resolveSelection(sessions, 'c')).toBe('c');
    expect(resolveSelection(sessions, 'gone')).toBe('a');
    expect(resolveSelection([], 'a')).toBeNull();
  });

  it('formats durations as minutes and seconds', () => {
    expect(formatSessionDuration(0, 65_000)).toBe('1:05');
    expect(formatSessionDuration(10, 0)).toBe('0:00');
  });
});

describe('localPathToFileUrl', () => {
  it('converts POSIX paths and encodes special characters', () => {
    expect(localPathToFileUrl('/home/me/My Sessions/shot #1.png'))
      .toBe('file:///home/me/My%20Sessions/shot%20%231.png');
  });

  it('converts Windows paths', () => {
    expect(localPathToFileUrl('C:\\Users\\me\\shot 1.png'))
      .toBe('file:///C:/Users/me/shot%201.png');
  });
});
