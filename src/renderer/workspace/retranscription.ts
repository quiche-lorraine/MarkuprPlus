/**
 * Engines offered to transcribe a saved session again: downloaded local
 * Whisper models and the transcription providers of providers.json.
 */

import {
  isLocalWhisperModel,
  type RetranscriptionEngine,
  type WhisperModelInfoPayload,
} from '../../shared/types';
import { modelsFor, type ProviderEntryConfig } from '../../shared/providerConfig';

export interface RetranscriptionOption {
  /** Value of the select: "whisper:<model>" or "provider:<id>:<model>". */
  value: string;
  label: string;
  engine: RetranscriptionEngine;
}

export function retranscriptionOptions(
  models: readonly WhisperModelInfoPayload[],
  providers: readonly Pick<ProviderEntryConfig, 'id' | 'name' | 'models'>[],
): RetranscriptionOption[] {
  const whisper = models.flatMap((model): RetranscriptionOption[] => {
    const name = model.name;
    if (!model.isDownloaded || !isLocalWhisperModel(name)) return [];
    return [{
      value: `whisper:${name}`,
      label: `Local Whisper (${name})`,
      engine: { kind: 'whisper', model: name },
    }];
  });
  const configured = providers.flatMap((provider) => modelsFor(provider as ProviderEntryConfig, 'transcription')
    .map((model): RetranscriptionOption => ({
      value: `provider:${provider.id}:${model.id}`,
      label: `${provider.name} (${model.name ?? model.id})`,
      engine: { kind: 'provider', providerId: provider.id, model: model.id },
    })));
  return [...whisper, ...configured];
}

/**
 * Option selected first: the active Whisper model when it is downloaded,
 * otherwise the first option, or '' when there is none.
 */
export function defaultRetranscriptionValue(
  options: readonly RetranscriptionOption[],
  models: readonly WhisperModelInfoPayload[],
): string {
  const active = models.find((model) => model.isActive && model.isDownloaded);
  const activeValue = active ? `whisper:${active.name}` : '';
  if (activeValue && options.some((option) => option.value === activeValue)) return activeValue;
  return options[0]?.value ?? '';
}
