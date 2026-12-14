import { describe, it, expect } from 'vitest';
import {
  defaultRetranscriptionValue,
  retranscriptionOptions,
} from '../../src/renderer/workspace/retranscription';

type Models = Parameters<typeof retranscriptionOptions>[0];
type Providers = Parameters<typeof retranscriptionOptions>[1];

function model(name: string, isDownloaded: boolean, isActive = false): Models[number] {
  return { name, isDownloaded, isActive } as Models[number];
}

describe('retranscriptionOptions', () => {
  it('lists downloaded Whisper models, then the transcription models of the providers', () => {
    const models = [model('tiny', false), model('base', true), model('small', true), model('bogus', true)];
    const providers: Providers = [
      { id: 'openai', name: 'OpenAI', models: [{ id: 'whisper-1', capabilities: ['transcription'] }] },
      {
        id: 'eden',
        name: 'Eden AI',
        models: [
          { id: 'openai/gpt-4o', capabilities: ['report'] },
          { id: 'deepgram', name: 'Deepgram', capabilities: ['transcription', 'report'] },
        ],
      },
    ];
    expect(retranscriptionOptions(models, providers)).toEqual([
      { value: 'whisper:base', label: 'Local Whisper (base)', engine: { kind: 'whisper', model: 'base' } },
      { value: 'whisper:small', label: 'Local Whisper (small)', engine: { kind: 'whisper', model: 'small' } },
      {
        value: 'provider:openai:whisper-1',
        label: 'OpenAI (whisper-1)',
        engine: { kind: 'provider', providerId: 'openai', model: 'whisper-1' },
      },
      {
        value: 'provider:eden:deepgram',
        label: 'Eden AI (Deepgram)',
        engine: { kind: 'provider', providerId: 'eden', model: 'deepgram' },
      },
    ]);
  });
});

describe('defaultRetranscriptionValue', () => {
  const providers: Providers = [
    { id: 'openai', name: 'OpenAI', models: [{ id: 'whisper-1', capabilities: ['transcription'] }] },
  ];

  it('selects the active downloaded model', () => {
    const models = [model('base', true), model('small', true, true)];
    expect(defaultRetranscriptionValue(retranscriptionOptions(models, providers), models)).toBe('whisper:small');
  });

  it('falls back to the first option, or nothing', () => {
    const models = [model('base', false, true)];
    expect(defaultRetranscriptionValue(retranscriptionOptions(models, providers), models)).toBe('provider:openai:whisper-1');
    expect(defaultRetranscriptionValue([], models)).toBe('');
  });
});
