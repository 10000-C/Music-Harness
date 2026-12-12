import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const workstationDir = path.resolve(scriptsDir, '..');
const rendererEntry = path.join(
  workstationDir,
  'out',
  'renderer',
  'index.html',
);

if (!fs.existsSync(rendererEntry)) {
  console.error(
    `Built renderer not found at ${rendererEntry}. Run "pnpm --filter @agent-music/workstation build" first.`,
  );
  process.exit(1);
}

const electronBinary =
  process.platform === 'win32'
    ? path.join(
        workstationDir,
        'node_modules',
        'electron',
        'dist',
        'electron.exe',
      )
    : path.join(workstationDir, 'node_modules', 'electron', 'dist', 'electron');

const child = spawn(
  electronBinary,
  [path.join(scriptsDir, 'visual-verify-electron.cjs')],
  {
    cwd: workstationDir,
    stdio: 'inherit',
  },
);

child.on('exit', (code) => {
  process.exit(code ?? 1);
});
