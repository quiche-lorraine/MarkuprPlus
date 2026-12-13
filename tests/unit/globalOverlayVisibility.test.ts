import { describe, expect, it } from 'vitest';
import { resolveGlobalOverlayVisibility } from '../../src/renderer/globalOverlayVisibility';

describe('global overlay visibility', () => {
  it('gives recovery exclusive precedence over countdown and export', () => {
    expect(resolveGlobalOverlayVisibility({
      hasRecovery: true,
      showCountdown: true,
      countdownDuration: 5,
      showExport: true,
    })).toEqual({
      recovery: true,
      countdown: false,
      exportDialog: false,
    });
  });

  it('hides a countdown that has no configured duration', () => {
    expect(resolveGlobalOverlayVisibility({
      hasRecovery: false,
      showCountdown: true,
      countdownDuration: 0,
      showExport: false,
    })).toEqual({
      recovery: false,
      countdown: false,
      exportDialog: false,
    });
  });

  it('allows Export over an active configured countdown', () => {
    expect(resolveGlobalOverlayVisibility({
      hasRecovery: false,
      showCountdown: true,
      countdownDuration: 3,
      showExport: true,
    })).toEqual({
      recovery: false,
      countdown: true,
      exportDialog: true,
    });
  });
});
