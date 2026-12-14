import { describe, expect, it } from 'vitest';
import {
  LOCAL_RULES_OPTION,
  profileProviderRef,
  reportProviderOptions,
  selectionForProfile,
} from '../../src/renderer/workspace/reportRegeneration';
import type { AnalysisProviderStatus } from '../../src/shared/types';

const statuses: AnalysisProviderStatus[] = [
  { id: 'ollama', name: 'Ollama', installed: true, ready: true, models: [{ id: 'llama3', name: 'Llama 3', source: 'discovered' }] },
  { id: 'codex-cli', name: 'Codex CLI', installed: false, ready: false },
  { id: 'report:server', name: 'Report Server', installed: true, ready: true, models: [{ id: 'm', name: 'm', source: 'configured' }] },
  { id: 'rules', name: 'Local Rules', installed: true, ready: true },
] as AnalysisProviderStatus[];

describe('reportProviderOptions', () => {
  it('lists ready providers with their models, then Local Rules once', () => {
    const options = reportProviderOptions(statuses);
    expect(options.map((option) => option.value)).toEqual(['ollama', 'report:server', 'rules']);
    expect(options[0].models).toEqual([{ id: 'llama3', name: 'Llama 3' }]);
    expect(options.at(-1)).toBe(LOCAL_RULES_OPTION);
  });
});

describe('profiles', () => {
  it('maps a profile provider to a built-in id or a providers.json entry', () => {
    expect(profileProviderRef({ model: { provider: 'ollama' } })).toBe('ollama');
    expect(profileProviderRef({ model: { provider: 'server', model: 'm' } })).toBe('report:server');
    expect(profileProviderRef({})).toBeNull();
  });

  it('selects the profile provider and model when that provider is available', () => {
    const options = reportProviderOptions(statuses);
    const current = { provider: 'rules' as const, model: '' };
    expect(selectionForProfile({ model: { provider: 'ollama', model: 'qwen' } }, options, current))
      .toEqual({ provider: 'ollama', model: 'qwen' });
    expect(selectionForProfile({ model: { provider: 'codex-cli' } }, options, current))
      .toEqual({ provider: 'rules', model: '' });
    expect(selectionForProfile({}, options, { provider: 'ollama', model: 'llama3' }))
      .toEqual({ provider: 'ollama', model: 'llama3' });
  });
});
