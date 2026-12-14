import { describe, expect, it } from 'vitest';
import { cliExecutableCandidates, environmentPath } from '../../../src/main/ai/cliExecutableCandidates';
import { buildCliEnvironment } from '../../../src/main/ai/CodexCliDiscovery';

describe('cliExecutableCandidates', () => {
  it('tries PATHEXT names in each Windows directory, then the usual install folders', () => {
    const candidates = cliExecutableCandidates({
      name: 'codex',
      environment: {
        Path: '"C:\\Program Files\\nodejs";C:\\Tools',
        PATHEXT: '.EXE;.CMD',
        APPDATA: 'C:\\Users\\tester\\AppData\\Roaming',
        LOCALAPPDATA: 'C:\\Users\\tester\\AppData\\Local',
      },
      homeDirectory: 'C:\\Users\\tester',
      platform: 'win32',
    });

    expect(candidates.slice(0, 3)).toEqual([
      'C:\\Program Files\\nodejs\\codex.exe',
      'C:\\Program Files\\nodejs\\codex.cmd',
      'C:\\Program Files\\nodejs\\codex',
    ]);
    expect(candidates).toEqual(expect.arrayContaining([
      'C:\\Tools\\codex.cmd',
      'C:\\Users\\tester\\.local\\bin\\codex.exe',
      'C:\\Users\\tester\\AppData\\Roaming\\npm\\codex.cmd',
      'C:\\Users\\tester\\AppData\\Local\\pnpm\\codex.cmd',
    ]));
  });

  it('keeps bare names and Unix folders elsewhere', () => {
    expect(cliExecutableCandidates({
      name: 'claude',
      environment: { PATH: '/custom/bin' },
      homeDirectory: '/home/tester',
      platform: 'linux',
    })).toEqual([
      '/custom/bin/claude',
      '/opt/homebrew/bin/claude',
      '/usr/local/bin/claude',
      '/home/tester/.local/bin/claude',
      '/usr/bin/claude',
      '/bin/claude',
    ]);
  });

  it('reads PATH whatever its casing', () => {
    expect(environmentPath({ Path: 'C:\\Tools' })).toBe('C:\\Tools');
    expect(environmentPath({})).toBe('');
  });
});

describe('buildCliEnvironment', () => {
  it('leaves a single PATH entry when the base environment spells it Path', () => {
    const environment = buildCliEnvironment('/tools/claude', { Path: '/usr/bin', HOME: '/home/tester' });
    expect(Object.keys(environment).filter((name) => name.toUpperCase() === 'PATH')).toEqual(['PATH']);
    expect(environment.PATH?.startsWith('/tools')).toBe(true);
    expect(environment.HOME).toBe('/home/tester');
  });
});
