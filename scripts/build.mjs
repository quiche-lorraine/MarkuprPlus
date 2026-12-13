#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..');

function run(command, args) {
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    env: process.env,
    cwd: repoRoot,
    shell: true,
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

console.log('[build] Building desktop app...');
run('npx', ['electron-vite', 'build']);

console.log('[build] Building CLI...');
run('node', ['scripts/build-cli.mjs']);

console.log('[build] Building MCP server...');
run('node', ['scripts/build-mcp.mjs']);

console.log('[build] All builds complete.');
