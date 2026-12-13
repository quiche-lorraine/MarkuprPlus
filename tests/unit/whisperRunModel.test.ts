import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { runner } = vi.hoisted(() => ({ runner: vi.fn(async () => []) }));
vi.mock('../../src/main/transcription/WhisperCppRunner', () => ({ runWhisperCppOnSamples: runner }));
vi.mock('../../src/main/system/AvailableMemory', () => ({
  getAvailableMemoryBytes: () => Number.MAX_SAFE_INTEGER,
}));

import { WhisperService } from '../../src/main/transcription/WhisperService';
import {
  resolvePreferredWhisperModelPath,
  resolveWhisperRunModelPath,
} from '../../src/main/transcription/whisperModelPreference';

describe('Whisper model for one run', () => {
  const directories: string[] = [];

  async function modelsDirectory(...files: string[]): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), 'markuprx-whisper-run-'));
    directories.push(directory);
    await Promise.all(files.map((file) => writeFile(join(directory, file), Buffer.alloc(16, 1))));
    return directory;
  }

  afterEach(async () => {
    runner.mockClear();
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
  });

  it('transcribes with another model than the default for this run only', async () => {
    const directory = await modelsDirectory('ggml-base.bin', 'ggml-small.bin');
    const service = new WhisperService({ modelsDirectory: directory });
    service.setPreferredModelPath(join(directory, 'ggml-base.bin'));

    await service.transcribeSamples(new Float32Array(1600), 0, { modelPath: join(directory, 'ggml-small.bin') });
    await service.transcribeSamples(new Float32Array(1600), 0);

    const usedModels = runner.mock.calls.map(([options]) => (options as { modelPath: string }).modelPath);
    // The first call validates the default model; then the override; then the default again.
    expect(usedModels.slice(-2)).toEqual([
      join(directory, 'ggml-small.bin'),
      join(directory, 'ggml-base.bin'),
    ]);
  });

  it('refuses a run model that is not downloaded', async () => {
    const directory = await modelsDirectory('ggml-base.bin');
    const service = new WhisperService({ modelsDirectory: directory });

    await expect(service.transcribeSamples(new Float32Array(1600), 0, {
      modelPath: join(directory, 'ggml-medium.bin'),
    })).rejects.toThrow(/not found/);
  });

  it('resolves setting values to model paths', () => {
    const models = {
      getModelPath: (model: string) => `/models/${model}.bin`,
      isModelDownloaded: (model: string) => model === 'base',
    };
    expect(resolvePreferredWhisperModelPath('auto', models as never)).toBeNull();
    expect(resolvePreferredWhisperModelPath('nope', models as never)).toBeNull();
    expect(resolvePreferredWhisperModelPath('small', models as never)).toBe('/models/small.bin');
    expect(resolveWhisperRunModelPath('base', models as never)).toBe('/models/base.bin');
    expect(() => resolveWhisperRunModelPath('small', models as never)).toThrow(/not downloaded/);
    expect(() => resolveWhisperRunModelPath('../x', models as never)).toThrow(/Unknown/);
  });
});
