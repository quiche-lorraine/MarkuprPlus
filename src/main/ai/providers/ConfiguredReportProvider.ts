/**
 * A report provider described in providers.json.
 *
 * Both provider types speak the OpenAI chat completions API:
 * - "openai-compatible": POST {baseUrl}/chat/completions (OpenAI, OpenRouter,
 *   Groq, Mistral, LM Studio or any server with that API);
 * - "eden-ai": POST {root}/v3/chat/completions, where model names are
 *   "provider/model" (for example "openai/gpt-4o").
 * The "anthropic" type goes through ClaudeAnalyzer (the Messages API, with the
 * session's screenshots).
 *
 * The JSON schema of the result is sent as a structured-output request and is
 * also written in the prompt, so a server that refuses structured output still
 * gets the expected shape on the second try. Error bodies are never read into
 * logs or messages: they can repeat the API key.
 */
import {
  configuredReportProviderRef,
  type AnalysisConnection,
  type AnalysisProviderStatus,
  type ConfiguredReportProviderRef,
} from '../../../shared/types';
import {
  endpointOf,
  modelsFor,
  type ProviderEntryConfig,
  type ReportProviderConfig,
} from '../../../shared/providerConfig';
import type { Session } from '../../SessionController';
import { ClaudeAnalyzer } from '../ClaudeAnalyzer';
import { resolveApiKeyReference, type ProviderSecretStorage } from '../../providers/providerSecrets';
import { edenAiBase } from '../../transcription/cloudTranscription';
import {
  ANALYSIS_JSON_SCHEMA,
  analysisSystemPrompt,
  buildTranscriptText,
  parseAnalysisResult,
} from '../analysisContract';
import type { AIAnalysisResult } from '../types';
import type { AnalysisProviderAdapter } from './types';

const DEFAULT_TIMEOUT_MS = 3 * 60_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export class ConfiguredReportProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfiguredReportProviderError';
  }
}

export interface ConfiguredReportProviderDependencies {
  secrets: ProviderSecretStorage;
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  /** For the "anthropic" type; returns null when the analysis failed. */
  createClaudeAnalyzer?: (apiKey: string, model: string, baseUrl: string) => {
    analyze(session: Session): Promise<AIAnalysisResult | null>;
  };
}

const ANTHROPIC_VERSION = '2023-06-01';

export function reportChatCompletionsUrl(config: ReportProviderConfig): string {
  if (config.type === 'anthropic') {
    return `${config.baseUrl.replace(/\/+$/, '')}/v1/messages`;
  }
  if (config.type === 'eden-ai') {
    return `${edenAiBase(config.baseUrl)}/v3/chat/completions`;
  }
  return `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'the provider';
  }
}

function connectionOf(baseUrl: string): AnalysisConnection {
  try {
    return LOCAL_HOSTS.has(new URL(baseUrl).hostname) ? 'local' : 'cloud';
  } catch {
    return 'cloud';
  }
}

function buildUserPrompt(session: Session): string {
  return `## Session

Application: ${session.metadata?.sourceName || 'Application'}

## Transcript

${buildTranscriptText(session)}

Screenshots are not supplied: refer to them only through the transcript.

## Output

Return one JSON object that matches this JSON Schema, with no other text:

${JSON.stringify(ANALYSIS_JSON_SCHEMA)}`;
}

/** The text of the first choice; some servers return content as a list of parts. */
function messageText(payload: unknown): string | null {
  const content = (payload as {
    choices?: Array<{ message?: { content?: unknown } }>;
  })?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const text = content
      .map((part) => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string'
        ? (part as { text: string }).text
        : ''))
      .join('');
    return text || null;
  }
  return null;
}

export class ConfiguredReportProvider implements AnalysisProviderAdapter {
  readonly id: ConfiguredReportProviderRef;
  readonly name: string;
  readonly connection: AnalysisConnection;

  private readonly models: { id: string; name: string }[];

  /**
   * One model of a provider (config.model), or a provider of providers.json
   * with all of its report models: analyze() then takes the model it is given,
   * or the first one.
   */
  constructor(
    private readonly config: ReportProviderConfig,
    private readonly dependencies: ConfiguredReportProviderDependencies,
    models?: { id: string; name?: string }[],
  ) {
    this.id = configuredReportProviderRef(config.id);
    this.name = config.name;
    this.connection = connectionOf(config.baseUrl);
    this.models = (models?.length ? models : [{ id: config.model }])
      .map((model) => ({ id: model.id, name: model.name || model.id }));
  }

  /** The adapter of a provider of providers.json, with its report models. */
  static fromProvider(
    provider: ProviderEntryConfig,
    dependencies: ConfiguredReportProviderDependencies,
  ): ConfiguredReportProvider {
    const models = modelsFor(provider, 'report');
    return new ConfiguredReportProvider(endpointOf(provider, models[0].id), dependencies, models);
  }

  private modelFor(modelId?: string): string {
    const wanted = modelId?.trim();
    if (!wanted) return this.models[0].id;
    if (!this.models.some((model) => model.id === wanted)) {
      throw new ConfiguredReportProviderError(`${this.name} has no report model "${wanted}" in providers.json.`);
    }
    return wanted;
  }

  /** Checks the configuration and the key; it makes no network call. */
  async discover(): Promise<AnalysisProviderStatus> {
    const base: AnalysisProviderStatus = {
      id: this.id,
      name: this.name,
      connection: this.connection,
      endpoint: this.config.baseUrl,
      installed: true,
      ready: true,
      authenticated: true,
      models: this.models.map((model) => ({ id: model.id, name: model.name, source: 'preset' as const })),
    };
    const missing = await this.missingKeyReason();
    if (missing) {
      return { ...base, ready: false, authenticated: false, diagnostic: `No API key: ${missing}.` };
    }
    return base;
  }

  async analyze(session: Session, modelId?: string): Promise<AIAnalysisResult> {
    const model = this.modelFor(modelId);
    if (buildTranscriptText(session) === '[No transcript available]') {
      throw new ConfiguredReportProviderError('The session has no transcript to analyze.');
    }
    const apiKey = await this.apiKey();
    if (this.config.apiKey && !apiKey) {
      throw new ConfiguredReportProviderError(`No API key: ${await this.missingKeyReason()}.`);
    }
    if (this.config.type === 'anthropic') return this.analyzeWithClaude(session, model, apiKey);

    const body = {
      model,
      temperature: 0.2,
      stream: false,
      messages: [
        { role: 'system', content: analysisSystemPrompt(session) },
        { role: 'user', content: buildUserPrompt(session) },
      ],
    };
    const structured = {
      ...body,
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'markuprx_analysis', strict: true, schema: ANALYSIS_JSON_SCHEMA },
      },
    };

    let response = await this.post(structured, apiKey);
    if (response.status === 400 || response.status === 422) {
      // The server or model may not support structured output: the schema is in the prompt.
      await response.body?.cancel().catch(() => undefined);
      response = await this.post(body, apiKey);
    }
    const payload = await this.readJson(response);
    const text = messageText(payload);
    if (!text) {
      throw new ConfiguredReportProviderError(`${this.name} returned no report text.`);
    }
    try {
      return parseAnalysisResult(text);
    } catch {
      throw new ConfiguredReportProviderError(`${this.name} did not return the expected JSON report.`);
    }
  }

  private async analyzeWithClaude(session: Session, model: string, apiKey: string | null): Promise<AIAnalysisResult> {
    if (!apiKey) throw new ConfiguredReportProviderError(`${this.name} needs an API key.`);
    const create = this.dependencies.createClaudeAnalyzer
      ?? ((key: string, id: string, baseUrl: string) => new ClaudeAnalyzer(key, { model: id }, baseUrl));
    const result = await create(apiKey, model, this.config.baseUrl).analyze(session);
    // ClaudeAnalyzer logs the cause and returns null.
    if (!result) throw new ConfiguredReportProviderError(`${this.name} did not return a report.`);
    return result;
  }

  /** The smallest real request: checks the address, the key and the model. */
  async ping(): Promise<void> {
    const apiKey = await this.apiKey();
    if (this.config.apiKey && !apiKey) {
      throw new ConfiguredReportProviderError(`No API key: ${await this.missingKeyReason()}.`);
    }
    const anthropic = this.config.type === 'anthropic';
    const response = await this.post({
      model: this.config.model,
      ...(anthropic ? {} : { stream: false }),
      max_tokens: 5,
      messages: [{ role: 'user', content: 'Reply with the word OK.' }],
    }, apiKey);
    const payload = await this.readJson(response);
    if (anthropic) {
      if (!Array.isArray((payload as { content?: unknown })?.content)) {
        throw new ConfiguredReportProviderError(`${this.name} did not answer like the Anthropic Messages API.`);
      }
      return;
    }
    if (!Array.isArray((payload as { choices?: unknown })?.choices)) {
      throw new ConfiguredReportProviderError(`${this.name} did not answer like a chat completions API.`);
    }
  }

  private async apiKey(): Promise<string | null> {
    if (!this.config.apiKey) return null;
    try {
      return await resolveApiKeyReference(
        this.config.apiKey,
        this.dependencies.secrets,
        this.dependencies.env,
      );
    } catch (error) {
      console.warn(`[ConfiguredReportProvider] Could not read the API key of ${this.name}:`, error);
      return null;
    }
  }

  private async missingKeyReason(): Promise<string | null> {
    const reference = this.config.apiKey;
    if (!reference || await this.apiKey()) return null;
    return 'env' in reference
      ? `the environment variable ${reference.env} is empty`
      : `no key is saved under "${reference.keychain}"`;
  }

  private async post(body: unknown, apiKey: string | null): Promise<Response> {
    const url = reportChatCompletionsUrl(this.config);
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (apiKey && this.config.type === 'anthropic') {
      headers['x-api-key'] = apiKey;
      headers['anthropic-version'] = ANTHROPIC_VERSION;
    } else if (apiKey) {
      headers.authorization = `Bearer ${apiKey}`;
    }
    const timeoutMs = this.dependencies.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    try {
      return await (this.dependencies.fetchFn ?? fetch)(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const name = (error as { name?: string })?.name;
      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new ConfiguredReportProviderError(
          `${this.name} did not answer within ${Math.round(timeoutMs / 1000)} s.`,
        );
      }
      throw new ConfiguredReportProviderError(`Could not reach ${hostOf(url)}.`);
    }
  }

  private async readJson(response: Response): Promise<unknown> {
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      const status = response.status;
      let reason: string;
      if (status === 401 || status === 403) reason = `the API key was refused (HTTP ${status})`;
      else if (status === 404) reason = `${hostOf(this.config.baseUrl)} does not know this endpoint or model (HTTP 404)`;
      else if (status === 429) reason = 'rate limit or quota reached (HTTP 429)';
      else reason = `request refused (HTTP ${status})`;
      throw new ConfiguredReportProviderError(`${this.name}: ${reason}.`);
    }
    const declared = Number(response.headers.get('content-length') || 0);
    if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
      await response.body?.cancel().catch(() => undefined);
      throw new ConfiguredReportProviderError(`${this.name} returned a response that is too large.`);
    }
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES) {
      throw new ConfiguredReportProviderError(`${this.name} returned a response that is too large.`);
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new ConfiguredReportProviderError(`${this.name} returned invalid JSON.`);
    }
  }
}

/** A provider-file entry that is selected but no longer in the file. */
export function missingConfiguredReportProviderStatus(
  ref: ConfiguredReportProviderRef,
  fileName: string,
): AnalysisProviderStatus {
  return {
    id: ref,
    name: ref.slice('report:'.length),
    connection: 'cloud',
    installed: false,
    ready: false,
    models: [],
    diagnostic: `This provider is no longer in ${fileName}.`,
  };
}
