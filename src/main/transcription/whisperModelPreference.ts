/**
 * Choice of the local Whisper model: the default one from settings, and the
 * model a single run may use instead.
 */

import { isLocalWhisperModel } from '../../shared/types';
import { modelDownloadManager } from './ModelDownloadManager';
import { whisperService } from './WhisperService';

type ModelPaths = Pick<typeof modelDownloadManager, 'getModelPath' | 'isModelDownloaded'>;

/**
 * Path of the model chosen in settings, or null for automatic selection
 * ('auto', or a value that is not a known model).
 */
export function resolvePreferredWhisperModelPath(
  setting: unknown,
  models: ModelPaths = modelDownloadManager,
): string | null {
  return isLocalWhisperModel(setting) ? models.getModelPath(setting) : null;
}

/** Make the model chosen in settings the default for every transcription. */
export function applyLocalWhisperModelSetting(setting: unknown): void {
  whisperService.setPreferredModelPath(resolvePreferredWhisperModelPath(setting));
}

/**
 * Path of a downloaded model a single run uses instead of the default one.
 * Throws when the model is unknown or not downloaded.
 */
export function resolveWhisperRunModelPath(
  model: unknown,
  models: ModelPaths = modelDownloadManager,
): string {
  if (!isLocalWhisperModel(model)) {
    throw new Error('Unknown Whisper model');
  }
  if (!models.isModelDownloaded(model)) {
    throw new Error(`The Whisper model "${model}" is not downloaded`);
  }
  return models.getModelPath(model);
}
