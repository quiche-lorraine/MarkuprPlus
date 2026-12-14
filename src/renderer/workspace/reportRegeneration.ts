/**
 * Choices offered to write the report of a saved session again: report
 * profiles from providers.json, ready analysis providers and their models.
 */

import {
  ANALYSIS_PROVIDERS,
  configuredReportProviderRef,
  isAnalysisProvider,
  type AnalysisProvider,
  type AnalysisProviderStatus,
} from '../../shared/types';
import type { ReportProfileConfig } from '../../shared/providerConfig';

export interface ReportProviderOption {
  value: AnalysisProvider;
  label: string;
  /** Models to choose from; empty when the provider picks its own. */
  models: Array<{ id: string; name: string }>;
}

export const LOCAL_RULES_OPTION: ReportProviderOption = {
  value: 'rules',
  label: 'Local Rules (no AI)',
  models: [],
};

/** Ready providers, then Local Rules, which always works. */
export function reportProviderOptions(
  statuses: readonly AnalysisProviderStatus[],
): ReportProviderOption[] {
  const ready = statuses
    .filter((status) => status.ready && status.id !== 'rules')
    .map((status): ReportProviderOption => ({
      value: status.id,
      label: status.name,
      models: (status.models ?? []).map((model) => ({ id: model.id, name: model.name })),
    }));
  return [...ready, LOCAL_RULES_OPTION];
}

/** The provider ref a profile names: a built-in id or a providers.json entry. */
export function profileProviderRef(profile: Pick<ReportProfileConfig, 'model'>): AnalysisProvider | null {
  const provider = profile.model?.provider;
  if (!provider) return null;
  if ((ANALYSIS_PROVIDERS as readonly string[]).includes(provider) && isAnalysisProvider(provider)) {
    return provider;
  }
  return configuredReportProviderRef(provider);
}

/** Provider and model to select when a profile is chosen. */
export function selectionForProfile(
  profile: Pick<ReportProfileConfig, 'model'>,
  options: readonly ReportProviderOption[],
  current: { provider: AnalysisProvider; model: string },
): { provider: AnalysisProvider; model: string } {
  const ref = profileProviderRef(profile);
  const provider = ref && options.some((option) => option.value === ref) ? ref : current.provider;
  const model = (ref && provider === ref ? profile.model?.model : undefined)
    ?? (provider === current.provider ? current.model : '');
  return { provider, model };
}
