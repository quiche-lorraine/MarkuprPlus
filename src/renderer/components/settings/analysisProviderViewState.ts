import {
  configuredReportProviderId,
  isConfiguredReportProviderRef,
  type AnalysisModelSelections,
  type AnalysisProvider,
  type AnalysisProviderStatus,
  type BuiltInAnalysisProvider,
  type ModelAnalysisProvider,
} from '../../../shared/types';
import { PUBLIC_BRAND_NAME } from '../../../shared/publicBrand';

export interface AnalysisProviderViewState {
  ready: boolean;
  title: string;
  detail: string;
  actionLabel?: string;
}

export const BUILT_IN_PROVIDER_NAMES: Record<BuiltInAnalysisProvider, string> = {
  rules: 'Local Rules',
  'anthropic-api': 'Anthropic API',
  'codex-cli': 'Codex CLI',
  'claude-cli': 'Claude Code CLI',
  'github-copilot-cli': 'GitHub Copilot CLI',
  'opencode-cli': 'OpenCode',
  'cursor-cli': 'Cursor Agent CLI',
  'qwen-cli': 'Qwen Code',
  'goose-cli': 'Goose',
  'amp-cli': 'Amp',
  'kiro-cli': 'Kiro CLI',
  'aider-cli': 'Aider',
  ollama: 'Ollama',
  lmstudio: 'LM Studio',
};

function checkingDetail(provider: Exclude<AnalysisProvider, 'rules'>): string {
  if (isConfiguredReportProviderRef(provider)) {
    return 'Checking the report provider from the provider file.';
  }
  switch (provider) {
    case 'codex-cli': return 'Scanning for an installed and authenticated Codex CLI.';
    case 'github-copilot-cli': return 'Scanning for an installed GitHub Copilot CLI.';
    case 'claude-cli': return 'Scanning for an installed and authenticated Claude Code CLI.';
    case 'opencode-cli': return 'Scanning for an installed OpenCode CLI.';
    case 'cursor-cli': return 'Scanning for an installed Cursor Agent CLI.';
    case 'qwen-cli': return 'Scanning for an installed Qwen Code CLI.';
    case 'goose-cli': return 'Scanning for an installed Goose CLI.';
    case 'amp-cli': return 'Scanning for an installed Amp CLI.';
    case 'kiro-cli': return 'Scanning for an installed Kiro CLI.';
    case 'aider-cli': return 'Scanning for an installed Aider CLI.';
    case 'ollama': return 'Checking the local Ollama service and installed models.';
    case 'lmstudio': return 'Checking the local LM Studio service and loaded models.';
    case 'anthropic-api': return 'Checking for a saved Anthropic API key.';
  }
}

export function getAnalysisProviderViewState(
  provider: AnalysisProvider,
  statuses: AnalysisProviderStatus[],
  modelSelections: AnalysisModelSelections = {},
): AnalysisProviderViewState {
  if (provider === 'rules') {
    return {
      ready: true,
      title: 'Local Rules ready',
      detail: `Reports will use ${PUBLIC_BRAND_NAME}'s built-in local rules.`,
    };
  }

  const status = statuses.find((candidate) => candidate.id === provider);
  const providerName = status?.name
    ?? (isConfiguredReportProviderRef(provider)
      ? configuredReportProviderId(provider)
      : BUILT_IN_PROVIDER_NAMES[provider]);
  if (!status) {
    return {
      ready: false,
      title: `Checking ${providerName}`,
      detail: checkingDetail(provider),
      actionLabel: 'Open Report Settings',
    };
  }

  const selectedModel = isConfiguredReportProviderRef(provider)
    ? status?.models?.[0]?.id
    : modelSelections[provider as ModelAnalysisProvider]?.trim();
  if ((provider === 'ollama' || provider === 'lmstudio') && !selectedModel) {
    return {
      ready: false,
      title: `${providerName} model required`,
      detail: `Select an installed ${providerName} model before generating a report.`,
      actionLabel: 'Open Report Settings',
    };
  }

  if (status.ready) {
    if (status.connection === 'cli' && status.authenticated === undefined) {
      return {
        ready: true,
        title: `${providerName} installed`,
        detail: `${providerName} authentication will be verified when the report runs.`,
      };
    }
    return {
      ready: true,
      title: `${providerName} ready`,
      detail: selectedModel
        ? `Reports will use ${providerName} with ${selectedModel}.`
        : `Reports will use ${providerName} with its default model.`,
    };
  }

  return {
    ready: false,
    title: provider === 'anthropic-api'
      ? 'Anthropic setup required'
      : `${providerName} needs attention`,
    detail: status.diagnostic ?? `${providerName} is not ready to generate reports.`,
    actionLabel: 'Open Report Settings',
  };
}
