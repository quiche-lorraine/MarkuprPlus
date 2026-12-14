import { describe, expect, it } from 'vitest';
import {
  COMPACT_BAR_SIZE,
  POPOVER_SIZES,
  PORTRAIT_POPOVER_SIZE,
} from '../../src/shared/popoverLayout';

describe('popover layout contract', () => {
  it('shows a 320 by 80 bar at rest and when a session is done', () => {
    expect(COMPACT_BAR_SIZE).toEqual({ width: 320, height: 80 });
    expect(POPOVER_SIZES.idle).toEqual(COMPACT_BAR_SIZE);
    expect(POPOVER_SIZES.complete).toEqual(COMPACT_BAR_SIZE);
  });

  it('leaves one line for the message of an error', () => {
    expect(POPOVER_SIZES.error).toEqual({ width: 320, height: 104 });
  });

  it('keeps the portrait size for dialogs shown in the small window', () => {
    expect(PORTRAIT_POPOVER_SIZE).toEqual({ width: 460, height: 680 });
    expect(POPOVER_SIZES.dialog).toEqual(PORTRAIT_POPOVER_SIZE);
    expect(POPOVER_SIZES.settings).toEqual(PORTRAIT_POPOVER_SIZE);
  });

  it('preserves compact HUD dimensions', () => {
    expect(POPOVER_SIZES.recording).toEqual({ width: 316, height: 90 });
    expect(POPOVER_SIZES.processing).toEqual({ width: 320, height: 140 });
  });
});
