/**
 * The "Test connection" button of Settings > Providers, against a real local
 * HTTP server that answers like OpenRouter (OpenAI-compatible) and Eden AI.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { silentWav, testProviderConnection } from '../../src/main/providers/providerConnectionTest';
import type { ProviderSecretStorage } from '../../src/main/providers';

interface ReceivedRequest {
  method?: string;
  url?: string;
  authorization?: string;
  contentType?: string;
  body: Buffer;
}

let server: http.Server;
let origin: string;
let received: ReceivedRequest[];
let respond: (req: ReceivedRequest, res: http.ServerResponse) => void;

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

beforeEach(async () => {
  received = [];
  respond = (_req, res) => json(res, 500, {});
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const request: ReceivedRequest = {
        method: req.method,
        url: req.url,
        authorization: req.headers.authorization,
        contentType: req.headers['content-type'],
        body: Buffer.concat(chunks),
      };
      received.push(request);
      respond(request, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function secrets(keys: Record<string, string>): ProviderSecretStorage {
  return {
    getApiKey: async (service) => keys[service] ?? null,
    setApiKey: async () => undefined,
    deleteApiKey: async () => undefined,
    hasApiKey: async (service) => service in keys,
  };
}

describe('silentWav', () => {
  it('is a valid one-second 16 kHz mono PCM WAV file', () => {
    const wav = silentWav();
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.toString('ascii', 8, 12)).toBe('WAVE');
    expect(wav.readUInt32LE(24)).toBe(16_000);
    expect(wav.readUInt32LE(40)).toBe(32_000);
    expect(wav.length).toBe(44 + 32_000);
  });
});

describe('testProviderConnection', () => {
  it('transcribes a second of silence with an OpenAI-compatible provider', async () => {
    respond = (_req, res) => json(res, 200, { text: '', segments: [] });

    const result = await testProviderConnection('transcription', {
      id: 'openrouter-stt',
      name: 'OpenRouter',
      type: 'openai-compatible',
      baseUrl: `${origin}/api/v1`,
      models: [{ id: 'openai/whisper-1', capabilities: ['transcription'] }],
      apiKey: { keychain: 'openrouter' },
    }, { secrets: secrets({ 'provider:openrouter': 'sk-or-test' }) });

    expect(result.ok).toBe(true);
    expect(result.message).toContain('OpenRouter transcribed a test clip with openai/whisper-1');
    expect(received).toHaveLength(1);
    expect(received[0].method).toBe('POST');
    expect(received[0].url).toBe('/api/v1/audio/transcriptions');
    expect(received[0].authorization).toBe('Bearer sk-or-test');
    expect(received[0].contentType).toMatch(/^multipart\/form-data/);
    const body = received[0].body.toString('latin1');
    expect(body).toContain('openai/whisper-1');
    expect(body).toContain('qa-assistant-test.wav');
    expect(body).toContain('RIFF');
  });

  it('runs an Eden AI transcription job to the end', async () => {
    respond = (req, res) => {
      if (req.url === '/v3/upload') return json(res, 200, { file_id: 'file-1' });
      if (req.url === '/v3/universal-ai/async') return json(res, 202, { status: 'processing', public_id: 'job-1' });
      return json(res, 200, { status: 'success', output: { text: '' } });
    };

    const result = await testProviderConnection('transcription', {
      id: 'eden',
      name: 'Eden AI',
      type: 'eden-ai',
      baseUrl: origin,
      models: [{ id: 'deepgram', capabilities: ['transcription'] }],
      apiKey: { env: 'EDENAI_API_KEY' },
    }, {
      secrets: secrets({}),
      env: { EDENAI_API_KEY: 'eden-test' },
      pollIntervalMs: 1,
    });

    expect(result).toMatchObject({ ok: true });
    expect(received.map((request) => `${request.method} ${request.url}`)).toEqual([
      'POST /v3/upload',
      'POST /v3/universal-ai/async',
      'GET /v3/universal-ai/async/job-1',
    ]);
    expect(received.every((request) => request.authorization === 'Bearer eden-test')).toBe(true);
  });

  it('sends a one-word chat message to a report provider', async () => {
    respond = (_req, res) => json(res, 200, { choices: [{ message: { content: 'OK' } }] });

    const result = await testProviderConnection('report', {
      id: 'openrouter',
      name: 'OpenRouter',
      type: 'openai-compatible',
      baseUrl: `${origin}/api/v1`,
      models: [{ id: 'openai/gpt-4o-mini', capabilities: ['report'] }],
      apiKey: { keychain: 'openrouter' },
    }, { secrets: secrets({ 'provider:openrouter': 'sk-or-test' }) });

    expect(result.ok).toBe(true);
    expect(result.message).toContain('OpenRouter answered with openai/gpt-4o-mini');
    expect(received).toHaveLength(1);
    expect(received[0].url).toBe('/api/v1/chat/completions');
    expect(received[0].authorization).toBe('Bearer sk-or-test');
    const body = JSON.parse(received[0].body.toString('utf8')) as Record<string, unknown>;
    expect(body).toMatchObject({ model: 'openai/gpt-4o-mini', max_tokens: 5, stream: false });
  });

  it('tests an Eden AI report provider on its chat completions endpoint', async () => {
    respond = (_req, res) => json(res, 200, { choices: [{ message: { content: 'OK' } }] });

    const result = await testProviderConnection('report', {
      id: 'eden',
      name: 'Eden AI',
      type: 'eden-ai',
      baseUrl: `${origin}/v2`,
      models: [{ id: 'openai/gpt-4o', capabilities: ['report'] }],
      apiKey: { env: 'EDENAI_API_KEY' },
    }, { secrets: secrets({}), env: { EDENAI_API_KEY: 'eden-test' } });

    expect(result.ok).toBe(true);
    expect(received[0].url).toBe('/v3/chat/completions');
  });

  it('reports a refused key without the body the provider sent back', async () => {
    respond = (_req, res) => json(res, 401, { error: 'invalid key sk-or-test' });

    const result = await testProviderConnection('report', {
      id: 'openrouter',
      name: 'OpenRouter',
      type: 'openai-compatible',
      baseUrl: `${origin}/api/v1`,
      models: [{ id: 'openai/gpt-4o-mini', capabilities: ['report'] }],
      apiKey: { keychain: 'openrouter' },
    }, { secrets: secrets({ 'provider:openrouter': 'sk-or-test' }) });

    expect(result).toEqual({ ok: false, message: 'OpenRouter: the API key was refused (HTTP 401).' });
    expect(result.message).not.toContain('sk-or-test');
  });

  it('says the key is missing without calling the provider', async () => {
    const result = await testProviderConnection('transcription', {
      id: 'openrouter-stt',
      name: 'OpenRouter',
      type: 'openai-compatible',
      baseUrl: `${origin}/api/v1`,
      models: [{ id: 'openai/whisper-1', capabilities: ['transcription'] }],
      apiKey: { keychain: 'openrouter' },
    }, { secrets: secrets({}) });

    expect(result).toEqual({ ok: false, message: 'No API key: no key is saved under "openrouter".' });
    expect(received).toHaveLength(0);
  });

  it('refuses an entry the provider file would refuse, without calling it', async () => {
    const result = await testProviderConnection('report', {
      id: 'openrouter',
      name: 'OpenRouter',
      type: 'openai-compatible',
      baseUrl: `${origin}/api/v1`,
      models: [{ id: 'openai/gpt-4o-mini', capabilities: ['report'] }],
      apiKey: 'sk-or-in-clear',
    }, { secrets: secrets({}) });

    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/^apiKey: API keys are never stored in this file/);
    expect(received).toHaveLength(0);
  });

  it('refuses an unknown kind', async () => {
    expect(await testProviderConnection('video', {}, { secrets: secrets({}) }))
      .toEqual({ ok: false, message: 'Unknown provider kind.' });
  });
});
