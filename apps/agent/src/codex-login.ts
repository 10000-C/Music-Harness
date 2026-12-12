import { spawnSync } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { codexBinary, codexEnvironment } from './runtime/codex-cli.js';

const root = resolve(
  process.env.AGENT_MUSIC_HOME ?? join(homedir(), '.agent-music'),
  'codex',
);
await mkdir(join(root, 'profile'), { recursive: true, mode: 0o700 });
const result = spawnSync(
  codexBinary(),
  [
    'login',
    '-c',
    'cli_auth_credentials_store="file"',
    ...process.argv.slice(2),
  ],
  {
    cwd: root,
    env: codexEnvironment(
      root,
      process.argv.length === 2 ? 'browser-login' : 'isolated',
    ),
    stdio: 'inherit',
  },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
