import {
  configuredReportProviderId,
  isConfiguredReportProviderRef,
  type AnalysisProvider,
} from '../../../shared/types';
import {
  modelsFor,
  PROVIDER_CONFIG_FILE_NAME,
  providersFor,
  type ProviderEntryConfig,
} from '../../../shared/providerConfig';
import { getProviderConfigStore } from '../../providers';
import type { Session } from '../../SessionController';
import { CodexAnalyzer } from '../CodexAnalyzer';
import { codexCliDiscovery } from '../CodexCliDiscovery';
import type { AIAnalysisResult } from '../types';
import { ClaudeCliAnalyzer } from './ClaudeCliAnalyzer';
import { claudeCliDiscovery } from './ClaudeCliDiscovery';
import { LmStudioProvider } from './LmStudioProvider';
import { OllamaProvider } from './OllamaProvider';
import type {
  AdapterAnalysisProvider,
  AnalysisProviderAdapter,
} from './types';
import type { ISettingsManager } from '../../settings/SettingsManager';
import { AnthropicApiProvider } from './AnthropicApiProvider';
import { CLI_PROVIDER_PROFILES, ProfiledCliProvider } from './ProfiledCliProvider';
import { ConfiguredReportProvider } from './ConfiguredReportProvider';

function profiledCliAdapters(): AnalysisProviderAdapter[] {
  return CLI_PROVIDER_PROFILES.map((profile) => new ProfiledCliProvider(profile));
}

export class AnalysisProviderRegistry {
  private readonly adapters: AnalysisProviderAdapter[];
  private readonly adaptersById = new Map<AdapterAnalysisProvider, AnalysisProviderAdapter>();

  constructor(adapters: AnalysisProviderAdapter[]) {
    this.adapters = [...adapters];
    for (const adapter of this.adapters) {
      if (this.adaptersById.has(adapter.id)) {
        throw new Error(`Duplicate analysis provider: ${adapter.id}`);
      }
      this.adaptersById.set(adapter.id, adapter);
    }
  }

  get(provider: AnalysisProvider): AnalysisProviderAdapter {
    const adapter = this.adaptersById.get(provider as AdapterAnalysisProvider);
    if (!adapter && isConfiguredReportProviderRef(provider)) {
      throw new Error(
        `The report provider "${configuredReportProviderId(provider)}" is not in ${PROVIDER_CONFIG_FILE_NAME}.`,
      );
    }
    if (!adapter) {
      throw new Error(`Unsupported analysis provider: ${provider}`);
    }
    return adapter;
  }

  async discoverAll(forceRefresh = false) {
    return Promise.all(
      this.adapters.map((adapter) => adapter.discover(forceRefresh)),
    );
  }

  analyze(
    provider: AnalysisProvider,
    session: Session,
    modelId?: string,
  ): Promise<AIAnalysisResult | null> {
    return this.get(provider).analyze(session, modelId);
  }
}

export function createAnalysisProviderRegistry(
  adapters: AnalysisProviderAdapter[],
): AnalysisProviderRegistry {
  return new AnalysisProviderRegistry(adapters);
}

function cliAdapters(): AnalysisProviderAdapter[] {
  const codexAnalyzer = new CodexAnalyzer();
  const claudeAnalyzer = new ClaudeCliAnalyzer();
  return [
    {
      id: 'codex-cli',
      name: 'Codex CLI',
      connection: 'cli',
      discover: (forceRefresh) => codexCliDiscovery.discover(forceRefresh),
      analyze: (session, modelId) => codexAnalyzer.analyze(session, modelId),
    },
    {
      id: 'claude-cli',
      name: 'Claude Code CLI',
      connection: 'cli',
      discover: (forceRefresh) => claudeCliDiscovery.discover(forceRefresh),
      analyze: (session, modelId) => claudeAnalyzer.analyze(session, modelId),
    },
    ...profiledCliAdapters(),
  ];
}

export function createCliAnalysisProviderRegistry(): AnalysisProviderRegistry {
  return new AnalysisProviderRegistry(cliAdapters());
}

export function createLocalAnalysisProviderRegistry(): AnalysisProviderRegistry {
  return new AnalysisProviderRegistry([
    new OllamaProvider(),
    new LmStudioProvider(),
  ]);
}

/** The providers of providers.json with a report model, or none when the file cannot be read. */
function configuredReportProviders(): ProviderEntryConfig[] {
  try {
    return providersFor(getProviderConfigStore().getState().config, 'report');
  } catch (error) {
    console.warn('[AnalysisProviderRegistry] Could not read the report providers:', error);
    return [];
  }
}

export function createDefaultAnalysisProviderRegistry(
  settingsManager: ISettingsManager,
  reportProviders: ProviderEntryConfig[] = configuredReportProviders(),
): AnalysisProviderRegistry {
  return new AnalysisProviderRegistry([
    ...cliAdapters(),
    new OllamaProvider(),
    new LmStudioProvider(),
    new AnthropicApiProvider(settingsManager),
    ...reportProviders
      .filter((provider) => modelsFor(provider, 'report').length > 0)
      .map((provider) => ConfiguredReportProvider.fromProvider(provider, { secrets: settingsManager })),
  ]);
}
