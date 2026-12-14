/**
 * "Test connection" for a provider of the provider file.
 *
 * The test takes the same path as real use, with the smallest real request:
 * - a transcription provider transcribes one second of silence;
 * - a report provider answers a one-word chat message.
 * It checks the address, the key and the model together. The request can cost
 * the provider a fraction of a cent. Error bodies are never read, since a
 * provider can repeat the key in them.
 */

import {
  endpointOf,
  modelsFor,
  providerSchema,
  type ProviderConnectionTestResult,
  type ProviderKind,
  type ReportProviderConfig,
  type TranscriptionProviderConfig,
} from '../../shared/providerConfig';
import { ConfiguredReportProvider } from '../ai/providers/ConfiguredReportProvider';
import { transcribeWithProvider } from '../transcription/cloudTranscription';
import { resolveApiKeyReference, type ProviderSecretStorage } from './providerSecrets';

export interface ProviderConnectionTestDeps {
  secrets: ProviderSecretStorage;
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
  /** Overall budget of the test. */
  timeoutMs?: number;
  /** Delay between two polls of an Eden AI transcription job. */
  pollIntervalMs?: number;
}

const OPENAI_COMPATIBLE_TIMEOUT_MS = 60_000;
/** Eden AI transcription jobs are queued, even for one second of audio. */
const EDEN_AI_TRANSCRIPTION_TIMEOUT_MS = 3 * 60_000;

/** One second of 16 kHz mono 16-bit PCM silence, as a WAV file. */
export function silentWav(durationMs = 1_000, sampleRate = 16_000): Buffer {
  const samples = Math.round((sampleRate * durationMs) / 1000);
  const dataBytes = samples * 2;
  const buffer = Buffer.alloc(44 + dataBytes);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataBytes, 40);
  return buffer;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'the provider';
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function missingKey(
  config: TranscriptionProviderConfig | ReportProviderConfig,
  deps: ProviderConnectionTestDeps,
): Promise<string | null> {
  const reference = config.apiKey;
  if (!reference) return null;
  let key: string | null = null;
  try {
    key = await resolveApiKeyReference(reference, deps.secrets, deps.env);
  } catch {
    key = null;
  }
  if (key) return null;
  return 'env' in reference
    ? `No API key: the environment variable ${reference.env} is empty.`
    : `No API key: no key is saved under "${reference.keychain}".`;
}

async function testTranscription(
  config: TranscriptionProviderConfig,
  deps: ProviderConnectionTestDeps,
): Promise<ProviderConnectionTestResult> {
  const missing = await missingKey(config, deps);
  if (missing) return { ok: false, message: missing };
  const apiKey = config.apiKey
    ? await resolveApiKeyReference(config.apiKey, deps.secrets, deps.env)
    : null;
  const started = Date.now();
  try {
    await transcribeWithProvider(
      config,
      apiKey,
      { buffer: silentWav(), mimeType: 'audio/wav', fileName: 'qa-assistant-test.wav', durationMs: 1_000 },
      {
        fetchImpl: deps.fetchFn,
        timeoutMs: deps.timeoutMs
          ?? (config.type === 'eden-ai' ? EDEN_AI_TRANSCRIPTION_TIMEOUT_MS : OPENAI_COMPATIBLE_TIMEOUT_MS),
        pollIntervalMs: deps.pollIntervalMs,
      },
    );
  } catch (error) {
    return { ok: false, message: `${config.name}: ${errorMessage(error)}.` };
  }
  return {
    ok: true,
    message: `${config.name} transcribed a test clip with ${config.model} on ${hostOf(config.baseUrl)} `
      + `(${((Date.now() - started) / 1000).toFixed(1)} s).`,
  };
}

async function testReport(
  config: ReportProviderConfig,
  deps: ProviderConnectionTestDeps,
): Promise<ProviderConnectionTestResult> {
  const missing = await missingKey(config, deps);
  if (missing) return { ok: false, message: missing };
  const provider = new ConfiguredReportProvider(config, {
    secrets: deps.secrets,
    env: deps.env,
    fetchFn: deps.fetchFn,
    timeoutMs: deps.timeoutMs ?? OPENAI_COMPATIBLE_TIMEOUT_MS,
  });
  const started = Date.now();
  try {
    await provider.ping();
  } catch (error) {
    return { ok: false, message: errorMessage(error) };
  }
  return {
    ok: true,
    message: `${config.name} answered with ${config.model} on ${hostOf(config.baseUrl)} `
      + `(${((Date.now() - started) / 1000).toFixed(1)} s).`,
  };
}

/**
 * Tests one model of a provider as written in a form, saved or not, for a
 * service. The entry is checked against the file format first, so the test
 * never sends a request the file would refuse. Without a model, the first
 * model able to do the service is tested.
 */
export async function testProviderConnection(
  kind: unknown,
  entry: unknown,
  deps: ProviderConnectionTestDeps,
  modelId?: unknown,
): Promise<ProviderConnectionTestResult> {
  if (kind !== 'transcription' && kind !== 'report') {
    return { ok: false, message: 'Unknown provider kind.' };
  }
  const service: ProviderKind = kind;
  const parsed = providerSchema.safeParse(entry);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path.join('.') || 'provider';
    return { ok: false, message: `${field}: ${issue?.message ?? 'invalid value'}` };
  }
  const models = modelsFor(parsed.data, service);
  const model = typeof modelId === 'string' && modelId
    ? models.find((candidate) => candidate.id === modelId)
    : models[0];
  if (!model) {
    return {
      ok: false,
      message: typeof modelId === 'string' && modelId
        ? `The model "${modelId}" of ${parsed.data.name} is not marked for ${service}.`
        : `${parsed.data.name} has no model marked for ${service}.`,
    };
  }
  const endpoint = endpointOf(parsed.data, model.id);
  return service === 'transcription'
    ? testTranscription(endpoint, deps)
    : testReport(endpoint, deps);
}
