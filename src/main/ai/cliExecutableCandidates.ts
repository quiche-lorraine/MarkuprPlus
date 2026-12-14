import { posix, win32 } from 'node:path';

const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD';

/**
 * Reads PATH from an environment whatever its casing. Windows stores it as
 * `Path`, and a copied environment object loses Node's case-insensitive lookup.
 */
export function environmentPath(environment: NodeJS.ProcessEnv): string {
  if (environment.PATH) return environment.PATH;
  const key = Object.keys(environment).find((name) => name.toUpperCase() === 'PATH');
  return key ? environment[key] || '' : '';
}

function executableNames(name: string, environment: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  if (platform !== 'win32') return [name];
  const extensions = (environment.PATHEXT || DEFAULT_PATHEXT)
    .split(';')
    .map((extension) => extension.trim().toLowerCase())
    .filter(Boolean);
  return [...extensions.map((extension) => `${name}${extension}`), name];
}

function commonDirectories(
  environment: NodeJS.ProcessEnv,
  homeDirectory: string,
  platform: NodeJS.Platform,
): string[] {
  if (platform === 'win32') {
    return [
      // Native installers (Claude Code, uv, pipx…)
      win32.join(homeDirectory, '.local', 'bin'),
      // npm, pnpm, Bun, Volta and Scoop global installs
      ...(environment.APPDATA ? [win32.join(environment.APPDATA, 'npm')] : []),
      ...(environment.LOCALAPPDATA ? [win32.join(environment.LOCALAPPDATA, 'pnpm')] : []),
      ...(environment.LOCALAPPDATA ? [win32.join(environment.LOCALAPPDATA, 'Volta', 'bin')] : []),
      win32.join(homeDirectory, '.bun', 'bin'),
      win32.join(homeDirectory, 'scoop', 'shims'),
    ];
  }
  return [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    posix.join(homeDirectory, '.local', 'bin'),
    '/usr/bin',
    '/bin',
  ];
}

/**
 * Lists the paths where a command-line tool may be installed, PATH first. On
 * Windows each directory is tried with the PATHEXT extensions (claude.exe,
 * codex.cmd…), since a bare name is never what gets installed there.
 */
export function cliExecutableCandidates(options: {
  name: string;
  environment: NodeJS.ProcessEnv;
  homeDirectory: string;
  platform: NodeJS.Platform;
  extraPaths?: string[];
}): string[] {
  const { name, environment, homeDirectory, platform } = options;
  const path = platform === 'win32' ? win32 : posix;
  const pathDelimiter = platform === 'win32' ? ';' : ':';
  const directories = [
    ...environmentPath(environment).split(pathDelimiter).map((entry) => entry.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean),
    ...commonDirectories(environment, homeDirectory, platform),
  ];
  const names = executableNames(name, environment, platform);
  return [...new Set([
    ...directories.flatMap((directory) => names.map((executable) => path.resolve(directory, executable))),
    ...(options.extraPaths || []),
  ])];
}
