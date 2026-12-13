export interface GlobalOverlayVisibilityInput {
  hasRecovery: boolean;
  showCountdown: boolean;
  countdownDuration: number;
  showExport: boolean;
}

export interface GlobalOverlayVisibility {
  recovery: boolean;
  countdown: boolean;
  exportDialog: boolean;
}

export function resolveGlobalOverlayVisibility(
  input: GlobalOverlayVisibilityInput,
): GlobalOverlayVisibility {
  const recovery = input.hasRecovery;
  return {
    recovery,
    countdown: !recovery
      && input.showCountdown
      && input.countdownDuration > 0,
    exportDialog: !recovery && input.showExport,
  };
}
