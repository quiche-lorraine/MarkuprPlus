/**
 * Rebinding a customizable shortcut from the Keyboard Shortcuts view.
 */

import type { HotkeyConfig } from '../../shared/types';

export interface ShortcutRebindResult {
  success: boolean;
  error?: string;
  notice?: string;
}

interface HotkeyRegistrationResult {
  success: boolean;
  action: keyof HotkeyConfig;
  accelerator: string;
  fallbackUsed?: string;
  error?: string;
}

interface HotkeyUpdate {
  config: HotkeyConfig;
  results: unknown[];
}

export const SHORTCUT_HOTKEY_KEYS: Readonly<Record<string, keyof HotkeyConfig>> = {
  'toggle-recording': 'toggleRecording',
  'manual-screenshot': 'manualScreenshot',
  'pause-resume': 'pauseResume',
};

/** The customizable bindings, keyed by shortcut id. */
export function shortcutBindingsFrom(
  hotkeys: Partial<HotkeyConfig> | undefined,
): Partial<Record<string, string>> {
  const bindings: Partial<Record<string, string>> = {};
  for (const [shortcutId, hotkeyKey] of Object.entries(SHORTCUT_HOTKEY_KEYS)) {
    bindings[shortcutId] = hotkeys?.[hotkeyKey];
  }
  return bindings;
}

function findHotkeyRegistrationResult(
  results: unknown[],
  action: keyof HotkeyConfig,
): HotkeyRegistrationResult | null {
  const result = results.find((candidate) => (
    typeof candidate === 'object' &&
    candidate !== null &&
    'action' in candidate &&
    candidate.action === action
  ));
  if (
    typeof result !== 'object' ||
    result === null ||
    !('success' in result) ||
    typeof result.success !== 'boolean' ||
    !('accelerator' in result) ||
    typeof result.accelerator !== 'string'
  ) {
    return null;
  }
  return result as unknown as HotkeyRegistrationResult;
}

/**
 * Saves a new binding and reports what was actually registered. `onApplied`
 * receives the saved hotkey configuration, whatever the outcome.
 */
export async function rebindShortcut(
  shortcutId: string,
  newKeys: string,
  updateConfig: (config: Partial<HotkeyConfig>) => Promise<HotkeyUpdate>,
  onApplied: (config: HotkeyConfig) => void,
): Promise<ShortcutRebindResult> {
  const hotkeyKey = SHORTCUT_HOTKEY_KEYS[shortcutId];
  if (!hotkeyKey) {
    return { success: false, error: 'This shortcut cannot be customized.' };
  }

  try {
    const update = await updateConfig({ [hotkeyKey]: newKeys });
    const registration = findHotkeyRegistrationResult(update.results, hotkeyKey);
    const savedAccelerator = update.config[hotkeyKey];
    onApplied(update.config);

    if (update.results.length > 0 && !registration) {
      return { success: false, error: 'The hotkey registration result was invalid.' };
    }
    if (registration?.success === false) {
      return {
        success: false,
        error: registration.error || 'Unable to register this shortcut.',
      };
    }
    if (registration?.fallbackUsed) {
      return {
        success: true,
        notice: `The requested shortcut was unavailable. Using ${savedAccelerator}.`,
      };
    }
    if (!savedAccelerator || (registration && registration.accelerator !== savedAccelerator)) {
      return { success: false, error: 'The registered shortcut did not match the saved setting.' };
    }

    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unable to save this shortcut.',
    };
  }
}
