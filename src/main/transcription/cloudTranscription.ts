/**
 * Transcription through a provider declared in providers.json.
 *
 * Two kinds of provider are supported:
 * - "openai-compatible": POST {baseUrl}/audio/transcriptions (OpenAI, Groq,
 *   OpenRouter, a local server...), multipart with the model and the file.
 * - "eden-ai": the file is uploaded to {baseUrl}/v3/upload, then transcribed
 *   by an asynchronous job on {baseUrl}/v3/universal-ai/async, polled until
 *   it finishes.
 */

import type { TranscriptionProviderConfig } from '../../shared/providerConfig';

export interface ProviderAudio {
  buffer: Buffer;
  mimeType: string;
  /** File name sent with the upload, extension included. */
  fileName: string;
  durationMs: number;
}

/** A transcribed span, in seconds from the start of the audio. */
export interface ProviderSegment {
  text: string;
  start: number;
  end: number;
}

export interface ProviderTranscriptionOptions {
  /** Language tag ("fr", "en"...), or undefined to let the provider detect it. */
  language?: string;
  fetchImpl?: typeof fetch;
  /** Overall budget for one transcription, polling included. */
  timeoutMs?: number;
  /** Delay between two polls of an Eden AI job. */
  pollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export class ProviderTranscriptionError extends Error {
  constructor(message: string, readonly retryable: boolean) {
    super(message);
    this.name = 'ProviderTranscriptionError';
  }
}

const EDEN_AI_STT_PREFIX = 'audio/speech_to_text_async/';
const DEFAULT_POLL_INTERVAL_MS = 3_000;
/** Eden AI jobs can stay queued for minutes even for short audio. */
const EDEN_AI_MIN_TIMEOUT_MS = 10 * 60_000;

/** The timeout used for one transcription of audio lasting durationMs. */
export function providerTimeoutMs(provider: TranscriptionProviderConfig, durationMs: number): number {
  const scaled = Math.round(durationMs * 2);
  if (provider.type === 'eden-ai') {
    return Math.max(EDEN_AI_MIN_TIMEOUT_MS, scaled);
  }
  return Math.min(10 * 60_000, Math.max(60_000, scaled));
}

export async function transcribeWithProvider(
  provider: TranscriptionProviderConfig,
  apiKey: string | null,
  audio: ProviderAudio,
  options: ProviderTranscriptionOptions = {},
): Promise<ProviderSegment[]> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? providerTimeoutMs(provider, audio.durationMs);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const deadline = Date.now() + timeoutMs;
  try {
    if (provider.type === 'eden-ai') {
      return await transcribeWithEdenAi(provider, apiKey, audio, {
        ...options,
        fetchImpl,
        signal: controller.signal,
        deadline,
      });
    }
    return await transcribeWithOpenAiCompatible(provider, apiKey, audio, {
      ...options,
      fetchImpl,
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof ProviderTranscriptionError) throw error;
    if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
      throw new ProviderTranscriptionError(
        `no answer within ${Math.round(timeoutMs / 1000)} s`,
        false,
      );
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new ProviderTranscriptionError(`could not reach ${hostOf(provider.baseUrl)} (${message})`, true);
  } finally {
    clearTimeout(timer);
  }
}

// =============================================================================
// OpenAI-compatible
// =============================================================================

interface RequestContext extends ProviderTranscriptionOptions {
  fetchImpl: typeof fetch;
  signal: AbortSignal;
}

async function transcribeWithOpenAiCompatible(
  provider: TranscriptionProviderConfig,
  apiKey: string | null,
  audio: ProviderAudio,
  context: RequestContext,
): Promise<ProviderSegment[]> {
  const url = `${trimSlash(provider.baseUrl)}/audio/transcriptions`;
  const send = (responseFormat: 'verbose_json' | 'json') => {
    const form = new FormData();
    form.append('model', provider.model);
    form.append('response_format', responseFormat);
    form.append('temperature', '0');
    if (context.language) form.append('language', context.language);
    form.append('file', new Blob([new Uint8Array(audio.buffer)], { type: audio.mimeType }), audio.fileName);
    return context.fetchImpl(url, {
      method: 'POST',
      headers: authHeaders(apiKey),
      body: form,
      signal: context.signal,
    });
  };

  let response = await send('verbose_json');
  if ((response.status === 400 || response.status === 422)
    && (await mentionsResponseFormat(response))) {
    // Some compatible servers only know the plain "json" format.
    response = await send('json');
  }
  if (!response.ok) {
    throw httpError(provider, response.status);
  }

  const payload = (await response.json().catch(() => null)) as {
    text?: unknown;
    segments?: Array<{ text?: unknown; start?: unknown; end?: unknown }>;
  } | null;
  if (!payload || typeof payload !== 'object') {
    throw new ProviderTranscriptionError('the answer is not JSON', false);
  }

  const segments: ProviderSegment[] = [];
  if (Array.isArray(payload.segments)) {
    for (const segment of payload.segments) {
      const text = typeof segment.text === 'string' ? segment.text.trim() : '';
      if (!text) continue;
      const start = finiteSeconds(segment.start) ?? 0;
      const end = finiteSeconds(segment.end) ?? start;
      segments.push({ text, start, end: Math.max(start, end) });
    }
  }
  if (segments.length === 0 && typeof payload.text === 'string' && payload.text.trim()) {
    segments.push({ text: payload.text.trim(), start: 0, end: audio.durationMs / 1000 });
  }
  return segments;
}

// =============================================================================
// Eden AI
// =============================================================================

interface EdenAiContext extends RequestContext {
  deadline: number;
}

interface EdenAiJob {
  status?: unknown;
  public_id?: unknown;
  error?: unknown;
  output?: {
    text?: unknown;
    diarization?: { entries?: Array<{ segment?: unknown; start_time?: unknown; end_time?: unknown }> };
  } | null;
}

/** "deepgram" becomes "audio/speech_to_text_async/deepgram"; a full name is kept. */
export function edenAiModelName(model: string): string {
  return model.includes('/') ? model : `${EDEN_AI_STT_PREFIX}${model}`;
}

async function transcribeWithEdenAi(
  provider: TranscriptionProviderConfig,
  apiKey: string | null,
  audio: ProviderAudio,
  context: EdenAiContext,
): Promise<ProviderSegment[]> {
  const base = edenAiBase(provider.baseUrl);
  const sleep = context.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const pollInterval = context.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;

  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(audio.buffer)], { type: audio.mimeType }), audio.fileName);
  const upload = await context.fetchImpl(`${base}/v3/upload`, {
    method: 'POST',
    headers: authHeaders(apiKey),
    body: form,
    signal: context.signal,
  });
  if (!upload.ok) {
    throw httpError(provider, upload.status, 'upload');
  }
  const uploaded = (await upload.json().catch(() => null)) as { file_id?: unknown } | null;
  if (!uploaded || typeof uploaded.file_id !== 'string' || !uploaded.file_id) {
    throw new ProviderTranscriptionError('the upload answer has no file_id', false);
  }

  const input: Record<string, string> = { file: uploaded.file_id };
  if (context.language) input.language = context.language;
  const submitted = await context.fetchImpl(`${base}/v3/universal-ai/async`, {
    method: 'POST',
    headers: { ...authHeaders(apiKey), 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: edenAiModelName(provider.model), input }),
    signal: context.signal,
  });
  if (submitted.status !== 200 && submitted.status !== 202) {
    throw httpError(provider, submitted.status);
  }
  let job = (await submitted.json().catch(() => null)) as EdenAiJob | null;

  while (job && job.status === 'processing') {
    const publicId = typeof job.public_id === 'string' ? job.public_id : '';
    if (!publicId) {
      throw new ProviderTranscriptionError('the job has no public_id to follow', false);
    }
    if (Date.now() + pollInterval > context.deadline) {
      throw new ProviderTranscriptionError(`the job ${publicId} did not finish in time`, false);
    }
    await sleep(pollInterval);
    const polled = await context.fetchImpl(`${base}/v3/universal-ai/async/${encodeURIComponent(publicId)}`, {
      method: 'GET',
      headers: authHeaders(apiKey),
      signal: context.signal,
    });
    if (polled.status !== 200 && polled.status !== 202) {
      throw httpError(provider, polled.status);
    }
    job = (await polled.json().catch(() => null)) as EdenAiJob | null;
  }

  if (!job || typeof job !== 'object') {
    throw new ProviderTranscriptionError('the answer is not JSON', false);
  }
  if (job.status === 'fail') {
    throw new ProviderTranscriptionError(`the job failed: ${(errorText(job.error) ?? 'no reason given').slice(0, 200)}`, false);
  }
  if (job.status !== 'success') {
    throw new ProviderTranscriptionError(`unexpected job status "${String(job.status)}"`, false);
  }

  const text = typeof job.output?.text === 'string' ? job.output.text.trim() : '';
  const words = (job.output?.diarization?.entries ?? [])
    .map((entry) => ({
      word: typeof entry.segment === 'string' ? entry.segment.trim() : '',
      start: finiteSeconds(entry.start_time),
      end: finiteSeconds(entry.end_time),
    }))
    .filter((entry): entry is { word: string; start: number; end: number } =>
      entry.word.length > 0 && entry.start !== undefined && entry.end !== undefined);

  if (words.length > 0) {
    return groupWords(words);
  }
  return text ? [{ text, start: 0, end: audio.durationMs / 1000 }] : [];
}

/**
 * Eden AI times words, not sentences: join them into segments at a pause of
 * more than 0.8 s, at the end of a sentence, or after 15 s.
 */
export function groupWords(words: Array<{ word: string; start: number; end: number }>): ProviderSegment[] {
  const segments: ProviderSegment[] = [];
  let current: ProviderSegment | null = null;
  for (const { word, start, end } of words) {
    if (current && (start - current.end > 0.8 || end - current.start > 15)) {
      segments.push(current);
      current = null;
    }
    if (!current) {
      current = { text: word, start, end };
    } else {
      current.text = `${current.text} ${word}`;
      current.end = Math.max(current.end, end);
    }
    if (/[.!?]$/.test(word)) {
      segments.push(current);
      current = null;
    }
  }
  if (current) segments.push(current);
  return segments;
}

// =============================================================================
// Helpers
// =============================================================================

function authHeaders(apiKey: string | null): Record<string, string> {
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

/** The Eden AI root: a version suffix such as "/v2" or "/v3" is dropped, the v3 paths are added per call. */
export function edenAiBase(baseUrl: string): string {
  return trimSlash(baseUrl).replace(/\/v\d+$/, '');
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function finiteSeconds(value: unknown): number | undefined {
  const number = typeof value === 'string' ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) ? Math.max(0, number) : undefined;
}

function errorText(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.message === 'string' && record.message.trim()) return record.message.trim();
  }
  return undefined;
}

/**
 * Error bodies are never logged or shown: they can echo part of the key or
 * the request. This only checks whether the server rejected the format.
 */
async function mentionsResponseFormat(response: Response): Promise<boolean> {
  const body = await response.clone().text().catch(() => '');
  return /response_format|verbose_json/i.test(body);
}

function httpError(
  provider: TranscriptionProviderConfig,
  status: number,
  step?: string,
): ProviderTranscriptionError {
  let reason: string;
  if (status === 401 || status === 403) reason = `the API key was refused (HTTP ${status})`;
  else if (status === 404) reason = `${hostOf(provider.baseUrl)} does not know this endpoint or model (HTTP 404)`;
  else if (status === 429) reason = 'rate limit or quota reached (HTTP 429)';
  else reason = `${step ? `${step} refused` : 'request refused'} (HTTP ${status})`;
  return new ProviderTranscriptionError(reason, status === 429 || status >= 500);
}
