import { describe, expect, it, vi } from 'vitest';
import { rebindShortcut, shortcutBindingsFrom } from '../../src/renderer/workspace/shortcutRebind';
import type { HotkeyConfig } from '../../src/shared/types';

const config = {
  toggleRecording: 'CommandOrControl+Shift+F',
  manualScreenshot: 'CommandOrControl+Shift+S',
  pauseResume: 'CommandOrControl+Shift+P',
} as HotkeyConfig;

describe('shortcutBindingsFrom', () => {
  it('maps the customizable shortcuts to their saved accelerators', () => {
    expect(shortcutBindingsFrom(config)).toEqual({
      'toggle-recording': 'CommandOrControl+Shift+F',
      'manual-screenshot': 'CommandOrControl+Shift+S',
      'pause-resume': 'CommandOrControl+Shift+P',
    });
    expect(shortcutBindingsFrom(undefined)['toggle-recording']).toBeUndefined();
  });
});

describe('rebindShortcut', () => {
  it('refuses shortcuts that cannot be customized', async () => {
    const update = vi.fn();
    await expect(rebindShortcut('close-window', 'Escape', update, vi.fn()))
      .resolves.toEqual({ success: false, error: 'This shortcut cannot be customized.' });
    expect(update).not.toHaveBeenCalled();
  });

  it('saves and confirms a registered binding', async () => {
    const saved = { ...config, toggleRecording: 'Alt+R' };
    const onApplied = vi.fn();
    const result = await rebindShortcut(
      'toggle-recording',
      'Alt+R',
      async () => ({ config: saved, results: [{ success: true, action: 'toggleRecording', accelerator: 'Alt+R' }] }),
      onApplied,
    );
    expect(result).toEqual({ success: true });
    expect(onApplied).toHaveBeenCalledWith(saved);
  });

  it('reports a fallback accelerator', async () => {
    const saved = { ...config, toggleRecording: 'Alt+Shift+R' };
    const result = await rebindShortcut(
      'toggle-recording',
      'Alt+R',
      async () => ({
        config: saved,
        results: [{ success: true, action: 'toggleRecording', accelerator: 'Alt+Shift+R', fallbackUsed: 'Alt+Shift+R' }],
      }),
      vi.fn(),
    );
    expect(result).toEqual({ success: true, notice: 'The requested shortcut was unavailable. Using Alt+Shift+R.' });
  });

  it('reports a registration failure and an exception', async () => {
    await expect(rebindShortcut(
      'pause-resume',
      'F1',
      async () => ({ config, results: [{ success: false, action: 'pauseResume', accelerator: 'F1', error: 'Taken' }] }),
      vi.fn(),
    )).resolves.toEqual({ success: false, error: 'Taken' });

    await expect(rebindShortcut('pause-resume', 'F1', async () => { throw new Error('Disk full'); }, vi.fn()))
      .resolves.toEqual({ success: false, error: 'Disk full' });
  });
});
