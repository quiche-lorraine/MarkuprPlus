/** Safety-first orchestration for selectable report-analysis providers. */

import type { Session } from '../SessionController';
import type { MarkdownDocument } from '../output/FileManager';
import type { ISettingsManager } from '../settings/SettingsManager';
import type {
  AnalysisConnection,
  AnalysisProvider,
} from '../../shared/types';
import { isConfiguredReportProviderRef } from '../../shared/types';
import { serviceChain, type ModelRefConfig } from '../../shared/providerConfig';
import { analysisProviderOf } from '../providers/serviceSelection';
import { peekProviderConfigStore } from '../providers';
import { generateDocumentForFileManager } from '../output/sessionAdapter';
import {
  AnalysisProviderRegistry,
  createDefaultAnalysisProviderRegistry,
} from './providers/AnalysisProviderRegistry';
import { structuredMarkdownBuilder } from './StructuredMarkdownBuilder';
import type { AIPipelineFailedAttempt, AIPipelineOutput } from './types';

export interface PipelineDependencies {
  createProviderRegistry(settingsManager: ISettingsManager): AnalysisProviderRegistry;
  /** The models of the report service, primary first, then the fallbacks in order. */
  getReportChain(): ModelRefConfig[];
}

export interface PipelineProcessOptions {
  settingsManager: ISettingsManager;
  projectName?: string;
  screenshotDir?: string;
  hasRecording?: boolean;
  recordingFilename?: string;
  /**
   * Provider and model chosen for this run, instead of the ones in the
   * settings (used to write the report of a saved session again).
   */
  selection?: { provider: AnalysisProvider; modelId?: string | null };
  dependencies?: Partial<PipelineDependencies>;
}

/** The report chain of providers.json, once the app has loaded it. */
function defaultReportChain(): ModelRefConfig[] {
  const store = peekProviderConfigStore();
  return store ? serviceChain(store.getState().config, 'report') : [];
}

const DEFAULT_DEPENDENCIES: PipelineDependencies = {
  createProviderRegistry: createDefaultAnalysisProviderRegistry,
  getReportChain: defaultReportChain,
};

interface ReportAttempt {
  provider: AnalysisProvider;
  modelId: string | null;
}

/**
 * The providers to try, in order. A run with an explicit selection tries only
 * that one; otherwise the report service gives its primary model and fallbacks.
 * Local Rules ends the chain: it never fails.
 */
function reportAttempts(options: PipelineProcessOptions, chain: ModelRefConfig[]): ReportAttempt[] {
  const models: Partial<Record<string, string>> = options.settingsManager.get('analysisModelsByProvider') || {};
  const builtInModel = (provider: AnalysisProvider) =>
    isConfiguredReportProviderRef(provider) ? null : models[provider]?.trim() || null;
  if (options.selection) {
    const { provider } = options.selection;
    return [{ provider, modelId: options.selection.modelId?.trim() || builtInModel(provider) }];
  }
  const primary = options.settingsManager.get('analysisProvider') || 'anthropic-api';
  const attempts: ReportAttempt[] = [];
  const seen = new Set<string>();
  const add = (provider: AnalysisProvider, modelId: string | null) => {
    const key = `${provider}|${modelId ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    attempts.push({ provider, modelId });
  };
  const refs = chain.length > 0 && analysisProviderOf(chain[0]) === primary ? chain : [];
  if (refs.length === 0) add(primary, builtInModel(primary));
  for (const ref of refs) {
    const provider = analysisProviderOf(ref);
    add(provider, ref.model?.trim() || builtInModel(provider));
    if (provider === 'rules') break;
  }
  return attempts;
}

function generateFreeTierDocument(
  session: Session,
  projectName: string,
  screenshotDir: string,
): MarkdownDocument {
  return generateDocumentForFileManager(session, { projectName, screenshotDir });
}

function sanitizeFailureReason(error: unknown): string {
  const raw = error instanceof Error ? error.message : 'Unknown analysis error';
  const withoutControls = Array.from(raw, (character) => {
    const code = character.charCodeAt(0);
    return code <= 0x1f || (code >= 0x7f && code <= 0x9f) ? ' ' : character;
  }).join('');
  const sanitized = withoutControls
    .replace(/\s+/g, ' ')
    .trim();
  return (sanitized || 'Unknown analysis error').slice(0, 500);
}

function escapeMarkdownHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function addFallbackWarning(document: MarkdownDocument, reason: string): MarkdownDocument {
  const warning = [
    '> **AI analysis unavailable; Local Rules used.**',
    `> ${escapeMarkdownHtml(reason)}`,
    '',
  ].join('\n');
  const newline = document.content.indexOf('\n');
  const content = newline >= 0
    ? `${document.content.slice(0, newline + 1)}\n${warning}${document.content.slice(newline + 1)}`
    : `${document.content}\n\n${warning}`;
  return { ...document, content };
}

function localRulesOutput(
  document: MarkdownDocument,
  startedAt: number,
): { document: MarkdownDocument; pipelineOutput: AIPipelineOutput } {
  return {
    document,
    pipelineOutput: {
      markdown: document.content,
      aiEnhanced: false,
      processingTimeMs: Date.now() - startedAt,
      tier: 'free',
      provider: 'rules',
      requestedProvider: 'rules',
      requestedModel: null,
      actualProvider: 'rules',
      actualModel: null,
      connection: 'local',
      providerLabel: 'Local Rules',
    },
  };
}

function fallbackOutput(
  document: MarkdownDocument,
  provider: Exclude<AnalysisProvider, 'rules'>,
  modelId: string | null,
  connection: AnalysisConnection,
  providerLabel: string,
  startedAt: number,
  reason: string,
): { document: MarkdownDocument; pipelineOutput: AIPipelineOutput } {
  const warnedDocument = addFallbackWarning(document, reason);
  return {
    document: warnedDocument,
    pipelineOutput: {
      markdown: warnedDocument.content,
      aiEnhanced: false,
      processingTimeMs: Date.now() - startedAt,
      tier: 'byok',
      provider,
      requestedProvider: provider,
      requestedModel: modelId,
      actualProvider: 'rules',
      actualModel: null,
      connection,
      providerLabel,
      fallbackReason: reason,
    },
  };
}

function fallbackConnectionForProvider(
  provider: Exclude<AnalysisProvider, 'rules'>,
): AnalysisConnection {
  if (provider.endsWith('-cli')) return 'cli';
  if (provider === 'anthropic-api' || isConfiguredReportProviderRef(provider)) return 'cloud';
  return 'local';
}

/**
 * Generates Local Rules first, then tries the report service's models in
 * order until one writes the report.
 */
export async function processSession(
  session: Session,
  options: PipelineProcessOptions,
): Promise<{ document: MarkdownDocument; pipelineOutput: AIPipelineOutput }> {
  const startedAt = Date.now();
  const projectName = options.projectName || session.metadata?.sourceName || 'Feedback Session';
  const screenshotDir = options.screenshotDir || './screenshots';
  const dependencies = { ...DEFAULT_DEPENDENCIES, ...options.dependencies };
  const attempts = reportAttempts(options, options.selection ? [] : dependencies.getReportChain());

  console.log('[AIPipelineManager] Generating rule-based output as safety net...');
  const freeDocument = generateFreeTierDocument(session, projectName, screenshotDir);

  if (attempts[0].provider === 'rules') {
    console.log('[AIPipelineManager] Local Rules selected; skipping external AI analysis.');
    return localRulesOutput(freeDocument, startedAt);
  }

  const requested = attempts[0];
  const failures: AIPipelineFailedAttempt[] = [];
  let registry: AnalysisProviderRegistry | null = null;
  let firstConnection: AnalysisConnection | null = null;
  let firstLabel: string | null = null;

  for (const attempt of attempts) {
    if (attempt.provider === 'rules') break;
    const provider = attempt.provider;
    let modelId = attempt.modelId;
    let adapter: ReturnType<AnalysisProviderRegistry['get']> | null = null;
    try {
      registry ??= dependencies.createProviderRegistry(options.settingsManager);
      adapter = registry.get(provider);
      firstConnection ??= adapter.connection;
      firstLabel ??= adapter.name;
      const status = await adapter.discover(false);
      if (!status.ready) {
        throw new Error(status.diagnostic || `${adapter.name} is not ready.`);
      }
      if (isConfiguredReportProviderRef(provider) && !modelId) {
        modelId = status.models?.[0]?.id ?? null;
      }

      console.log(`[AIPipelineManager] Running ${adapter.name} analysis...`);
      const analysis = await adapter.analyze(session, modelId || undefined);
      if (!analysis) {
        throw new Error(`${adapter.name} analysis returned no result`);
      }

      const markdown = structuredMarkdownBuilder.buildDocument(session, analysis, {
        projectName,
        screenshotDir,
        hasRecording: options.hasRecording,
        recordingFilename: options.recordingFilename,
        providerLabel: adapter.name,
        modelId: modelId || undefined,
      });
      const document: MarkdownDocument = {
        content: markdown,
        metadata: {
          itemCount: analysis.items.length,
          screenshotCount: session.screenshotBuffer.length,
          types: [...new Set(analysis.items.map((item) => item.category))],
        },
      };

      return {
        document,
        pipelineOutput: {
          markdown,
          aiEnhanced: true,
          analysis,
          processingTimeMs: Date.now() - startedAt,
          tier: 'byok',
          provider,
          requestedProvider: requested.provider,
          requestedModel: failures.length > 0 ? requested.modelId : modelId,
          actualProvider: provider,
          actualModel: modelId,
          connection: adapter.connection,
          providerLabel: adapter.name,
          ...(failures.length > 0 ? { failedAttempts: failures } : {}),
        },
      };
    } catch (error) {
      const reason = sanitizeFailureReason(error);
      const label = adapter?.name || provider;
      firstConnection ??= fallbackConnectionForProvider(provider);
      firstLabel ??= label;
      failures.push({ provider, model: modelId, label, reason });
      console.error(
        `[AIPipelineManager] ${label} analysis failed after ${Date.now() - startedAt}ms; ` +
        (attempt === attempts[attempts.length - 1] || attempts[attempts.indexOf(attempt) + 1]?.provider === 'rules'
          ? 'using the rule-based report.'
          : 'trying the next model of the report service.'),
      );
    }
  }

  const reason = failures.length === 1
    ? failures[0].reason
    : failures.map((failure) => `${failure.label}: ${failure.reason}`).join(' ');
  const output = fallbackOutput(
    freeDocument,
    requested.provider as Exclude<AnalysisProvider, 'rules'>,
    requested.modelId,
    firstConnection ?? fallbackConnectionForProvider(requested.provider as Exclude<AnalysisProvider, 'rules'>),
    firstLabel ?? requested.provider,
    startedAt,
    reason.slice(0, 1000),
  );
  if (failures.length > 1) output.pipelineOutput.failedAttempts = failures;
  return output;
}
