/**
 * Sizes of the small capture window, by state.
 *
 * At rest the window is a compact bar: start, status and a way to the
 * workspace. Dialogs that still open here (crash recovery, countdown, export)
 * take the larger portrait size while they are shown.
 */

export const PORTRAIT_POPOVER_SIZE = Object.freeze({
  width: 460,
  height: 680,
});

export const COMPACT_BAR_SIZE = Object.freeze({
  width: 320,
  height: 80,
});

export const POPOVER_SIZES = Object.freeze({
  idle: COMPACT_BAR_SIZE,
  recording: Object.freeze({ width: 316, height: 90 }),
  processing: Object.freeze({ width: 320, height: 140 }),
  complete: COMPACT_BAR_SIZE,
  error: Object.freeze({ width: 320, height: 104 }),
  settings: PORTRAIT_POPOVER_SIZE,
  dialog: PORTRAIT_POPOVER_SIZE,
});

export type PopoverState = keyof typeof POPOVER_SIZES;
