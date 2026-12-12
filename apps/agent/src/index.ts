import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';

import type { AgentExecutionId, AgentSessionId } from '@agent-music/contracts';

import type { AgentLogger } from './logging/index.js';
import type { AgentDiagnostics } from './diagnostics/index.js';
import { RuntimeDescriptorDiscovery } from './mcp/runtime-descriptor.js';
import { TaskBootstrapper } from './mcp/task-bootstrapper.js';
import type { CodexRunner } from './runtime/codex-cli.js';
export type { CodexRunner, CodexTurn } from './runtime/codex-cli.js';
import { CodexAgentRuntimeFactory } from './runtime/index.js';
import { CodexSessions, SessionRegistry } from './session/index.js';
import { AgentService } from './service/index.js';
import { AgentSettingsStore, type ActiveModel } from './settings/index.js';
import { AgentWorkflow, type TaskRollbackPort } from './workflow/index.js';

export {
  AgentProcessEntrypoint,
  type AgentProcessEventSink,
  type AgentProcessServicePort,
} from './process/index.js';
export {
  createFileAgentLogger,
  describeError,
  noopAgentLogger,
  type AgentLogger,
  type FileAgentLoggerOptions,
} from './logging/index.js';
export {
  InMemoryDiagnostics,
  createFileAgentDiagnostics,
  noopAgentDiagnostics,
  type DiagnosticRecord,
  type AgentDiagnosticEvent,
  type AgentDiagnostics,
  type DiagnosticExecution,
  type ReportedUsage,
} from './diagnostics/index.js';
export {
  HttpTaskRollback,
  HttpTaskRollbackError,
  RuntimeDescriptorDiscovery,
  RuntimeDescriptorError,
} from './mcp/index.js';
export type { HttpTaskRollbackDependencies } from './mcp/index.js';
export { AgentService, AgentServiceError } from './service/index.js';
export type {
  AgentConversationReader,
  AgentServiceDependencies,
  AgentServiceErrorCode,
  AgentServiceSessionPort,
  AgentServiceWorkflowPort,
} from './service/index.js';
export { codexBinary, codexEnvironment } from './runtime/codex-cli.js';
export { AgentSettingsStore, AgentSettingsError } from './settings/index.js';
export type { TaskRollbackPort } from './workflow/index.js';
export type {
  AgentModelConfig,
  AgentSettings,
  AgentSettingsErrorCode,
} from './settings/index.js';

export interface AgentServicePaths {
  readonly settingsPath: string;
  readonly sessionIndexPath: string;
  readonly sessionStorageRoot: string;
  readonly runtimeDirectory: string;
}

/**
 * The execution-affecting subset read from Agent settings. A frozen in-memory
 * implementation lets an evaluation pin model and repair policy without
 * writing into a user's settings file.
 */
export interface AgentExecutionSettingsPort {
  getActiveModelConfig(): Promise<ActiveModel>;
  getMaxRepairAttempts(): Promise<number>;
}

export interface AgentDiagnosticsOptions {
  readonly diagnostics: AgentDiagnostics;
  readonly createInvocationId?: () => string;
}

export interface CreateAgentServiceOptions {
  readonly paths: AgentServicePaths;
  readonly rollback: TaskRollbackPort;
  readonly executionSettings?: AgentExecutionSettingsPort;
  readonly runCodex?: CodexRunner;
  readonly diagnostics?: AgentDiagnosticsOptions;
  readonly createSessionId?: () => AgentSessionId;
  readonly createExecutionId?: () => AgentExecutionId;
  readonly now?: () => string;
  readonly logger?: AgentLogger;
}

const defaultCreateSessionId = (): AgentSessionId =>
  randomUUID() as AgentSessionId;
const defaultCreateExecutionId = (): AgentExecutionId =>
  randomUUID() as AgentExecutionId;
const defaultNow = (): string => new Date().toISOString();

export const createAgentService = (
  options: CreateAgentServiceOptions,
): AgentService => {
  const settings =
    options.executionSettings ??
    new AgentSettingsStore(options.paths.settingsPath);
  const sessions = new SessionRegistry({
    indexPath: options.paths.sessionIndexPath,
    createId: options.createSessionId ?? defaultCreateSessionId,
    now: options.now ?? defaultNow,
  });
  const descriptors = new RuntimeDescriptorDiscovery(
    options.paths.runtimeDirectory,
  );
  const conversations = new CodexSessions(options.paths.sessionStorageRoot);
  const runtimeFactory = new CodexAgentRuntimeFactory({
    settings,
    descriptors,
    storageRoot: options.paths.sessionStorageRoot,
    ...(options.runCodex ? { run: options.runCodex } : {}),
    codexHome: join(dirname(options.paths.settingsPath), 'codex'),
    ...(options.diagnostics === undefined
      ? {}
      : { diagnostics: options.diagnostics.diagnostics }),
  });
  const coreControl = new TaskBootstrapper(descriptors);
  const workflow = new AgentWorkflow({
    runtimeFactory,
    taskBootstrap: coreControl,
    operations: coreControl,
    rollback: options.rollback,
    settings,
    createExecutionId: options.createExecutionId ?? defaultCreateExecutionId,
    ...(options.diagnostics === undefined
      ? {}
      : {
          diagnostics: options.diagnostics.diagnostics,
          ...(options.diagnostics.createInvocationId === undefined
            ? {}
            : {
                createInvocationId: options.diagnostics.createInvocationId,
              }),
        }),
    ...(options.logger === undefined ? {} : { logger: options.logger }),
  });

  return new AgentService({
    sessions,
    workflow,
    readConversation: (sessionId) =>
      conversations.read(sessionId).then(({ messages }) => messages),
  });
};
