import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { codexBinary, codexEnvironment } from '@agent-music/agent';
import type {
  CodexAccountAction,
  CodexAccountResult,
} from '../shared/settings-bridge.js';

type Command = Exclude<CodexAccountAction, 'cancel'>;
const store = ['-c', 'cli_auth_credentials_store="file"'];
const commands = {
  status: ['login', ...store, 'status'],
  login: ['login', ...store],
  logout: ['logout', ...store],
} satisfies Record<Command, string[]>;

const failure = (message: string): CodexAccountResult => ({
  status: 'error',
  message,
});

const requestFailure = (signal: AbortSignal) =>
  failure(
    signal.aborted
      ? 'Codex account request cancelled.'
      : 'Codex account request failed. Please try again.',
  );

async function execute(
  action: Command,
  signal: AbortSignal,
): Promise<CodexAccountResult> {
  const home = resolve(
    process.env.AGENT_MUSIC_HOME ?? join(homedir(), '.agent-music'),
    'codex',
  );
  await mkdir(join(home, 'profile'), { recursive: true, mode: 0o700 });
  signal.throwIfAborted();
  return new Promise((complete) => {
    execFile(
      codexBinary(),
      commands[action],
      {
        cwd: home,
        env: codexEnvironment(
          home,
          action === 'login' ? 'browser-login' : 'isolated',
        ),
        shell: false,
        windowsHide: true,
        signal,
        killSignal: 'SIGKILL',
        timeout: action === 'login' ? 5 * 60_000 : 15_000,
        maxBuffer: 64 * 1024,
      },
      (error, _stdout, stderr) => {
        if (!error) {
          complete({
            status: action === 'logout' ? 'signed-out' : 'signed-in',
          });
        } else if (
          action === 'status' &&
          error.code === 1 &&
          /^Not logged in\s*$/m.test(stderr)
        ) {
          // The CLI also exits with 1 for configuration and credential read errors.
          complete({ status: 'signed-out' });
        } else if (error.killed && !signal.aborted) {
          complete(
            failure('Codex account request timed out. Please try again.'),
          );
        } else {
          complete(requestFailure(signal));
        }
      },
    );
  });
}

export class CodexAccount {
  private active:
    | {
        action: Command;
        controller: AbortController;
        result: Promise<CodexAccountResult>;
      }
    | undefined;
  private disposed = false;

  async run(action: CodexAccountAction): Promise<CodexAccountResult> {
    if (this.disposed) return failure('Codex account is unavailable.');
    if (action === 'cancel') {
      if (!this.active)
        return failure('No Codex account request is in progress.');
      this.active.controller.abort();
      return this.active.result;
    }
    if (action === 'status' && this.active?.action === 'status')
      return this.active.result;
    if (this.active)
      return failure('Another Codex account request is in progress.');

    const controller = new AbortController();
    const result = execute(action, controller.signal).catch(() =>
      requestFailure(controller.signal),
    );
    this.active = { action, controller, result };
    try {
      return await result;
    } finally {
      this.active = undefined;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.active?.controller.abort();
  }
}
