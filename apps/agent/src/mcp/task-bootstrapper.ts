import {
  TRACK_IDS,
  isTaskScope,
  type McpRuntimeDescriptor,
  type OperationId,
  type OperationView,
  type ProjectId,
  type TaskContextView,
  type TaskId,
} from '@agent-music/contracts';

import { Client, StreamableHTTPClientTransport } from './mcp-sdk-runtime.js';

export interface TaskBootstrapDescriptorPort {
  read(): Promise<McpRuntimeDescriptor>;
}

export class TaskBootstrapError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'TaskBootstrapError';
  }
}

type ControlRequest =
  | { readonly name: 'getTaskContext'; readonly arguments: { taskId: TaskId } }
  | {
      readonly name: 'cancelOperation';
      readonly arguments: { operationId: OperationId };
    };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasCanonicalTrackIds = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.length === TRACK_IDS.length &&
  TRACK_IDS.every((trackId, index) => value[index] === trackId);

const isPendingScopeExtension = (value: unknown): boolean =>
  isRecord(value) &&
  typeof value.operationId === 'string' &&
  typeof value.taskId === 'string' &&
  typeof value.requestId === 'string' &&
  typeof value.fromScopeRevision === 'number' &&
  Number.isInteger(value.fromScopeRevision) &&
  value.fromScopeRevision >= 0 &&
  isTaskScope(value.requestedScope) &&
  typeof value.createdAt === 'string';

const isTaskContextView = (value: unknown): value is TaskContextView =>
  isRecord(value) &&
  typeof value.taskId === 'string' &&
  typeof value.projectId === 'string' &&
  typeof value.candidateId === 'string' &&
  typeof value.baseRevision === 'string' &&
  value.baseRevision.length > 0 &&
  isTaskScope(value.scope) &&
  typeof value.scopeRevision === 'number' &&
  Number.isInteger(value.scopeRevision) &&
  value.scopeRevision >= 0 &&
  (value.state === 'editing' || value.state === 'validating') &&
  (value.candidateState === 'active' ||
    value.candidateState === 'ready' ||
    value.candidateState === 'accepting' ||
    value.candidateState === 'stale') &&
  Array.isArray(value.allowedOperations) &&
  value.allowedOperations.every(
    (operation) =>
      operation === 'replaceScopedMusic' ||
      operation === 'updateMusicalProperties' ||
      operation === 'resizeComposition' ||
      operation === 'updateTrackSound' ||
      operation === 'updateTrackMix' ||
      operation === 'setTrackEffects',
  ) &&
  hasCanonicalTrackIds(value.trackIds) &&
  typeof value.createdAt === 'string' &&
  (value.pendingScopeExtension === undefined ||
    isPendingScopeExtension(value.pendingScopeExtension));

const parseTextResult = (result: unknown): unknown => {
  if (
    !isRecord(result) ||
    result.isError === true ||
    !Array.isArray(result.content)
  ) {
    throw new TaskBootstrapError(
      'Music Core returned an invalid Task bootstrap result',
    );
  }
  const text = result.content.find(
    (item): item is { readonly type: 'text'; readonly text: string } =>
      isRecord(item) && item.type === 'text' && typeof item.text === 'string',
  );
  if (text === undefined) {
    throw new TaskBootstrapError(
      'Music Core returned an invalid Task bootstrap result',
    );
  }
  try {
    return JSON.parse(text.text);
  } catch {
    throw new TaskBootstrapError(
      'Music Core returned an invalid Task bootstrap result',
    );
  }
};

const isOperationView = (value: unknown): value is OperationView => {
  if (
    !isRecord(value) ||
    typeof value.operationId !== 'string' ||
    (value.type !== 'generationPlan' && value.type !== 'scopeExtension') ||
    typeof value.createdAt !== 'string'
  ) {
    return false;
  }
  switch (value.state) {
    case 'pending':
      return value.type === 'generationPlan'
        ? typeof value.summary === 'string' && isTaskScope(value.scope)
        : value.request === undefined || isPendingScopeExtension(value.request);
    case 'succeeded':
      return isRecord(value.result) && isTaskContextView(value.result.task);
    case 'rejected':
    case 'cancelled':
      return true;
    case 'failed':
      return (
        isRecord(value.error) &&
        typeof value.error.code === 'string' &&
        typeof value.error.message === 'string'
      );
    default:
      return false;
  }
};

export class TaskBootstrapper {
  public constructor(
    private readonly descriptors: TaskBootstrapDescriptorPort,
  ) {}

  public async getTaskContext(
    projectId: ProjectId,
    taskId: TaskId,
    signal: AbortSignal,
  ): Promise<TaskContextView> {
    const context = await this.call(
      { name: 'getTaskContext', arguments: { taskId } },
      signal,
    );
    if (
      !isTaskContextView(context) ||
      context.projectId !== projectId ||
      context.taskId !== taskId
    ) {
      throw new TaskBootstrapError(
        'Music Core returned an invalid Task bootstrap context',
      );
    }
    return context;
  }

  public async cancelOperation(
    projectId: ProjectId,
    operationId: OperationId,
    signal: AbortSignal,
  ): Promise<OperationView> {
    const operation = await this.call(
      { name: 'cancelOperation', arguments: { operationId } },
      signal,
    );
    if (
      !isOperationView(operation) ||
      operation.operationId !== operationId ||
      (operation.state === 'succeeded' &&
        operation.result.task.projectId !== projectId)
    ) {
      throw new TaskBootstrapError(
        'Music Core returned an invalid Operation result',
      );
    }
    return operation;
  }

  private async call(
    request: ControlRequest,
    signal: AbortSignal,
  ): Promise<unknown> {
    signal.throwIfAborted();
    const descriptor = await this.descriptors.read();
    signal.throwIfAborted();
    const client = new Client({
      name: 'agent-music-workstation-agent',
      version: '1.0.0',
    });
    const transport = new StreamableHTTPClientTransport(
      new URL(descriptor.endpoint),
      {
        requestInit: {
          headers: { Authorization: `Bearer ${descriptor.instanceToken}` },
        },
      },
    );
    try {
      await client.connect(transport, { signal });
      const { tools } = await client.listTools(undefined, { signal });
      if (!tools.some((tool) => tool.name === request.name)) {
        throw new TaskBootstrapError(
          `Music Core does not expose ${request.name}`,
        );
      }
      return parseTextResult(
        await client.callTool(request, undefined, { signal }),
      );
    } catch (error) {
      signal.throwIfAborted();
      throw error;
    } finally {
      // Closing the client alone leaves the session registered in Core.
      await transport.terminateSession().catch(() => undefined);
      await client.close();
    }
  }
}
