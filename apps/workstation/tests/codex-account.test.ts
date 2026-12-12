import type { ExecFileException, ExecFileOptions } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CodexAccount } from '../src/main/codex-account.js';

const cli = vi.hoisted(() =>
  vi.fn<
    (
      file: string,
      args: string[],
      options: ExecFileOptions,
      done: (
        error: ExecFileException | null,
        stdout: string,
        stderr: string,
      ) => void,
    ) => void
  >(),
);
vi.mock('node:child_process', () => ({ execFile: cli }));
vi.mock('@agent-music/agent', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@agent-music/agent')>()),
  codexBinary: () => 'bundled-codex',
}));

const { execFile } =
  await vi.importActual<typeof import('node:child_process')>(
    'node:child_process',
  );
let root: string;
let account: CodexAccount;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'music account '));
  vi.stubEnv('AGENT_MUSIC_HOME', root);
  account = new CodexAccount();
  cli.mockImplementation((_file, _args, _options, done) => {
    done(null, 'secret', 'secret');
  });
});

afterEach(async () => {
  account.dispose();
  vi.unstubAllEnvs();
  cli.mockReset();
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
});

it('uses the bundled CLI and isolated file credentials for status, browser sign-in and sign-out', async () => {
  const home = join(root, 'codex');
  const store = ['-c', 'cli_auth_credentials_store="file"'];
  vi.stubEnv('OPENAI_API_KEY', 'do-not-inherit');
  vi.stubEnv('CODEX_API_KEY', 'do-not-inherit');
  vi.stubEnv('CODEX_HOME', 'terminal-codex');
  vi.stubEnv('MUSIC_API_KEY', 'do-not-inherit');
  const profile = {
    HOME: 'user-home',
    USERPROFILE: 'user-profile',
    APPDATA: 'user-roaming',
    LOCALAPPDATA: 'user-local',
  };
  for (const [key, value] of Object.entries(profile)) vi.stubEnv(key, value);
  expect(await account.run('status')).toEqual({ status: 'signed-in' });
  expect(await account.run('login')).toEqual({ status: 'signed-in' });
  expect(await account.run('logout')).toEqual({ status: 'signed-out' });
  expect((await stat(join(home, 'profile'))).isDirectory()).toBe(true);
  expect(cli.mock.calls.map(([, args]) => args)).toEqual([
    ['login', ...store, 'status'],
    ['login', ...store],
    ['logout', ...store],
  ]);
  expect(cli.mock.calls[1]?.[2].env).toMatchObject(profile);
  for (const [file, args, options] of cli.mock.calls) {
    expect(file).toBe('bundled-codex');
    expect(options.env?.CODEX_HOME).toBe(home);
    expect(options.env).not.toHaveProperty('OPENAI_API_KEY');
    expect(options.env).not.toHaveProperty('CODEX_API_KEY');
    expect(options.env).not.toHaveProperty('MUSIC_API_KEY');
    if (args.includes('status') || args.includes('logout')) {
      expect(options.env?.USERPROFILE).toBe(join(home, 'profile'));
    }
    expect(options).toMatchObject({
      cwd: home,
      shell: false,
      windowsHide: true,
    });
  }
});

it('distinguishes a missing login from a CLI failure without exposing diagnostics', async () => {
  const error = Object.assign(new Error('secret'), { code: 1 });
  cli.mockImplementationOnce((_file, _args, _options, done) => {
    done(error, 'secret', 'Not logged in\r\n');
  });
  cli.mockImplementationOnce((_file, _args, _options, done) => {
    done(error, 'secret', 'Failed to read secret');
  });
  cli.mockImplementationOnce(() => {
    throw new Error('secret');
  });
  expect(await account.run('status')).toEqual({ status: 'signed-out' });
  const failed = {
    status: 'error',
    message: 'Codex account request failed. Please try again.',
  };
  expect(await account.run('status')).toEqual(failed);
  expect(await account.run('login')).toEqual(failed);
});

// Run a harmless, waiting process instead of Codex to exercise Node's actual kill paths.
function waitForStop(timeout?: number) {
  cli.mockImplementationOnce((_file, _args, options, done) => {
    execFile(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 3000)'],
      {
        ...options,
        encoding: 'utf8',
        ...(timeout === undefined ? {} : { timeout }),
      },
      done,
    );
  });
}

it('rejects conflicting requests and allows retry after cancellation', async () => {
  waitForStop();
  const login = account.run('login');
  expect(await account.run('logout')).toEqual({
    status: 'error',
    message: 'Another Codex account request is in progress.',
  });
  await vi.waitFor(() => {
    expect(cli).toHaveBeenCalledTimes(1);
  });
  const cancelled = {
    status: 'error',
    message: 'Codex account request cancelled.',
  };
  expect(await account.run('cancel')).toEqual(cancelled);
  expect(await login).toEqual(cancelled);
  expect(await account.run('status')).toEqual({ status: 'signed-in' });
});

it('stops a timed-out CLI and releases the active request', async () => {
  waitForStop(50);
  expect(await account.run('status')).toEqual({
    status: 'error',
    message: 'Codex account request timed out. Please try again.',
  });
  expect(cli.mock.calls[0]?.[2].timeout).toBe(15_000);
  expect(await account.run('status')).toEqual({ status: 'signed-in' });
});

it('cancels before profile setup finishes without starting a process', async () => {
  const login = account.run('login');
  account.dispose();
  expect(await login).toEqual({
    status: 'error',
    message: 'Codex account request cancelled.',
  });
  expect(cli).not.toHaveBeenCalled();
});

it('stops the active login on window disposal and rejects further commands', async () => {
  waitForStop();
  const login = account.run('login');
  await vi.waitFor(() => {
    expect(cli).toHaveBeenCalledTimes(1);
  });
  account.dispose();
  account.dispose();
  expect(await login).toEqual({
    status: 'error',
    message: 'Codex account request cancelled.',
  });
  expect(await account.run('login')).toEqual({
    status: 'error',
    message: 'Codex account is unavailable.',
  });
  expect(cli).toHaveBeenCalledTimes(1);
});

it('shares one status lookup if the dialog opens during startup', async () => {
  const results = await Promise.all([
    account.run('status'),
    account.run('status'),
  ]);
  expect(results.map((result) => result.status)).toEqual([
    'signed-in',
    'signed-in',
  ]);
  expect(cli).toHaveBeenCalledTimes(1);
});
