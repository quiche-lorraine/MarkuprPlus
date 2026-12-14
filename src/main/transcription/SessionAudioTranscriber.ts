/**
 * Transcribes the recorded audio of a saved session with an engine chosen in
 * the workspace: a downloaded local Whisper model, or a transcription
 * provider from providers.json.
 */

import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { isLocalWhisperModel, type RetranscriptionEngine } from '../../shared/types';
import type { SessionAudioFile, SessionTranscript } from '../output/SessionRetranscriber';
import {
  getProviderConfigStore,
  type ProviderConfigStore,
  type ProviderSecretStorage,
} from '../providers';
import { getSettingsManager } from '../settings';
import { transcribeWithProvider, type ProviderAudio, type ProviderSegment } from './cloudTranscription';
import { resolveTranscriptionProvider } from './TranscriptionRecoveryService';
import { resolveWhisperRunModelPath } from './whisperModelPreference';
import { whisperService } from './WhisperService';

export interface SessionAudioTranscriberDependencies {
  store: Pick<ProviderConfigStore, 'getState'>;
  secrets: ProviderSecretStorage;
  getLanguage(): string | undefined;
  env?: NodeJS.ProcessEnv;
  readAudio(path: string): Promise<Buffer>;
  whisperModelPath(model: string): string;
  transcribeWithWhisper(path: string, modelPath: string): Promise<Array<{ text: string; startTime: number }>>;
  transcribeWithProvider(
    ...args: Parameters<typeof transcribeWithProvider>
  ): Promise<ProviderSegment[]>;
}

/** Validates an engine sent by the renderer. */
export function isRetranscriptionEngine(value: unknown): value is RetranscriptionEngine {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const engine = value as Record<string, unknown>;
  if (engine.kind === 'whisper') return isLocalWhisperModel(engine.model);
  if (engine.kind === 'provider') {
    const modelOk = engine.model === undefined
      || (typeof engine.model === 'string' && engine.model.trim().length > 0 && engine.model.length <= 200);
    return typeof engine.providerId === 'string' && engine.providerId.length > 0 && engine.providerId.length <= 128
      && modelOk;
  }
  return false;
}

function defaultDependencies(): SessionAudioTranscriberDependencies {
  const settings = getSettingsManager();
  return {
    store: getProviderConfigStore(),
    secrets: settings,
    getLanguage: () => settings.get('language'),
    readAudio: (path) => readFile(path),
    whisperModelPath: (model) => resolveWhisperRunModelPath(model),
    transcribeWithWhisper: (path, modelPath) => whisperService.transcribeFile(path, undefined, { modelPath }),
    transcribeWithProvider,
  };
}

/** Transcribes one session's audio file with the chosen engine. */
export async function transcribeSessionAudio(
  engine: RetranscriptionEngine,
  audio: SessionAudioFile,
  deps: SessionAudioTranscriberDependencies = defaultDependencies(),
): Promise<SessionTranscript> {
  if (engine.kind === 'whisper') {
    const modelPath = deps.whisperModelPath(engine.model);
    const results = await deps.transcribeWithWhisper(audio.path, modelPath);
    return {
      engine: `Local Whisper (${engine.model})`,
      segments: results.map((result) => ({ text: result.text, startSec: result.startTime })),
    };
  }

  const resolution = await resolveTranscriptionProvider({
    getChain: () => [{ provider: engine.providerId, ...(engine.model ? { model: engine.model } : {}) }],
    getLanguage: deps.getLanguage,
    store: deps.store,
    secrets: deps.secrets,
    env: deps.env,
  });
  if (!resolution) {
    throw new Error('choose a Whisper model or a provider');
  }
  if (resolution.error) {
    throw new Error(`${resolution.error.providerName}: ${resolution.error.message}`);
  }
  const { provider, apiKey, language } = resolution.selected;
  const providerAudio: ProviderAudio = {
    buffer: await deps.readAudio(audio.path),
    mimeType: audio.mimeType,
    fileName: basename(audio.path),
    durationMs: audio.durationMs,
  };
  let segments: ProviderSegment[];
  try {
    segments = await deps.transcribeWithProvider(provider, apiKey, providerAudio, { language });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${provider.name}: ${message}`);
  }
  return {
    engine: `${provider.name} (${provider.model})`,
    segments: segments.map((segment) => ({ text: segment.text, startSec: segment.start })),
  };
}
