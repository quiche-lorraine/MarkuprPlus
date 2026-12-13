import { describe, expect, it } from 'vitest';
import { parseWorkspaceNavigation } from '../../src/shared/workspaceNavigation';

describe('parseWorkspaceNavigation', () => {
  it('accepts every known view', () => {
    for (const view of ['sessions', 'history', 'settings', 'shortcuts']) {
      expect(parseWorkspaceNavigation({ view })).toEqual({ view });
    }
  });

  it('rejects payloads that are not a navigation', () => {
    expect(parseWorkspaceNavigation(null)).toBeNull();
    expect(parseWorkspaceNavigation('settings')).toBeNull();
    expect(parseWorkspaceNavigation({})).toBeNull();
    expect(parseWorkspaceNavigation({ view: 'review' })).toBeNull();
  });

  it('keeps valid optional fields and drops unknown ones', () => {
    expect(parseWorkspaceNavigation({
      view: 'sessions',
      sessionId: 'session-2026_12.13',
      onboarding: true,
      extra: 'ignored',
    })).toEqual({ view: 'sessions', sessionId: 'session-2026_12.13', onboarding: true });
    expect(parseWorkspaceNavigation({ view: 'settings', settingsTab: 'advanced' }))
      .toEqual({ view: 'settings', settingsTab: 'advanced' });
  });

  it('ignores a bad optional field instead of rejecting the request', () => {
    expect(parseWorkspaceNavigation({
      view: 'sessions',
      sessionId: '../../etc/passwd',
      settingsTab: 'unknown',
      onboarding: 'yes',
    })).toEqual({ view: 'sessions' });
    expect(parseWorkspaceNavigation({ view: 'sessions', sessionId: 'a'.repeat(201) }))
      .toEqual({ view: 'sessions' });
  });
});
