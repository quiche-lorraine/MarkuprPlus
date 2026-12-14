/**
 * The services of providers.json hold which model transcribes and which writes
 * the report. Three settings named that choice before version 2 of the file;
 * they now read and write the services, so the settings screen and every
 * caller of settings.get() keep working:
 * - transcriptionProvider: the provider of the transcription service's primary;
 * - analysisProvider: the provider of the report service's primary, a built-in
 *   provider id or "report:<id>" for a declared provider;
 * - analysisModelsByProvider: the model remembered for each built-in report
 *   provider (kept in the settings), the one of the primary coming from the file.
 */

import {
  isBuiltInProviderFor,
  modelsFor,
  sameModelRef,
  serviceConfig,
  type ModelRefConfig,
  type ProviderConfig,
  type ServiceConfig,
  type ServiceKind,
} from '../../shared/providerConfig';
import {
  CONFIGURED_REPORT_PROVIDER_PREFIX,
  configuredReportProviderId,
  configuredReportProviderRef,
  isAnalysisProvider,
  type AnalysisModelSelections,
  type AnalysisProvider,
  type AppSettings,
  type ConfiguredReportProviderRef,
  type ModelAnalysisProvider,
} from '../../shared/types';

export const SERVICE_SELECTION_SETTINGS = [
  'transcriptionProvider',
  'analysisProvider',
  'analysisModelsByProvider',
] as const;
export type ServiceSelectionSetting = typeof SERVICE_SELECTION_SETTINGS[number];
export type ServiceSelection = Pick<AppSettings, ServiceSelectionSetting>;

export function isServiceSelectionSetting(key: string): key is ServiceSelectionSetting {
  return (SERVICE_SELECTION_SETTINGS as readonly string[]).includes(key);
}

/** The analysis provider that stands for a report model reference. */
export function analysisProviderOf(ref: ModelRefConfig): AnalysisProvider {
  return isBuiltInProviderFor('report', ref.provider)
    ? ref.provider as AnalysisProvider
    : configuredReportProviderRef(ref.provider);
}

/** The provider id, in providers.json, behind an analysis provider. */
export function reportProviderIdOf(provider: AnalysisProvider): string {
  return provider.startsWith(CONFIGURED_REPORT_PROVIDER_PREFIX)
    ? configuredReportProviderId(provider as ConfiguredReportProviderRef)
    : provider;
}

/** The three settings as the file's services give them. */
export function selectionFromConfig(
  config: Pick<ProviderConfig, 'services'>,
  storedModels: AnalysisModelSelections = {},
): ServiceSelection {
  const transcription = serviceConfig(config, 'transcription').primary;
  const report = serviceConfig(config, 'report').primary;
  const models: AnalysisModelSelections = { ...storedModels };
  if (report.model && isBuiltInProviderFor('report', report.provider) && report.provider !== 'rules') {
    models[report.provider as ModelAnalysisProvider] = report.model;
  }
  return {
    transcriptionProvider: transcription.provider,
    analysisProvider: analysisProviderOf(report),
    analysisModelsByProvider: models,
  };
}

function withPrimary(entry: ServiceConfig, primary: ModelRefConfig): ServiceConfig {
  return {
    primary,
    fallbacks: entry.fallbacks.filter((fallback) => !sameModelRef(fallback, primary)),
  };
}

function withService(config: ProviderConfig, service: ServiceKind, entry: ServiceConfig): ProviderConfig {
  return { ...config, services: { ...config.services, [service]: entry } };
}

function assertUsable(config: ProviderConfig, service: ServiceKind, providerId: string): void {
  if (isBuiltInProviderFor(service, providerId)) return;
  const provider = config.providers.find((entry) => entry.id === providerId);
  if (!provider || modelsFor(provider, service).length === 0) {
    throw new Error(`The provider "${providerId}" has no ${service} model in providers.json.`);
  }
}

/**
 * The file with one of the three settings changed. Throws when the value
 * names a provider the file cannot use for that service.
 */
export function applySelection(
  config: ProviderConfig,
  key: ServiceSelectionSetting,
  value: unknown,
  storedModels: AnalysisModelSelections = {},
): ProviderConfig {
  switch (key) {
    case 'transcriptionProvider': {
      if (typeof value !== 'string' || !value) throw new Error('Choose a transcription provider.');
      assertUsable(config, 'transcription', value);
      const entry = serviceConfig(config, 'transcription');
      if (entry.primary.provider === value) return config;
      return withService(config, 'transcription', withPrimary(entry, { provider: value }));
    }
    case 'analysisProvider': {
      if (!isAnalysisProvider(value)) throw new Error('Choose a provider for the report.');
      const providerId = reportProviderIdOf(value);
      assertUsable(config, 'report', providerId);
      const entry = serviceConfig(config, 'report');
      if (entry.primary.provider === providerId) return config;
      const model = isBuiltInProviderFor('report', providerId)
        ? storedModels[providerId as ModelAnalysisProvider]
        : undefined;
      return withService(config, 'report', withPrimary(entry, model ? { provider: providerId, model } : { provider: providerId }));
    }
    case 'analysisModelsByProvider': {
      const models = (value ?? {}) as AnalysisModelSelections;
      const entry = serviceConfig(config, 'report');
      const provider = entry.primary.provider;
      if (!isBuiltInProviderFor('report', provider) || provider === 'rules') return config;
      const model = models[provider as ModelAnalysisProvider]?.trim();
      if ((entry.primary.model ?? '') === (model ?? '')) return config;
      return withService(config, 'report', withPrimary(entry, model ? { provider, model } : { provider }));
    }
  }
}
