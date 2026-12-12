import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { AgentProcessEvent } from '@agent-music/contracts';
import {
  AgentProcessEntrypoint,
  HttpTaskRollback,
  RuntimeDescriptorDiscovery,
  createAgentService,
  createFileAgentLogger,
  createFileAgentDiagnostics,
  describeError,
} from '@agent-music/agent';

/**
 * Fork-able Agent process entry. Electron Main launches this file with
 * child_process.fork (running under Electron's embedded Node); it wires
 * the shared AgentProcessEntrypoint protocol state machine to the IPC
 * channel and composes the production AgentService with the HTTP rollback
 * port.
 */

/**
 * Shared user-level Agent Music home. The Core process publishes its MCP
 * runtime descriptor under the same root, so both sides must agree on the
 * override and the default.
 */
const agentMusicHome =
  process.env.AGENT_MUSIC_HOME ?? join(homedir(), '.agent-music');
const runtimeDirectory = join(agentMusicHome, 'runtime');

const logger = createFileAgentLogger({
  logPath: join(agentMusicHome, 'agent', 'logs', 'agent.log'),
});

// Last-resort handlers: without them an escaping error kills the child with the
// stack printed to a pipe the supervisor may already have closed, leaving the
// failure invisible in the UI and on disk alike.
process.on('uncaughtException', (error: Error) => {
  logger.error('agent process uncaught exception', {
    error: describeError(error),
  });
  process.exit(1);
});
process.on('unhandledRejection', (reason: unknown) => {
  logger.error('agent process unhandled rejection', {
    error: describeError(reason),
  });
  process.exit(1);
});

const emit = (event: AgentProcessEvent): void => {
  process.send?.(event);
  if (event.type === 'agent.process.stopped') {
    process.exit(0);
  }
  if (event.type === 'agent.process.fatal') {
    process.exit(1);
  }
};

const service = createAgentService({
  paths: {
    settingsPath: join(agentMusicHome, 'settings.json'),
    sessionIndexPath: join(agentMusicHome, 'agent', 'codex-session-index.json'),
    sessionStorageRoot: join(agentMusicHome, 'agent', 'codex-sessions'),
    runtimeDirectory,
  },
  rollback: new HttpTaskRollback({
    descriptors: new RuntimeDescriptorDiscovery(runtimeDirectory),
  }),
  logger,
  ...(process.env.AGENT_MUSIC_DIAGNOSTICS === '1'
    ? {
        diagnostics: {
          diagnostics: createFileAgentDiagnostics(
            join(agentMusicHome, 'agent', 'diagnostics', 'events.jsonl'),
          ),
          createInvocationId: randomUUID,
        },
      }
    : {}),
});

const entrypoint = new AgentProcessEntrypoint(service, emit, logger);

process.on('message', (message: unknown) => {
  void entrypoint.handle(message).catch(() => {
    // AgentProcessEntrypoint.handle only rejects on fatal protocol or
    // cleanup failures, both of which already emitted agent.process.fatal.
    process.exit(1);
  });
});

entrypoint.start();
