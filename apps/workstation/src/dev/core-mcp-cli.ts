import type { McpRuntimeDescriptor } from '@agent-music/contracts';
import { createInterface } from 'node:readline/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { MusicCoreRuntime } from '../core/runtime/index.js';
import {
  CORE_MCP_CLI_USAGE,
  TerminalGenerationPlanConfirmation,
  TerminalScopeExtensionConfirmation,
  parseCoreMcpCliOptions,
  type CoreMcpCliOptions,
  type CoreMcpCliTerminalPort,
} from './core-mcp-cli-support.js';

export interface CoreMcpCliRuntime {
  readonly descriptor: McpRuntimeDescriptor;
  close(): Promise<void>;
}

class NodeCoreMcpCliTerminal implements CoreMcpCliTerminalPort {
  private readonly readline = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  private closed = false;

  public question(prompt: string, signal?: AbortSignal): Promise<string> {
    return signal === undefined
      ? this.readline.question(prompt)
      : this.readline.question(prompt, { signal });
  }

  public write(text: string): void {
    process.stdout.write(text);
  }

  public close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.readline.close();
  }
}

const closeRuntimeResources = async (
  runtime: MusicCoreRuntime | undefined,
  terminal: CoreMcpCliTerminalPort,
): Promise<void> => {
  const errors: unknown[] = [];
  if (runtime !== undefined) {
    try {
      await runtime.close();
    } catch (error) {
      errors.push(error);
    }
  }
  terminal.close();

  if (errors.length === 1) {
    throw errors[0] instanceof Error
      ? errors[0]
      : new Error('Core MCP CLI cleanup failed', { cause: errors[0] });
  }
  if (errors.length > 1) {
    throw new AggregateError(errors, 'Core MCP CLI cleanup failed');
  }
};

const claudeCodeCommand = (descriptor: McpRuntimeDescriptor): string =>
  `claude mcp add --transport http agent-music ${descriptor.endpoint} --header "Authorization: Bearer ${descriptor.instanceToken}"`;

export const runCoreMcpCli = async (
  options: CoreMcpCliOptions,
  terminal: CoreMcpCliTerminalPort,
): Promise<CoreMcpCliRuntime> => {
  const runtime = new MusicCoreRuntime({
    runtimeDirectory: options.runtimeDirectory,
    generationPlanConfirmation: new TerminalGenerationPlanConfirmation(
      terminal,
    ),
    scopeExtensionConfirmation: new TerminalScopeExtensionConfirmation(
      terminal,
    ),
  });
  try {
    const opened = await runtime.project.openProject(options.projectPath);
    if (opened.state !== 'ready') {
      throw new Error(
        'Project Current must be ready before starting the MCP server',
      );
    }
    const descriptor = await runtime.start();
    terminal.write(
      [
        '',
        'Music Core MCP ready',
        `Project: ${options.projectPath}`,
        `Project ID: ${opened.projectId}`,
        `Endpoint: ${descriptor.endpoint}`,
        `Instance Token: ${descriptor.instanceToken}`,
        '',
        'Claude Code:',
        claudeCodeCommand(descriptor),
        '',
        'Press Ctrl+C to stop.',
        '',
      ].join('\n'),
    );

    let closed = false;
    return {
      descriptor,
      close: async () => {
        if (closed) {
          return;
        }
        closed = true;
        await closeRuntimeResources(runtime, terminal);
      },
    };
  } catch (error) {
    try {
      await closeRuntimeResources(runtime, terminal);
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        'Core MCP CLI startup and cleanup failed',
        { cause: cleanupError },
      );
    }
    throw error;
  }
};

const runMain = async (): Promise<void> => {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    process.stdout.write(`${CORE_MCP_CLI_USAGE}\n`);
    return;
  }

  const options = parseCoreMcpCliOptions(process.argv.slice(2));
  const terminal = new NodeCoreMcpCliTerminal();
  const runtime = await runCoreMcpCli(options, terminal);
  let closing = false;
  const closeAndExit = async (exitCode: number): Promise<void> => {
    if (closing) {
      return;
    }
    closing = true;
    try {
      await runtime.close();
      process.exitCode = exitCode;
    } catch (error) {
      process.stderr.write(
        `${error instanceof Error ? error.message : 'Core MCP CLI cleanup failed'}\n`,
      );
      process.exitCode = 1;
    }
  };

  process.once('SIGINT', () => {
    void closeAndExit(0);
  });
  process.once('SIGTERM', () => {
    void closeAndExit(0);
  });
};

const executablePath = process.argv[1];
if (
  executablePath !== undefined &&
  import.meta.url === pathToFileURL(resolve(executablePath)).href
) {
  runMain().catch((error: unknown) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : 'Core MCP CLI failed'}\n`,
    );
    process.exitCode = 1;
  });
}
