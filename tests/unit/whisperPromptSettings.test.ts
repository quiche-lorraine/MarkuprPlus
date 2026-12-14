import { BrowserWindow } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/shared/types';
import { SettingsManager } from '../../src/main/settings/SettingsManager';
import {
  DEFAULT_WHISPER_INITIAL_PROMPT,
  LEGACY_WHISPER_INITIAL_PROMPTS,
} from '../../src/shared/whisperPrompt';

function normalize(settings: SettingsManager): void {
  (settings as unknown as { normalizeWhisperPrompt(): void }).normalizeWhisperPrompt();
}

describe('Whisper vocabulary hint', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(BrowserWindow, { getAllWindows: vi.fn(() => []) });
  });

  it('defaults to French game QA vocabulary', () => {
    expect(DEFAULT_SETTINGS.localWhisperPrompt).toBe(DEFAULT_WHISPER_INITIAL_PROMPT);
    expect(DEFAULT_WHISPER_INITIAL_PROMPT).toMatch(/français/);
    expect(DEFAULT_WHISPER_INITIAL_PROMPT.length).toBeLessThan(2000);
  });

  it('replaces the former Chinese default left unedited', () => {
    const settings = new SettingsManager();
    settings.set('localWhisperPrompt', LEGACY_WHISPER_INITIAL_PROMPTS[0]);
    normalize(settings);
    expect(settings.get('localWhisperPrompt')).toBe(DEFAULT_WHISPER_INITIAL_PROMPT);
  });

  it('keeps a hint the user wrote', () => {
    const settings = new SettingsManager();
    settings.set('localWhisperPrompt', 'carte, potion, HUD');
    normalize(settings);
    expect(settings.get('localWhisperPrompt')).toBe('carte, potion, HUD');
  });
});
