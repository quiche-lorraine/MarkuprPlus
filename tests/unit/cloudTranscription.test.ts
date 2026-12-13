import { describe, expect, it, vi } from 'vitest';
import {
  edenAiBase,
  edenAiModelName,
  groupWords,
  ProviderTranscriptionError,
  transcribeWithProvider,
  type ProviderAudio,
} from '../../src/main/transcription/cloudTranscription';
import type { TranscriptionProviderConfig } from '../../src/shared/providerConfig';

const audio: ProviderAudio = {
  buffer: Buffer.from('narration'),
  mimeType: 'audio/webm',
  fileName: 'session-audio.webm',
  durationMs: 12_000,
};

const compatible: TranscriptionProviderConfig = {
  id: 'groq',
  name: 'Groq',
  type: 'openai-compatible',
  baseUrl: 'https://api.groq.example/openai/v1/',
  model: 'whisper-large-v3',
  apiKey: { env: 'GROQ_API_KEY' },
};

const eden: TranscriptionProviderConfig = {
  id: 'eden',
  name: 'Eden AI',
  type: 'eden-ai',
  baseUrl: 'https://api.edenai.run',
  model: 'deepgram',
  apiKey: { keychain: 'eden' },
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('OpenAI-compatible transcription', () => {
  it('posts the model, file and language, and reads verbose_json segments', async () => {
    const fetchImpl = vi.fn(async () => json(200, {
      text: 'ignored',
      segments: [
        { text: ' The menu lags. ', start: 1.2, end: 3.4 },
        { text: '', start: 4, end: 5 },
        { text: 'Score is wrong.', start: 6, end: 8 },
      ],
    }));

    const segments = await transcribeWithProvider(compatible, 'secret', audio, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      language: 'fr',
    });

    expect(segments).toEqual([
      { text: 'The menu lags.', start: 1.2, end: 3.4 },
      { text: 'Score is wrong.', start: 6, end: 8 },
    ]);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.groq.example/openai/v1/audio/transcriptions');
    expect(init.headers).toEqual({ Authorization: 'Bearer secret' });
    const form = init.body as FormData;
    expect(form.get('model')).toBe('whisper-large-v3');
    expect(form.get('response_format')).toBe('verbose_json');
    expect(form.get('language')).toBe('fr');
    expect((form.get('file') as File).name).toBe('session-audio.webm');
  });

  it('sends no Authorization header for a provider without a key', async () => {
    const fetchImpl = vi.fn(async () => json(200, { text: 'Hello' }));
    const segments = await transcribeWithProvider({ ...compatible, apiKey: undefined }, null, audio, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(segments).toEqual([{ text: 'Hello', start: 0, end: 12 }]);
    const init = (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.headers).toEqual({});
  });

  it('retries with the plain json format when verbose_json is refused', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(json(400, { error: { message: 'response_format verbose_json is not supported' } }))
      .mockResolvedValueOnce(json(200, { text: 'Plain text.' }));

    const segments = await transcribeWithProvider(compatible, 'secret', audio, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(segments).toEqual([{ text: 'Plain text.', start: 0, end: 12 }]);
    const second = (fetchImpl.mock.calls[1] as unknown as [string, RequestInit])[1].body as FormData;
    expect(second.get('response_format')).toBe('json');
  });

  it('reports a refused key by status only, without the error body', async () => {
    const fetchImpl = vi.fn(async () => json(401, { error: { message: 'Incorrect API key sk-abc123' } }));

    const error = await transcribeWithProvider(compatible, 'secret', audio, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    }).catch((caught) => caught);

    expect(error).toBeInstanceOf(ProviderTranscriptionError);
    expect(error.message).toBe('the API key was refused (HTTP 401)');
    expect(error.message).not.toContain('sk-abc123');
    expect(error.retryable).toBe(false);
  });

  it('marks server errors as retryable', async () => {
    const fetchImpl = vi.fn(async () => json(503, {}));
    const error = await transcribeWithProvider(compatible, 'secret', audio, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    }).catch((caught) => caught);

    expect(error.message).toBe('request refused (HTTP 503)');
    expect(error.retryable).toBe(true);
  });

  it('gives up after the timeout', async () => {
    const fetchImpl = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => {
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      });
    }));

    const error = await transcribeWithProvider(compatible, 'secret', audio, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      timeoutMs: 20,
    }).catch((caught) => caught);

    expect(error).toBeInstanceOf(ProviderTranscriptionError);
    expect(error.message).toBe('no answer within 0 s');
  });
});

describe('Eden AI transcription', () => {
  it('uploads the file, submits the job, polls it and groups the timed words', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(json(200, { file_id: 'file-1' }))
      .mockResolvedValueOnce(json(202, { status: 'processing', public_id: 'job 1' }))
      .mockResolvedValueOnce(json(200, { status: 'processing', public_id: 'job 1' }))
      .mockResolvedValueOnce(json(200, {
        status: 'success',
        output: {
          text: 'The door is stuck. Try again',
          diarization: {
            total_speakers: 1,
            entries: [
              { segment: 'The', start_time: '0.10', end_time: '0.30', speaker: 1 },
              { segment: 'door', start_time: '0.30', end_time: '0.60', speaker: 1 },
              { segment: 'is', start_time: '0.60', end_time: '0.70', speaker: 1 },
              { segment: 'stuck.', start_time: '0.70', end_time: '1.10', speaker: 1 },
              { segment: 'Try', start_time: '4.00', end_time: '4.20', speaker: 1 },
              { segment: 'again', start_time: '4.20', end_time: '4.60', speaker: 1 },
            ],
          },
        },
      }));
    const sleep = vi.fn(async () => undefined);

    const segments = await transcribeWithProvider(eden, 'eden-key', audio, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      language: 'en',
      sleep,
      pollIntervalMs: 1,
    });

    expect(segments).toEqual([
      { text: 'The door is stuck.', start: 0.1, end: 1.1 },
      { text: 'Try again', start: 4, end: 4.6 },
    ]);
    const calls = fetchImpl.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(calls.map(([url, init]) => `${init.method} ${url}`)).toEqual([
      'POST https://api.edenai.run/v3/upload',
      'POST https://api.edenai.run/v3/universal-ai/async',
      'GET https://api.edenai.run/v3/universal-ai/async/job%201',
      'GET https://api.edenai.run/v3/universal-ai/async/job%201',
    ]);
    expect(JSON.parse(String(calls[1][1].body))).toEqual({
      model: 'audio/speech_to_text_async/deepgram',
      input: { file: 'file-1', language: 'en' },
    });
    for (const [, init] of calls) {
      expect((init.headers as Record<string, string>).Authorization).toBe('Bearer eden-key');
    }
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('uses the text over the whole audio when the provider gives no timed words', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(json(200, { file_id: 'file-1' }))
      .mockResolvedValueOnce(json(202, { status: 'success', output: { text: 'Only text.' } }));

    const segments = await transcribeWithProvider(eden, 'eden-key', audio, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(segments).toEqual([{ text: 'Only text.', start: 0, end: 12 }]);
  });

  it('reports a failed job with its reason', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(json(200, { file_id: 'file-1' }))
      .mockResolvedValueOnce(json(202, { status: 'fail', error: { message: 'Audio too short' } }));

    await expect(transcribeWithProvider(eden, 'eden-key', audio, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })).rejects.toThrow('the job failed: Audio too short');
  });

  it('reports a refused upload', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(json(422, { detail: 'bad file' }));

    await expect(transcribeWithProvider(eden, 'eden-key', audio, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })).rejects.toThrow('upload refused (HTTP 422)');
  });

  it('stops polling a job that outlives the budget', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(json(200, { file_id: 'file-1' }))
      .mockResolvedValue(json(202, { status: 'processing', public_id: 'slow' }));

    await expect(transcribeWithProvider(eden, 'eden-key', audio, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      timeoutMs: 1_000,
      pollIntervalMs: 5_000,
      sleep: async () => undefined,
    })).rejects.toThrow('the job slow did not finish in time');
  });

  it('expands a short model name and keeps a full one', () => {
    expect(edenAiModelName('openai')).toBe('audio/speech_to_text_async/openai');
    expect(edenAiModelName('audio/speech_to_text_async/google')).toBe('audio/speech_to_text_async/google');
  });

  it('drops a version suffix from the Eden AI base URL', () => {
    expect(edenAiBase('https://api.edenai.run')).toBe('https://api.edenai.run');
    expect(edenAiBase('https://api.edenai.run/v2/')).toBe('https://api.edenai.run');
    expect(edenAiBase('https://api.edenai.run/v3')).toBe('https://api.edenai.run');
    expect(edenAiBase('https://gateway.example/eden')).toBe('https://gateway.example/eden');
  });

  it('splits words on long pauses and long spans', () => {
    const words = Array.from({ length: 40 }, (_, index) => ({
      word: `w${index}`,
      start: index * 0.5,
      end: index * 0.5 + 0.4,
    }));
    const segments = groupWords(words);

    expect(segments.length).toBeGreaterThan(1);
    for (const segment of segments) {
      expect(segment.end - segment.start).toBeLessThanOrEqual(15);
    }
  });
});
