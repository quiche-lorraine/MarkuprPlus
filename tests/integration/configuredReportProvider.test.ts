/**
 * A report generated end to end by a report provider from providers.json,
 * against a real local HTTP server that answers like OpenRouter, an
 * OpenAI-compatible server or Eden AI. The CLI providers stay registered.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Session } from '../../src/main/SessionController';
import {
  ConfiguredReportProvider,
  reportChatCompletionsUrl,
} from '../../src/main/ai/providers/ConfiguredReportProvider';
import { createDefaultAnalysisProviderRegistry } from '../../src/main/ai/providers/AnalysisProviderRegistry';
import { processSession } from '../../src/main/ai/AIPipelineManager';
import type { ProviderSecretStorage } from '../../src/main/providers';
import type { ISettingsManager } from '../../src/main/settings/SettingsManager';
import type { ProviderEntryConfig, ReportProviderConfig } from '../../src/shared/providerConfig';

interface ReceivedRequest {
  url?: string;
  authorization?: string;
  apiKey?: string;
  anthropicVersion?: string;
  body: Record<string, unknown>;
}

const analysis = {
  summary: 'The jump input is ignored on the first level.',
  items: [{
    title: 'Jump does nothing',
    category: 'Bug',
    priority: 'High',
    quote: 'The jump button does nothing',
    screenshotIndices: [],
    actionItem: 'Bind the jump action on the first level.',
    area: 'Controls',
  }],
  themes: ['controls'],
  positiveNotes: [],
  metadata: { totalItems: 1, criticalCount: 0, highCount: 1 },
};

const session: Session = {
  id: 'configured-report-session',
  startTime: 1_700_000_000_000,
  endTime: 1_700_000_005_000,
  state: 'complete',
  sourceId: 'screen:0:0',
  feedbackItems: [],
  transcriptBuffer: [{
    text: 'The jump button does nothing',
    isFinal: true,
    confidence: 0.95,
    timestamp: 1_700_000_001,
    tier: 'whisper',
  }],
  screenshotBuffer: [],
  metadata: { sourceName: 'Platformer', startTime: 1_700_000_000_000 },
};

let server: http.Server;
let origin: string;
let received: ReceivedRequest[];
let respond: (req: ReceivedRequest, res: http.ServerResponse) => void;

function answerWith(content: unknown) {
  return (_req: ReceivedRequest, res: http.ServerResponse) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
  };
}

beforeEach(async () => {
  received = [];
  respond = answerWith(JSON.stringify(analysis));
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const request: ReceivedRequest = {
        url: req.url,
        authorization: req.headers.authorization,
        apiKey: req.headers['x-api-key'] as string | undefined,
        anthropicVersion: req.headers['anthropic-version'] as string | undefined,
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>,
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

function openRouter(): ReportProviderConfig {
  return {
    id: 'openrouter',
    name: 'OpenRouter',
    type: 'openai-compatible',
    baseUrl: `${origin}/api/v1`,
    model: 'anthropic/claude-sonnet-5',
    apiKey: { keychain: 'openrouter' },
  };
}

/** OpenRouter as declared in providers.json. */
function declaredOpenRouter(): ProviderEntryConfig {
  const { model, ...rest } = openRouter();
  return { ...rest, models: [{ id: model, capabilities: ['report'] }] };
}

function edenAi(): ReportProviderConfig {
  return {
    id: 'eden',
    name: 'Eden AI',
    type: 'eden-ai',
    baseUrl: `${origin}/v2`,
    model: 'openai/gpt-4o',
    apiKey: { env: 'EDENAI_API_KEY' },
  };
}

describe('report providers from the provider file', () => {
  it('builds the chat completions URL of each provider type', () => {
    expect(reportChatCompletionsUrl({ ...openRouter(), baseUrl: 'https://openrouter.ai/api/v1/' }))
      .toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(reportChatCompletionsUrl({ ...edenAi(), baseUrl: 'https://api.edenai.run/v2' }))
      .toBe('https://api.edenai.run/v3/chat/completions');
  });

  it('generates a report with an OpenAI-compatible provider configured by URL, key and model', async () => {
    const provider = new ConfiguredReportProvider(openRouter(), {
      secrets: secrets({ 'provider:openrouter': 'sk-or-test' }),
    });

    await expect(provider.discover()).resolves.toMatchObject({
      id: 'report:openrouter',
      name: 'OpenRouter',
      ready: true,
      models: [{ id: 'anthropic/claude-sonnet-5' }],
    });
    const result = await provider.analyze(session);

    expect(received).toHaveLength(1);
    expect(received[0].url).toBe('/api/v1/chat/completions');
    expect(received[0].authorization).toBe('Bearer sk-or-test');
    expect(received[0].body.model).toBe('anthropic/claude-sonnet-5');
    expect(received[0].body.response_format).toMatchObject({ type: 'json_schema' });
    const messages = received[0].body.messages as Array<{ role: string; content: string }>;
    expect(messages[1].content).toContain('The jump button does nothing');
    expect(result.summary).toBe(analysis.summary);
    expect(result.items[0].title).toBe('Jump does nothing');
  });

  it('generates a report with Eden AI on its v3 chat completions endpoint', async () => {
    respond = answerWith([{ type: 'text', text: '```json\n' + JSON.stringify(analysis) + '\n```' }]);
    const provider = new ConfiguredReportProvider(edenAi(), {
      secrets: secrets({}),
      env: { EDENAI_API_KEY: 'eden-test-key' },
    });

    const result = await provider.analyze(session);

    expect(received[0].url).toBe('/v3/chat/completions');
    expect(received[0].authorization).toBe('Bearer eden-test-key');
    expect(received[0].body.model).toBe('openai/gpt-4o');
    expect(result.items).toHaveLength(1);
  });

  it('generates a report with an Anthropic provider through the Messages API', async () => {
    respond = (_request, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-test',
        content: [{ type: 'text', text: JSON.stringify(analysis) }],
        stop_reason: 'end_turn', stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 10 },
      }));
    };
    const provider = new ConfiguredReportProvider({
      id: 'anthropic', name: 'Anthropic', type: 'anthropic', baseUrl: origin,
      model: 'claude-test', apiKey: { keychain: 'anthropic' },
    }, { secrets: secrets({ 'provider:anthropic': 'sk-ant-test' }) });

    expect(reportChatCompletionsUrl({ ...openRouter(), type: 'anthropic', baseUrl: 'https://api.anthropic.com/' }))
      .toBe('https://api.anthropic.com/v1/messages');
    const result = await provider.analyze(session);
    expect(received[0].url).toBe('/v1/messages');
    expect(received[0].apiKey).toBe('sk-ant-test');
    expect(received[0].authorization).toBeUndefined();
    expect(received[0].body.model).toBe('claude-test');
    expect(result.items[0].title).toBe('Jump does nothing');

    await provider.ping();
    expect(received[1]).toMatchObject({ url: '/v1/messages', apiKey: 'sk-ant-test', anthropicVersion: '2023-06-01' });
    expect(received[1].body.stream).toBeUndefined();

    respond = answerWith('not the Messages API');
    await expect(provider.ping()).rejects.toThrow('did not answer like the Anthropic Messages API');
    respond = (_request, res) => { res.writeHead(500); res.end('{}'); };
    await expect(provider.analyze(session)).rejects.toThrow('Anthropic did not return a report.');
  });

  it('retries without structured output when the server refuses it', async () => {
    respond = (request, res) => {
      if (request.body.response_format) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'response_format is not supported' }));
        return;
      }
      answerWith(JSON.stringify(analysis))(request, res);
    };
    const provider = new ConfiguredReportProvider(openRouter(), {
      secrets: secrets({ 'provider:openrouter': 'sk-or-test' }),
    });

    await expect(provider.analyze(session)).resolves.toMatchObject({ summary: analysis.summary });
    expect(received).toHaveLength(2);
    expect(received[1].body.response_format).toBeUndefined();
    const prompt = (received[1].body.messages as Array<{ content: string }>)[1].content;
    expect(prompt).toContain('JSON Schema');
  });

  it('reports a refused key without the error body', async () => {
    respond = (_request, res) => {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Invalid key sk-or-test' } }));
    };
    const provider = new ConfiguredReportProvider(openRouter(), {
      secrets: secrets({ 'provider:openrouter': 'sk-or-test' }),
    });

    const error = await provider.analyze(session).catch((caught: Error) => caught);
    expect((error as Error).message).toBe('OpenRouter: the API key was refused (HTTP 401).');
    expect((error as Error).message).not.toContain('sk-or-test');
  });

  it('is not ready without its key and does not call the server', async () => {
    const provider = new ConfiguredReportProvider(openRouter(), { secrets: secrets({}) });

    await expect(provider.discover()).resolves.toMatchObject({
      ready: false,
      diagnostic: 'No API key: no key is saved under "openrouter".',
    });
    await expect(provider.analyze(session)).rejects.toThrow('No API key');
    expect(received).toHaveLength(0);
  });

  it('runs through the report pipeline next to the CLI providers', async () => {
    const values: Record<string, unknown> = {
      analysisProvider: 'report:openrouter',
      analysisModelsByProvider: {},
    };
    const settingsManager = {
      get: (key: string) => values[key],
      getApiKey: async (service: string) => (service === 'provider:openrouter' ? 'sk-or-test' : null),
      setApiKey: async () => undefined,
      deleteApiKey: async () => undefined,
      hasApiKey: async (service: string) => service === 'provider:openrouter',
    } as unknown as ISettingsManager;
    const createRegistry = (manager: ISettingsManager) =>
      createDefaultAnalysisProviderRegistry(manager, [declaredOpenRouter()]);

    const registry = createRegistry(settingsManager);
    for (const cli of ['claude-cli', 'codex-cli', 'github-copilot-cli', 'opencode-cli'] as const) {
      expect(registry.get(cli).connection).toBe('cli');
    }

    const { pipelineOutput, document } = await processSession(session, {
      settingsManager,
      dependencies: { createProviderRegistry: createRegistry },
    });

    expect(pipelineOutput.aiEnhanced).toBe(true);
    expect(pipelineOutput.actualProvider).toBe('report:openrouter');
    expect(pipelineOutput.actualModel).toBe('anthropic/claude-sonnet-5');
    expect(pipelineOutput.providerLabel).toBe('OpenRouter');
    expect(document.content).toContain('Jump does nothing');
  });

  it('falls back to the local rules report when the provider is not in the file any more', async () => {
    const values: Record<string, unknown> = { analysisProvider: 'report:gone', analysisModelsByProvider: {} };
    const settingsManager = { get: (key: string) => values[key] } as unknown as ISettingsManager;

    const { pipelineOutput } = await processSession(session, {
      settingsManager,
      dependencies: { createProviderRegistry: (manager) => createDefaultAnalysisProviderRegistry(manager, []) },
    });

    expect(pipelineOutput.aiEnhanced).toBe(false);
    expect(pipelineOutput.fallbackReason).toContain('not in providers.json');
    expect(received).toHaveLength(0);
  });
});
