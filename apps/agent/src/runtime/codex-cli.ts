import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { createInterface } from 'node:readline';
import type { McpRuntimeDescriptor } from '@agent-music/contracts';
import type { ActiveModel } from '../settings/index.js';
import { AgentWorkflowError } from '../workflow/agent-workflow.js';

export type CodexRunner = (
  turn: CodexTurn,
  signal: AbortSignal,
) => AsyncIterable<unknown>;

export interface CodexTurn {
  readonly home: string;
  readonly cwd: string;
  readonly threadId: string | undefined;
  readonly model: ActiveModel;
  readonly mcp: McpRuntimeDescriptor;
  readonly repairMode: boolean;
  readonly instructions: string;
  readonly prompt: string;
  readonly audioServer?: { endpoint: string; token: string } | undefined;
}

// Resolve the pinned package from both the Node service and the Electron bundle.
// Spawn its native binary directly so cancelling also terminates Codex on Windows.
export const codexBinary = (): string => {
  const agent = createRequire(
    createRequire(import.meta.url).resolve('@agent-music/agent'),
  );
  const cli = createRequire(agent.resolve('@openai/codex/package.json'));
  const platformPackage = cli.resolve(
    `@openai/codex-${process.platform}-${process.arch}/package.json`,
  );
  const os =
    process.platform === 'win32'
      ? 'pc-windows-msvc'
      : process.platform === 'darwin'
        ? 'apple-darwin'
        : 'unknown-linux-musl';
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
  // Electron resolves package metadata through ASAR, but the OS can only spawn the unpacked executable.
  const directory = dirname(platformPackage).replace(
    `${sep}app.asar${sep}node_modules${sep}`,
    `${sep}app.asar.unpacked${sep}node_modules${sep}`,
  );
  return join(
    directory,
    'vendor',
    `${arch}-${os}`,
    'bin',
    process.platform === 'win32' ? 'codex.exe' : 'codex',
  );
};

export const codexEnvironment = (
  home: string,
  mode: 'isolated' | 'browser-login' = 'isolated',
): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    'PATH',
    'SystemRoot',
    'WINDIR',
    'TEMP',
    'TMP',
    'TMPDIR',
    'LANG',
    'LC_ALL',
    'HTTPS_PROXY',
    'HTTP_PROXY',
    'ALL_PROXY',
    'SSL_CERT_FILE',
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  env.NO_PROXY = ['127.0.0.1', 'localhost', '::1', process.env.NO_PROXY]
    .filter(Boolean)
    .join(',');
  env.CODEX_HOME = home;
  if (mode === 'browser-login') {
    // The default browser inherits the CLI's profile paths when it starts.
    for (const key of [
      'HOME',
      'USERPROFILE',
      'APPDATA',
      'LOCALAPPDATA',
      'HOMEDRIVE',
      'HOMEPATH',
      'XDG_CONFIG_HOME',
      'XDG_DATA_HOME',
      'XDG_RUNTIME_DIR',
      'DISPLAY',
      'WAYLAND_DISPLAY',
      'DBUS_SESSION_BUS_ADDRESS',
    ]) {
      if (process.env[key]) env[key] = process.env[key];
    }
    return env;
  }
  env.HOME = env.USERPROFILE = join(home, 'profile');
  env.APPDATA = join(home, 'profile', 'AppData', 'Roaming');
  env.LOCALAPPDATA = join(home, 'profile', 'AppData', 'Local');
  return env;
};

const command = (turn: CodexTurn, originalAccount: boolean): string[] => {
  const args = [
    'exec',
    '--json',
    '--skip-git-repo-check',
    '--ignore-user-config',
    '--ignore-rules',
    '--sandbox',
    'read-only',
    '-c',
    'cli_auth_credentials_store="file"',
    '-c',
    'approval_policy="never"',
    '-c',
    'features.shell_tool=false',
    '-c',
    'features.skip_host_skill_discovery=true',
    '-c',
    'skills.include_instructions=false',
    '-c',
    'features.view_image=false',
    '-c',
    'web_search="disabled"',
    '-c',
    'features.multi_agent=false',
    '-c',
    `developer_instructions=${JSON.stringify(turn.instructions)}`,
    '-c',
    `mcp_servers.music.url=${JSON.stringify(turn.mcp.endpoint)}`,
    '-c',
    'mcp_servers.music.bearer_token_env_var="MUSIC_MCP_TOKEN"',
    '-c',
    'mcp_servers.music.default_tools_approval_mode="approve"',
    '-c',
    'mcp_servers.music.required=true',
  ];
  if (turn.audioServer) {
    args.push(
      '-c',
      `mcp_servers.listening={url=${JSON.stringify(turn.audioServer.endpoint)},bearer_token_env_var="MUSIC_AUDIO_TOKEN",default_tools_approval_mode="approve",required=true,tool_timeout_sec=100}`,
    );
    if (!turn.model) args.push('-m', 'gpt-6.3-astra');
  }
  if (turn.repairMode)
    args.push(
      '-c',
      'mcp_servers.music.disabled_tools=["requestScopeExtension"]',
    );
  // Codex pins the provider ID to the thread. Keep it stable across settings changes.
  if (originalAccount) args.push('-c', 'model_provider="openai"');
  else args.push('-c', 'model_provider="music"');
  if (turn.model) {
    // Use the running loopback server directly. --oss can start a model download.
    const auth =
      'engine' in turn.model
        ? 'requires_openai_auth=false'
        : 'env_key="MUSIC_API_KEY"';
    args.push(
      '-m',
      turn.model.model,
      '-c',
      `model_providers.music={name="music",base_url=${JSON.stringify(turn.model.endpoint)},${auth},wire_api="responses"}`,
    );
  } else if (!originalAccount) {
    args.push(
      '-c',
      'model_providers.music={name="OpenAI",requires_openai_auth=true,wire_api="responses"}',
    );
  }
  if (turn.threadId) args.push('resume', turn.threadId);
  return [...args, '-'];
};

export const codexFailure = (message: string) =>
  new AgentWorkflowError('AGENT_EXECUTION_FAILED', message);

export async function* runLocalCodex(
  turn: CodexTurn,
  signal: AbortSignal,
): AsyncGenerator {
  const env = codexEnvironment(turn.home);
  env.MUSIC_MCP_TOKEN = turn.mcp.instanceToken;
  if (turn.audioServer) env.MUSIC_AUDIO_TOKEN = turn.audioServer.token;
  if (turn.model && 'apiKey' in turn.model)
    env.MUSIC_API_KEY = turn.model.apiKey;
  await Promise.all(
    [turn.cwd, join(turn.home, 'profile')].map((path) =>
      mkdir(path, { recursive: true, mode: 0o700 }),
    ),
  );
  yield* invokeCodex(turn, signal, env, false);
}

async function* invokeCodex(
  turn: CodexTurn,
  signal: AbortSignal,
  env: NodeJS.ProcessEnv,
  originalAccount: boolean,
): AsyncGenerator {
  signal.throwIfAborted();
  const child = spawn(codexBinary(), command(turn, originalAccount), {
    cwd: turn.cwd,
    env,
    windowsHide: true,
    stdio: 'pipe',
  });
  const closed = new Promise<number | null>((resolve) => {
    child.once('error', () => {
      resolve(null);
    });
    child.once('close', resolve);
  });
  const stop = () => {
    child.kill('SIGKILL');
  };
  signal.addEventListener('abort', stop, { once: true });
  let diagnostic = '';
  let emitted = false;
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    diagnostic = (diagnostic + chunk).slice(-2048);
  });
  child.stdin.on('error', stop);
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  try {
    child.stdin.end(turn.prompt, 'utf8');
    for await (const line of lines) {
      if (!line.trim()) continue;
      emitted = true;
      yield JSON.parse(line) as unknown;
    }
    const code = await closed;
    if (signal.aborted || code === 0) return;
    // Earlier account threads used Codex's built-in ID. A rejected resume happens before any model call.
    if (
      !emitted &&
      !originalAccount &&
      turn.threadId &&
      diagnostic.includes(
        "Cannot change this thread's model provider from `openai` to `music`",
      )
    ) {
      if (turn.model)
        throw codexFailure(
          'This older chat requires Codex Account. Start a new chat to use another provider.',
        );
      yield* invokeCodex(turn, signal, env, true);
      return;
    }
    throw codexFailure(
      'Codex CLI failed. Check the isolated login or the Responses API settings.',
    );
  } finally {
    signal.removeEventListener('abort', stop);
    lines.close();
    if (child.exitCode === null && child.signalCode === null) stop();
    await closed;
  }
}
