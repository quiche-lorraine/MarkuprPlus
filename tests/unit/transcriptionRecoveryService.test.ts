import { describe, expect, it, vi } from 'vitest';
import {
  recoverTranscript,
  type RecoveryAudioData,
  type RecoveryAttempt,
  type SelectedTranscriptionProvider,
  type TranscriptionRecoveryDependencies,
} from '../../src/main/transcription/TranscriptionRecoveryService';
import type { TranscriptEvent } from '../../src/main/transcription/types';

const sessionStartSec = 1_786_663_895;

function encodedAudio(includePcm = true): RecoveryAudioData {
  return {
    capturedAudioAsset: {
      buffer: Buffer.from('encoded narration'),
      mimeType: 'audio/webm;codecs=opus',
      durationMs: 2_000,
    },
    capturedAudioBuffer: includePcm ? Buffer.alloc(16, 1) : null,
  };
}

function transcriptEvent(text: string): TranscriptEvent {
  return {
    text,
    isFinal: true,
    confidence: 0.9,
    timestamp: sessionStartSec,
    tier: 'whisper',
  };
}

const selectedProvider: SelectedTranscriptionProvider = {
  provider: {
    id: 'groq',
    name: 'Groq',
    type: 'openai-compatible',
    baseUrl: 'https://api.groq.example/openai/v1',
    model: 'whisper-large-v3',
    apiKey: { env: 'GROQ_API_KEY' },
  },
  apiKey: 'configured',
};

const withProvider = { resolveProvider: async () => ({ selected: selectedProvider }) };

function success(events: TranscriptEvent[]): RecoveryAttempt {
  return { events, outcome: 'success' };
}

function dependencies(
  overrides: Partial<TranscriptionRecoveryDependencies> = {}
): TranscriptionRecoveryDependencies {
  return {
    resolveProvider: async () => null,
    recoverWithProvider: async () => ({ events: [], outcome: 'provider-error' }),
    recoverWithWhisper: async () => ({ events: [], outcome: 'provider-error' }),
    isLocalModelAvailable: () => false,
    ...overrides,
  };
}

describe('recoverTranscript outcomes', () => {
  it('reports missing configuration when audio exists without a provider or local model', async () => {
    const result = await recoverTranscript(sessionStartSec, encodedAudio(), dependencies());

    expect(result.events).toEqual([]);
    expect(result.failure?.code).toBe('not-configured');
    expect(result.failure?.message).toContain('transcription provider');
    expect(result.failure?.message).toContain('local Whisper model');
  });

  it('reports unavailable audio separately from missing configuration', async () => {
    const result = await recoverTranscript(
      sessionStartSec,
      { capturedAudioAsset: null, capturedAudioBuffer: null },
      dependencies()
    );

    expect(result.events).toEqual([]);
    expect(result.failure?.code).toBe('audio-unavailable');
  });

  it('reports no speech separately from a provider failure', async () => {
    const result = await recoverTranscript(
      sessionStartSec,
      encodedAudio(false),
      dependencies({
        ...withProvider,
        recoverWithProvider: async () => ({ events: [], outcome: 'no-speech' }),
      })
    );

    expect(result.events).toEqual([]);
    expect(result.failure?.code).toBe('no-speech');
  });

  it('reports a provider failure when no local fallback is usable', async () => {
    const result = await recoverTranscript(
      sessionStartSec,
      encodedAudio(false),
      dependencies({
        ...withProvider,
        recoverWithProvider: async () => ({
          events: [],
          outcome: 'provider-error',
          error: 'no answer within 60 s',
        }),
      })
    );

    expect(result.events).toEqual([]);
    expect(result.failure).toEqual({
      code: 'provider-failed',
      message: 'Groq transcription failed: no answer within 60 s. No local Whisper model is downloaded to fall back on',
    });
    expect(result.providerFailure).toEqual({
      providerId: 'groq',
      providerName: 'Groq',
      message: 'no answer within 60 s',
    });
  });

  it('does not log or report a provider error response body', async () => {
    const responseBody = vi.fn(async () => 'sensitive provider response');
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: false,
      status: 401,
      text: responseBody,
    } as unknown as Response);
    const warnMock = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const result = await recoverTranscript(
        sessionStartSec,
        encodedAudio(false),
        {
          ...withProvider,
          isLocalModelAvailable: () => false,
        },
      );

      expect(result.failure).toEqual({
        code: 'provider-failed',
        message: 'Groq transcription failed: the API key was refused (HTTP 401). No local Whisper model is downloaded to fall back on',
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(String(fetchMock.mock.calls[0][0])).toBe('https://api.groq.example/openai/v1/audio/transcriptions');
      expect(responseBody).not.toHaveBeenCalled();
      expect(warnMock.mock.calls.flat().join(' ')).not.toContain('sensitive provider response');
      expect(JSON.stringify(result)).not.toContain('sensitive provider response');
    } finally {
      fetchMock.mockRestore();
      warnMock.mockRestore();
    }
  });

  it('reports a local Whisper runtime failure', async () => {
    const result = await recoverTranscript(
      sessionStartSec,
      encodedAudio(),
      dependencies({
        isLocalModelAvailable: () => true,
        recoverWithWhisper: async () => ({
          events: [],
          outcome: 'provider-error',
          error: 'model could not load',
        }),
      })
    );

    expect(result.events).toEqual([]);
    expect(result.failure).toEqual({
      code: 'whisper-failed',
      message: 'Local Whisper transcription failed: model could not load',
    });
  });

  it('uses local Whisper after the provider fails, and keeps the provider failure', async () => {
    const event = transcriptEvent('The save button overlaps the footer.');
    const result = await recoverTranscript(
      sessionStartSec,
      encodedAudio(),
      dependencies({
        ...withProvider,
        recoverWithProvider: async () => ({
          events: [],
          outcome: 'provider-error',
          error: 'request refused (HTTP 503)',
        }),
        isLocalModelAvailable: () => true,
        recoverWithWhisper: async () => success([event]),
      })
    );

    expect(result).toEqual({
      events: [event],
      source: { kind: 'local-whisper' },
      providerFailure: { providerId: 'groq', providerName: 'Groq', message: 'request refused (HTTP 503)' },
    });
  });

  it('falls back to local Whisper when the selected provider cannot be resolved', async () => {
    const event = transcriptEvent('The map is too dark.');
    const recoverWithProvider = vi.fn();
    const result = await recoverTranscript(
      sessionStartSec,
      encodedAudio(),
      dependencies({
        resolveProvider: async () => ({
          error: { providerId: 'eden', providerName: 'Eden AI', message: 'no API key: the environment variable EDEN_KEY is empty' },
        }),
        recoverWithProvider,
        isLocalModelAvailable: () => true,
        recoverWithWhisper: async () => success([event]),
      })
    );

    expect(recoverWithProvider).not.toHaveBeenCalled();
    expect(result.events).toEqual([event]);
    expect(result.providerFailure?.message).toContain('EDEN_KEY');
  });

  it('uses local Whisper only, without any provider, when local Whisper is selected', async () => {
    const event = transcriptEvent('Default path.');
    const recoverWithProvider = vi.fn();
    const result = await recoverTranscript(
      sessionStartSec,
      encodedAudio(),
      dependencies({
        recoverWithProvider,
        isLocalModelAvailable: () => true,
        recoverWithWhisper: async () => success([event]),
      })
    );

    expect(recoverWithProvider).not.toHaveBeenCalled();
    expect(result).toEqual({ events: [event], source: { kind: 'local-whisper' } });
  });

  it('uses local Whisper for recovery sessions longer than eight minutes', async () => {
    const event = transcriptEvent('The local model should continue processing this session.');
    const durationSeconds = 8 * 60 + 1;
    const audio = {
      capturedAudioAsset: null,
      capturedAudioBuffer: Buffer.alloc(16_000 * durationSeconds * 4),
    } satisfies RecoveryAudioData;
    let receivedSamples = 0;

    const result = await recoverTranscript(
      sessionStartSec,
      audio,
      dependencies({
        isLocalModelAvailable: () => true,
        recoverWithWhisper: async (samples) => {
          receivedSamples = samples.length;
          return success([event]);
        },
      }),
    );

    expect(receivedSamples).toBe(16_000 * durationSeconds);
    expect(result).toEqual({ events: [event], source: { kind: 'local-whisper' } });
  });

  it('returns provider events without a failure, and names the provider', async () => {
    const event = transcriptEvent('The navigation label is unclear.');
    const recoverWithWhisper = vi.fn();
    const result = await recoverTranscript(
      sessionStartSec,
      encodedAudio(),
      dependencies({
        ...withProvider,
        recoverWithProvider: async () => success([event]),
        isLocalModelAvailable: () => true,
        recoverWithWhisper,
      })
    );

    expect(recoverWithWhisper).not.toHaveBeenCalled();
    expect(result).toEqual({
      events: [event],
      source: { kind: 'provider', providerId: 'groq', providerName: 'Groq' },
    });
  });
});

describe('transcription service chain', () => {
  const eden: SelectedTranscriptionProvider = {
    provider: {
      id: 'eden',
      name: 'Eden AI',
      type: 'eden-ai',
      baseUrl: 'https://api.edenai.example',
      model: 'deepgram',
      apiKey: { env: 'EDEN_KEY' },
    },
    apiKey: 'configured',
  };

  it('tries the fallbacks in order and keeps the primary failure', async () => {
    const event = transcriptEvent('The boss never spawns.');
    const recoverWithProvider = vi.fn(async (selected: SelectedTranscriptionProvider) => (
      selected.provider.id === 'groq'
        ? { events: [], outcome: 'provider-error' as const, error: 'HTTP 503' }
        : success([event])
    ));
    const result = await recoverTranscript(
      sessionStartSec,
      encodedAudio(),
      dependencies({
        resolveProvider: undefined,
        resolveProviders: async () => [{ selected: selectedProvider }, { selected: eden }],
        recoverWithProvider,
        isLocalModelAvailable: () => true,
      }),
    );

    expect(recoverWithProvider).toHaveBeenCalledTimes(2);
    expect(result).toEqual({
      events: [event],
      source: { kind: 'provider', providerId: 'eden', providerName: 'Eden AI' },
      providerFailure: { providerId: 'groq', providerName: 'Groq', message: 'HTTP 503' },
    });
  });

  it('uses the providers listed after local Whisper when Whisper fails', async () => {
    const event = transcriptEvent('Checkpoint lost on reload.');
    const recoverWithProvider = vi.fn(async () => success([event]));
    const result = await recoverTranscript(
      sessionStartSec,
      encodedAudio(),
      dependencies({
        resolveProvider: undefined,
        resolveProviders: async () => [],
        resolveProvidersAfterWhisper: async () => [{ selected: eden }],
        recoverWithProvider,
        isLocalModelAvailable: () => true,
        recoverWithWhisper: async () => ({ events: [], outcome: 'provider-error', error: 'model crashed' }),
      }),
    );

    expect(recoverWithProvider).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      events: [event],
      source: { kind: 'provider', providerId: 'eden', providerName: 'Eden AI' },
    });
  });

  it('does not call the providers after Whisper when Whisper heard no speech', async () => {
    const resolveProvidersAfterWhisper = vi.fn(async () => [{ selected: eden }]);
    const recoverWithProvider = vi.fn();
    const result = await recoverTranscript(
      sessionStartSec,
      encodedAudio(),
      dependencies({
        resolveProvider: undefined,
        resolveProviders: async () => [],
        resolveProvidersAfterWhisper,
        recoverWithProvider,
        isLocalModelAvailable: () => true,
        recoverWithWhisper: async () => ({ events: [], outcome: 'no-speech' }),
      }),
    );

    expect(resolveProvidersAfterWhisper).not.toHaveBeenCalled();
    expect(recoverWithProvider).not.toHaveBeenCalled();
    expect(result.failure?.code).toBe('no-speech');
  });
});
