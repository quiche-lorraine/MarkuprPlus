/**
 * A session transcribed by an OpenAI-compatible provider that is configured by
 * URL, key and model, end to end: the provider is resolved from the provider
 * file and the keychain, the narration is sent over real HTTP to a local
 * server, and the answer becomes transcript events.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  recoverTranscript,
  resolveTranscriptionProvider,
  type ProviderResolverSources,
} from '../../src/main/transcription/TranscriptionRecoveryService';
import type { ProviderSecretStorage } from '../../src/main/providers';
import type { ProviderConfigState, ProviderEntryConfig } from '../../src/shared/providerConfig';

interface ReceivedRequest {
  method?: string;
  url?: string;
  authorization?: string;
  contentType?: string;
  body: Buffer;
}

const sessionStartSec = 1_786_663_895;
const narration = Buffer.from('fake webm narration bytes');

let server: http.Server;
let baseUrl: string;
let received: ReceivedRequest[];
let respond: (res: http.ServerResponse) => void;

beforeEach(async () => {
  received = [];
  respond = (res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      text: 'The jump button does nothing. The menu overlaps the score.',
      segments: [
        { text: ' The jump button does nothing.', start: 0.4, end: 2.1 },
        { text: ' The menu overlaps the score.', start: 3.0, end: 4.6 },
      ],
    }));
  };
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      received.push({
        method: req.method,
        url: req.url,
        authorization: req.headers.authorization,
        contentType: req.headers['content-type'],
        body: Buffer.concat(chunks),
      });
      respond(res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function sources(provider: ProviderEntryConfig, keys: Record<string, string>): ProviderResolverSources {
  const state: ProviderConfigState = {
    path: '/tmp/providers.json',
    config: { version: 2, providers: [provider], services: {}, profiles: [] },
    issues: [],
  };
  const secrets: ProviderSecretStorage = {
    getApiKey: async (service) => keys[service] ?? null,
    setApiKey: async () => undefined,
    deleteApiKey: async () => undefined,
    hasApiKey: async (service) => service in keys,
  };
  return {
    getSelectedId: () => provider.id,
    getLanguage: () => 'fr',
    store: { getState: () => state },
    secrets,
    env: {},
  };
}

function localProvider(): ProviderEntryConfig {
  return {
    id: 'local-gateway',
    name: 'Local gateway',
    type: 'openai-compatible',
    baseUrl,
    apiKey: { keychain: 'gateway' },
    models: [{ id: 'whisper-large-v3-turbo', capabilities: ['transcription'] }],
  };
}

describe('transcription through a configured OpenAI-compatible provider', () => {
  it('sends the narration to the configured URL with the key and model, and returns timed events', async () => {
    let whisperCalls = 0;
    const result = await recoverTranscript(
      sessionStartSec,
      {
        capturedAudioAsset: { buffer: narration, mimeType: 'audio/webm;codecs=opus', durationMs: 5_000 },
        capturedAudioBuffer: Buffer.alloc(16, 1),
      },
      {
        resolveProvider: () => resolveTranscriptionProvider(
          sources(localProvider(), { 'provider:gateway': 'sk-local-test' }),
        ),
        recoverWithWhisper: async () => {
          whisperCalls += 1;
          return { events: [], outcome: 'failed', error: 'not expected' };
        },
        isLocalModelAvailable: () => true,
      },
    );

    expect(received).toHaveLength(1);
    const request = received[0];
    expect(request.method).toBe('POST');
    expect(request.url).toBe('/v1/audio/transcriptions');
    expect(request.authorization).toBe('Bearer sk-local-test');
    expect(request.contentType).toMatch(/^multipart\/form-data; boundary=/);
    const body = request.body.toString('latin1');
    expect(body).toContain('name="model"\r\n\r\nwhisper-large-v3-turbo');
    expect(body).toContain('name="language"\r\n\r\nfr');
    expect(body).toContain('name="response_format"\r\n\r\nverbose_json');
    expect(body).toContain('filename="session-audio.webm"');
    expect(request.body.includes(narration)).toBe(true);

    expect(whisperCalls).toBe(0);
    expect(result.failure).toBeUndefined();
    expect(result.providerFailure).toBeUndefined();
    expect(result.source).toEqual({ kind: 'provider', providerId: 'local-gateway', providerName: 'Local gateway' });
    expect(result.events.map((event) => event.text.trim())).toEqual([
      'The jump button does nothing.',
      'The menu overlaps the score.',
    ]);
    expect(result.events[0].timestamp).toBeCloseTo(sessionStartSec + 0.4, 3);
    expect(result.events[1].timestamp).toBeCloseTo(sessionStartSec + 3.0, 3);
  });

  it('keeps the recording and falls back to local Whisper when the provider refuses the key', async () => {
    respond = (res) => {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Incorrect API key provided: sk-local-test' } }));
    };
    const whisperEvent = {
      text: 'Local narration',
      isFinal: true,
      confidence: 0.8,
      timestamp: sessionStartSec,
      tier: 'whisper' as const,
    };

    const result = await recoverTranscript(
      sessionStartSec,
      {
        capturedAudioAsset: { buffer: narration, mimeType: 'audio/webm;codecs=opus', durationMs: 5_000 },
        capturedAudioBuffer: Buffer.alloc(16, 1),
      },
      {
        resolveProvider: () => resolveTranscriptionProvider(
          sources(localProvider(), { 'provider:gateway': 'sk-local-test' }),
        ),
        recoverWithWhisper: async () => ({ events: [whisperEvent], outcome: 'success' }),
        isLocalModelAvailable: () => true,
      },
    );

    expect(received).toHaveLength(1);
    expect(result.events).toEqual([whisperEvent]);
    expect(result.source).toEqual({ kind: 'local-whisper' });
    expect(result.providerFailure?.providerId).toBe('local-gateway');
    expect(result.providerFailure?.message).toContain('HTTP 401');
    expect(JSON.stringify(result)).not.toContain('sk-local-test');
  });

  it('reports a missing key without calling the provider', async () => {
    const resolution = await resolveTranscriptionProvider(sources(localProvider(), {}));
    expect(resolution).toEqual({
      error: {
        providerId: 'local-gateway',
        providerName: 'Local gateway',
        message: 'no API key: no key is saved under "gateway"',
      },
    });
    expect(received).toHaveLength(0);
  });
});
