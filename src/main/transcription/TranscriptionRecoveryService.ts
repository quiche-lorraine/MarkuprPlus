/**
 * TranscriptionRecoveryService
 *
 * Handles post-session transcription recovery when live transcription
 * produces no output. Tries the provider selected in the settings first
 * (from providers.json), then falls back to local Whisper. Extracted from SessionController for separation of concerns.
 */

import type { CapturedAudioAsset } from '../audio/AudioCapture';
import { extensionFromMimeType } from '../audio/audioUtils';
import { getSettingsManager } from '../settings';
import { whisperService } from './WhisperService';
import type { TranscriptEvent } from './types';
import type {
  TranscriptionFailure,
  TranscriptionProviderFailure,
  TranscriptionSource,
} from '../../shared/types';
import { LOCAL_WHISPER_PROVIDER_ID } from '../../shared/types';
import {
  PROVIDER_CONFIG_FILE_NAME,
  type TranscriptionProviderConfig,
} from '../../shared/providerConfig';
import {
  getProviderConfigStore,
  resolveApiKeyReference,
  type ProviderConfigStore,
  type ProviderSecretStorage,
} from '../providers';
import { ProviderTranscriptionError, transcribeWithProvider } from './cloudTranscription';
export type {
  TranscriptionFailure,
  TranscriptionFailureCode,
  TranscriptionProviderFailure,
  TranscriptionSource,
} from '../../shared/types';

// =============================================================================
// Configuration
// =============================================================================

const WHISPER_RECOVERY_CHUNK_SECONDS = 30;
// Match the maximum recording session duration. Recovery still processes the
// audio in 30-second chunks, so long sessions do not need one large Whisper
// invocation.
const MAX_POST_SESSION_LOCAL_RECOVERY_DURATION_SEC = 30 * 60;

// =============================================================================
// Types
// =============================================================================

/**
 * Audio data needed for recovery.
 * Provided by the SessionController from its audio capture service.
 */
export interface RecoveryAudioData {
  /** Encoded audio asset (webm/ogg/mp4). Sent to the selected provider. */
  capturedAudioAsset: CapturedAudioAsset | null;
  /** Raw PCM Float32 buffer. Used by local Whisper. */
  capturedAudioBuffer: Buffer | null;
}

export interface TranscriptRecoveryResult {
  events: TranscriptEvent[];
  failure?: TranscriptionFailure;
  /** Who produced the events, when there are any. */
  source?: TranscriptionSource;
  /** The selected provider failed; set even when local Whisper took over. */
  providerFailure?: TranscriptionProviderFailure;
}

export interface SelectedTranscriptionProvider {
  provider: TranscriptionProviderConfig;
  apiKey: string | null;
  language?: string;
}

export type ProviderResolution =
  | { selected: SelectedTranscriptionProvider; error?: undefined }
  | { error: TranscriptionProviderFailure; selected?: undefined };

export interface RecoveryAttempt {
  events: TranscriptEvent[];
  outcome: 'success' | 'no-speech' | 'provider-error';
  error?: string;
}

export interface TranscriptionRecoveryDependencies {
  /** The provider selected in the settings, or null for local Whisper. */
  resolveProvider(): Promise<ProviderResolution | null>;
  recoverWithProvider(
    selected: SelectedTranscriptionProvider,
    audioAsset: CapturedAudioAsset,
    sessionStartSec: number,
    maxAttempts: number,
  ): Promise<RecoveryAttempt>;
  recoverWithWhisper(
    audioSamples: Float32Array,
    sessionStartSec: number,
    maxAttempts: number,
  ): Promise<RecoveryAttempt>;
  isLocalModelAvailable(): boolean;
}

// =============================================================================
// Pure Helper Functions
// =============================================================================

/**
 * Normalize a transcript timestamp to epoch seconds.
 * Relative offsets (< 1 day) are rebased to session start.
 */
export function normalizeTranscriptTimestamp(timestamp: number, sessionStartSec: number): number {
  if (timestamp < 86_400) {
    return sessionStartSec + Math.max(0, timestamp);
  }
  if (timestamp < sessionStartSec - 60) {
    return sessionStartSec + Math.max(0, timestamp);
  }
  return timestamp;
}

export interface ProviderResolverSources {
  /** The transcriptionProvider setting. */
  getSelectedId(): string | undefined;
  /** The language setting ('auto' lets the provider detect it). */
  getLanguage(): string | undefined;
  store: Pick<ProviderConfigStore, 'getState'>;
  secrets: ProviderSecretStorage;
  env?: NodeJS.ProcessEnv;
}

/**
 * Find the provider the settings select and resolve its API key.
 * Returns null when local Whisper is selected.
 */
export async function resolveTranscriptionProvider(
  sources: ProviderResolverSources,
): Promise<ProviderResolution | null> {
  const selectedId = sources.getSelectedId();
  if (!selectedId || selectedId === LOCAL_WHISPER_PROVIDER_ID) {
    return null;
  }

  const state = sources.store.getState();
  const provider = state.config.transcriptionProviders.find((entry) => entry.id === selectedId);
  if (!provider) {
    return {
      error: {
        providerId: selectedId,
        providerName: selectedId,
        message: `the provider "${selectedId}" is not in ${PROVIDER_CONFIG_FILE_NAME}`,
      },
    };
  }

  let apiKey: string | null = null;
  if (provider.apiKey) {
    try {
      apiKey = await resolveApiKeyReference(provider.apiKey, sources.secrets, sources.env);
    } catch (error) {
      console.warn('[TranscriptionRecovery] Failed to read the provider API key:', error);
    }
    if (!apiKey) {
      const where = 'env' in provider.apiKey
        ? `the environment variable ${provider.apiKey.env} is empty`
        : `no key is saved under "${provider.apiKey.keychain}"`;
      return {
        error: { providerId: provider.id, providerName: provider.name, message: `no API key: ${where}` },
      };
    }
  }

  const language = sources.getLanguage();
  return {
    selected: {
      provider,
      apiKey,
      language: language && language !== 'auto' ? language : undefined,
    },
  };
}

/** The provider selected in this app's settings and provider file. */
function resolveSelectedProvider(): Promise<ProviderResolution | null> {
  const settings = getSettingsManager();
  return resolveTranscriptionProvider({
    getSelectedId: () => settings.get('transcriptionProvider'),
    getLanguage: () => settings.get('language'),
    store: getProviderConfigStore(),
    secrets: settings,
  });
}

// =============================================================================
// Recovery Strategies
// =============================================================================

/**
 * Recover transcript through the selected provider from an encoded audio asset.
 */
async function recoverWithProvider(
  selected: SelectedTranscriptionProvider,
  audioAsset: CapturedAudioAsset,
  sessionStartSec: number,
  maxAttempts: number,
): Promise<RecoveryAttempt> {
  const { provider } = selected;
  let lastError = 'request failed';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const segments = await transcribeWithProvider(provider, selected.apiKey, {
        buffer: audioAsset.buffer,
        mimeType: audioAsset.mimeType,
        fileName: `session-audio${extensionFromMimeType(audioAsset.mimeType)}`,
        durationMs: audioAsset.durationMs,
      }, { language: selected.language });

      const events: TranscriptEvent[] = segments.map((segment) => ({
        text: segment.text,
        isFinal: true,
        confidence: 0.9,
        timestamp: normalizeTranscriptTimestamp(sessionStartSec + segment.start, sessionStartSec),
        tier: 'whisper',
      }));

      if (events.length === 0) {
        console.warn(
          `[TranscriptionRecovery] ${provider.name} detected no speech (attempt ${attempt}/${maxAttempts}).`,
        );
        return { events: [], outcome: 'no-speech' };
      }

      console.log(
        `[TranscriptionRecovery] Recovered ${events.length} segments via ${provider.name} (attempt ${attempt}/${maxAttempts}).`,
      );
      return { events, outcome: 'success' };
    } catch (error) {
      const retryable = error instanceof ProviderTranscriptionError ? error.retryable : true;
      lastError = error instanceof Error ? error.message : String(error);
      console.warn(
        `[TranscriptionRecovery] ${provider.name} attempt ${attempt}/${maxAttempts} failed: ${lastError}`,
      );
      if (!retryable) break;
      if (attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
      }
    }
  }

  return { events: [], outcome: 'provider-error', error: lastError };
}

/**
 * Recover transcript via local Whisper from raw PCM audio samples.
 */
async function recoverWithWhisper(
  audioSamples: Float32Array,
  sessionStartSec: number,
  maxAttempts: number,
): Promise<RecoveryAttempt> {
  const sampleRate = 16000;
  const chunkSamples = sampleRate * WHISPER_RECOVERY_CHUNK_SECONDS;
  let lastError = 'local model failed after retries';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const recoveredSegments: Array<{
        text: string;
        startTime: number;
        endTime: number;
        confidence: number;
      }> = [];
      for (let offset = 0; offset < audioSamples.length; offset += chunkSamples) {
        const chunk = audioSamples.subarray(offset, Math.min(audioSamples.length, offset + chunkSamples));
        const chunkStartSec = sessionStartSec + offset / sampleRate;
        const chunkSegments = await whisperService.transcribeSamples(chunk, chunkStartSec);
        recoveredSegments.push(...chunkSegments);

        // Yield between chunks to keep the app responsive during longer sessions.
        if (offset + chunkSamples < audioSamples.length) {
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
      }

      const recoveredEvents: TranscriptEvent[] = recoveredSegments
        .map((segment) => ({
          text: segment.text,
          isFinal: true as const,
          confidence: segment.confidence,
          timestamp: normalizeTranscriptTimestamp(segment.startTime, sessionStartSec),
          tier: 'whisper' as const,
        }))
        .filter((segment) => segment.text.trim().length > 0);

      if (recoveredEvents.length === 0) {
        console.warn(
          `[TranscriptionRecovery] Whisper recovery attempt ${attempt}/${maxAttempts} detected no speech.`,
        );
        if (attempt < maxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
          continue;
        }
        return { events: [], outcome: 'no-speech' };
      }

      console.log(
        `[TranscriptionRecovery] Recovered ${recoveredEvents.length} segments via Whisper (attempt ${attempt}/${maxAttempts}).`,
      );
      return { events: recoveredEvents, outcome: 'success' };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      lastError = message.trim().slice(0, 180) || 'local model failed after retries';
      console.warn(
        `[TranscriptionRecovery] Whisper recovery attempt ${attempt}/${maxAttempts} failed: ${message}`,
      );

      if (attempt < maxAttempts) {
        const delayMs = 400 * attempt;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }

  return { events: [], outcome: 'provider-error', error: lastError };
}

// =============================================================================
// Main Recovery Orchestrator
// =============================================================================

/**
 * Run post-session transcription recovery.
 *
 * Attempts the selected provider first, then falls back to local Whisper.
 * Returns recovered transcript events, or an empty array if all strategies fail.
 *
 * @param sessionStartSec - Session start time in epoch seconds
 * @param audioData - Audio data from the capture service
 * @returns Recovered transcript events (may be empty)
 */
export async function recoverTranscript(
  sessionStartSec: number,
  audioData: RecoveryAudioData,
  dependencyOverrides: Partial<TranscriptionRecoveryDependencies> = {},
): Promise<TranscriptRecoveryResult> {
  const dependencies: TranscriptionRecoveryDependencies = {
    resolveProvider: resolveSelectedProvider,
    recoverWithProvider,
    recoverWithWhisper,
    isLocalModelAvailable: () => whisperService.isModelAvailable(),
    ...dependencyOverrides,
  };
  const hasEncodedAudio = Boolean(
    audioData.capturedAudioAsset && audioData.capturedAudioAsset.buffer.byteLength > 0
  );
  const hasPcmAudio = Boolean(
    audioData.capturedAudioBuffer && audioData.capturedAudioBuffer.byteLength > 0
  );

  if (!hasEncodedAudio && !hasPcmAudio) {
    return {
      events: [],
      failure: {
        code: 'audio-unavailable',
        message: 'No recorded narration audio was available for transcription.',
      },
    };
  }

  let providerAttempt: RecoveryAttempt | undefined;
  let providerFailure: TranscriptionProviderFailure | undefined;
  let localAttempt: RecoveryAttempt | undefined;

  let resolution: ProviderResolution | null = null;
  try {
    resolution = await dependencies.resolveProvider();
  } catch (error) {
    console.warn('[TranscriptionRecovery] Could not read the selected provider:', error);
  }

  if (resolution?.error) {
    providerFailure = resolution.error;
  } else if (resolution?.selected) {
    const { provider } = resolution.selected;
    if (hasEncodedAudio && audioData.capturedAudioAsset) {
      providerAttempt = await dependencies.recoverWithProvider(
        resolution.selected,
        audioData.capturedAudioAsset,
        sessionStartSec,
        2,
      );
      if (providerAttempt.events.length > 0) {
        return {
          events: providerAttempt.events,
          source: { kind: 'provider', providerId: provider.id, providerName: provider.name },
        };
      }
      if (providerAttempt.outcome === 'provider-error') {
        providerFailure = {
          providerId: provider.id,
          providerName: provider.name,
          message: providerAttempt.error || 'request failed',
        };
      }
    } else {
      providerFailure = {
        providerId: provider.id,
        providerName: provider.name,
        message: 'the captured audio format cannot be sent to a provider',
      };
    }
  }
  if (providerFailure) {
    console.warn(
      `[TranscriptionRecovery] ${providerFailure.providerName} failed (${providerFailure.message}); trying local Whisper.`,
    );
  }
  const withProviderFailure = <T extends TranscriptRecoveryResult>(result: T): T =>
    providerFailure ? { ...result, providerFailure } : result;

  // Fall back to local Whisper (raw PCM only)
  const localModelAvailable = dependencies.isLocalModelAvailable();
  if (hasPcmAudio && audioData.capturedAudioBuffer && localModelAvailable) {
    const audioSamples = new Float32Array(
      audioData.capturedAudioBuffer.buffer,
      audioData.capturedAudioBuffer.byteOffset,
      audioData.capturedAudioBuffer.byteLength / 4,
    );
    const audioDurationSec = audioSamples.length / 16000;
    if (audioDurationSec <= MAX_POST_SESSION_LOCAL_RECOVERY_DURATION_SEC) {
      localAttempt = await dependencies.recoverWithWhisper(audioSamples, sessionStartSec, 3);
      if (localAttempt.events.length > 0) {
        return withProviderFailure({ events: localAttempt.events, source: { kind: 'local-whisper' } });
      }
    } else {
      localAttempt = {
        events: [],
        outcome: 'provider-error',
        error: `session is too long for local recovery (${Math.round(audioDurationSec)}s)`,
      };
    }
  }

  if (localAttempt?.outcome === 'no-speech' || providerAttempt?.outcome === 'no-speech') {
    return withProviderFailure({
      events: [],
      failure: {
        code: 'no-speech',
        message: 'No speech was detected in the recorded narration.',
      },
    });
  }

  if (providerFailure) {
    return withProviderFailure({
      events: [],
      failure: {
        code: 'provider-failed',
        message: `${providerFailure.providerName} transcription failed: ${providerFailure.message}`
          + (localAttempt?.outcome === 'provider-error'
            ? `. Local Whisper also failed: ${localAttempt.error || 'local model failed'}`
            : localModelAvailable ? '' : '. No local Whisper model is downloaded to fall back on'),
      },
    });
  }

  if (localAttempt?.outcome === 'provider-error') {
    return {
      events: [],
      failure: {
        code: 'whisper-failed',
        message: `Local Whisper transcription failed: ${localAttempt.error || 'local model failed'}`,
      },
    };
  }

  if (!localModelAvailable) {
    return {
      events: [],
      failure: {
        code: 'not-configured',
        message: 'Download a local Whisper model or choose a transcription provider, then record again.',
      },
    };
  }

  return {
    events: [],
    failure: {
      code: 'whisper-failed',
      message: hasPcmAudio
        ? 'Local Whisper transcription could not process the recorded narration.'
        : 'Local Whisper transcription could not use the captured audio format.',
    },
  };
}
