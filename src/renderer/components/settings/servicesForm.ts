/**
 * Form logic of Settings > Providers > Services: which model transcribes and
 * which writes the report, and the fallbacks tried in order when it fails.
 * Kept free of React so it can be tested on its own.
 */

import {
  MAX_SERVICE_FALLBACKS,
  modelsFor,
  sameModelRef,
  serviceConfig,
  type ModelRefConfig,
  type ProviderConfig,
  type ServiceConfig,
  type ServiceKind,
} from '../../../shared/providerConfig';
import {
  LOCAL_WHISPER_PROVIDER_ID,
  type AnalysisProviderStatus,
} from '../../../shared/types';

export interface ServiceOption {
  /** Value of the select, from refValue. */
  value: string;
  label: string;
  ref: ModelRefConfig;
  group: 'Your providers' | 'Built-in';
  /** Why the option may not work right now, shown next to it. */
  warning?: string;
}

/** A select value for a reference: "<provider>|<model>". */
export function refValue(ref: ModelRefConfig): string {
  return `${ref.provider}|${ref.model ?? ''}`;
}

export function refFromValue(value: string): ModelRefConfig {
  const index = value.indexOf('|');
  const provider = index === -1 ? value : value.slice(0, index);
  const model = index === -1 ? '' : value.slice(index + 1);
  return model ? { provider, model } : { provider };
}

/** Models of declared providers that can do the service. */
function declaredOptions(config: Pick<ProviderConfig, 'providers'>, service: ServiceKind): ServiceOption[] {
  return config.providers.flatMap((provider) => modelsFor(provider, service).map((model): ServiceOption => ({
    value: refValue({ provider: provider.id, model: model.id }),
    label: `${provider.name} · ${model.name ?? model.id}`,
    ref: { provider: provider.id, model: model.id },
    group: 'Your providers',
    ...(service === 'transcription' && model.timestamps === false
      ? { warning: 'no timestamps: screenshots are placed less precisely' }
      : {}),
  })));
}

/**
 * The models a service can use. Report: declared models, then the built-in
 * providers found on this computer (a missing one stays listed when the
 * service names it, marked "not found").
 */
export function serviceOptions(
  config: Pick<ProviderConfig, 'providers' | 'services'>,
  service: ServiceKind,
  statuses: readonly AnalysisProviderStatus[],
): ServiceOption[] {
  const declared = declaredOptions(config, service);
  if (service === 'transcription') {
    return [
      {
        value: refValue({ provider: LOCAL_WHISPER_PROVIDER_ID }),
        label: 'Local Whisper (model chosen in Local Transcription)',
        ref: { provider: LOCAL_WHISPER_PROVIDER_ID },
        group: 'Built-in',
      },
      ...declared,
    ];
  }
  const used = new Set(serviceChainOf(config, service).map((ref) => ref.provider));
  const builtIn = statuses
    .filter((status) => !status.id.startsWith('report:'))
    .filter((status) => status.ready || status.id === 'rules' || used.has(status.id))
    .map((status): ServiceOption => ({
      value: refValue({ provider: status.id }),
      label: status.id === 'rules' ? 'Local Rules (no AI)' : status.name,
      ref: { provider: status.id },
      group: 'Built-in',
      ...(!status.ready && status.id !== 'rules' ? { warning: 'not found on this computer' } : {}),
    }));
  return [...declared, ...builtIn];
}

function serviceChainOf(config: Pick<ProviderConfig, 'services'>, service: ServiceKind): ModelRefConfig[] {
  const entry = serviceConfig(config, service);
  return [entry.primary, ...entry.fallbacks];
}

/**
 * The option standing for a reference. A built-in report provider keeps its
 * model out of the value: the model is chosen next to the select.
 */
export function optionValueOf(ref: ModelRefConfig, options: readonly ServiceOption[]): string {
  const exact = options.find((option) => sameModelRef(option.ref, ref));
  if (exact) return exact.value;
  const provider = options.find((option) => option.ref.provider === ref.provider && !option.ref.model);
  if (provider) return provider.value;
  // A declared provider without a model: its first model is used.
  const first = options.find((option) => option.ref.provider === ref.provider);
  return first ? first.value : refValue(ref);
}

/** A short label for a reference, for lists and summaries. */
export function refLabel(ref: ModelRefConfig, options: readonly ServiceOption[]): string {
  const value = optionValueOf(ref, options);
  const option = options.find((candidate) => candidate.value === value);
  if (!option) return `${ref.provider}${ref.model ? ` · ${ref.model}` : ''} (missing)`;
  return option.ref.model || !ref.model ? option.label : `${option.label} · ${ref.model}`;
}

function withService(config: ProviderConfig, service: ServiceKind, entry: ServiceConfig): ProviderConfig {
  return { ...config, services: { ...config.services, [service]: entry } };
}

/** Makes a model the primary one; it leaves the fallbacks if it was one. */
export function withPrimary(config: ProviderConfig, service: ServiceKind, ref: ModelRefConfig): ProviderConfig {
  const entry = serviceConfig(config, service);
  return withService(config, service, {
    primary: ref,
    fallbacks: entry.fallbacks.filter((fallback) => !sameModelRef(fallback, ref)),
  });
}

/** Adds a fallback at the end, unless it is already in the chain or full. */
export function withFallbackAdded(config: ProviderConfig, service: ServiceKind, ref: ModelRefConfig): ProviderConfig {
  const entry = serviceConfig(config, service);
  if (entry.fallbacks.length >= MAX_SERVICE_FALLBACKS) return config;
  if ([entry.primary, ...entry.fallbacks].some((existing) => sameModelRef(existing, ref))) return config;
  return withService(config, service, { ...entry, fallbacks: [...entry.fallbacks, ref] });
}

export function withFallbackRemoved(config: ProviderConfig, service: ServiceKind, index: number): ProviderConfig {
  const entry = serviceConfig(config, service);
  return withService(config, service, {
    ...entry,
    fallbacks: entry.fallbacks.filter((_, position) => position !== index),
  });
}

/** Moves a fallback up (-1) or down (+1). */
export function withFallbackMoved(
  config: ProviderConfig,
  service: ServiceKind,
  index: number,
  delta: -1 | 1,
): ProviderConfig {
  const entry = serviceConfig(config, service);
  const target = index + delta;
  if (index < 0 || index >= entry.fallbacks.length || target < 0 || target >= entry.fallbacks.length) return config;
  const fallbacks = [...entry.fallbacks];
  [fallbacks[index], fallbacks[target]] = [fallbacks[target], fallbacks[index]];
  return withService(config, service, { ...entry, fallbacks });
}

/** Options not yet in the chain, to add as a fallback. */
export function fallbackCandidates(
  config: Pick<ProviderConfig, 'services'>,
  service: ServiceKind,
  options: readonly ServiceOption[],
): ServiceOption[] {
  const chain = serviceChainOf(config, service);
  return options.filter((option) => {
    if (service === 'transcription' && option.ref.provider === LOCAL_WHISPER_PROVIDER_ID) return false;
    return !chain.some((ref) => optionValueOf(ref, options) === option.value);
  });
}
