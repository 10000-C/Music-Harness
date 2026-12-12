import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  TRACK_IDS,
  type CandidateId,
  type OperationId,
  type OperationView,
  type ProjectId,
  type TaskContextView,
  type TaskId,
} from '@agent-music/contracts';
import { describe, expect, it, onTestFinished } from 'vitest';

import { RuntimeDescriptorDiscovery } from '../../../../agent/src/mcp/runtime-descriptor.js';
import { TaskBootstrapper } from '../../../../agent/src/mcp/task-bootstrapper.js';
import {
  MusicCoreMcpHttpServer,
  type MusicCoreToolInvoker,
} from './music-core-mcp-server.js';
import { P0_MCP_TOOL_NAMES } from './music-core-tool-host.js';

const projectId = '11111111-1111-4111-8111-111111111111' as ProjectId;
const taskId = '22222222-2222-4222-8222-222222222222' as TaskId;
const candidateId = '33333333-3333-4333-8333-333333333333' as CandidateId;
const operationId = '44444444-4444-4444-8444-444444444444' as OperationId;
const taskContext: TaskContextView = {
  taskId,
  projectId,
  candidateId,
  baseRevision: 'abc123',
  scope: { type: 'wholeProject', trackIds: TRACK_IDS },
  scopeRevision: 2,
  state: 'editing',
  candidateState: 'active',
  allowedOperations: ['replaceScopedMusic', 'updateMusicalProperties'],
  trackIds: TRACK_IDS,
  createdAt: '2026-09-09T00:00:00.000Z',
};
const cancelled: OperationView = {
  operationId,
  type: 'generationPlan',
  state: 'cancelled',
  createdAt: taskContext.createdAt,
};

const startCore = async (
  call: MusicCoreToolInvoker['call'],
): Promise<TaskBootstrapper> => {
  const runtimeDirectory = await mkdtemp(join(tmpdir(), 'task-bootstrapper-'));
  const server = new MusicCoreMcpHttpServer({
    resolveProjectId: () => projectId,
    runtimeDirectory,
    toolHost: { listTools: () => P0_MCP_TOOL_NAMES, call },
  });
  onTestFinished(async () => {
    try {
      await server.stop();
    } finally {
      await rm(runtimeDirectory, { recursive: true, force: true });
    }
  });
  await server.start();
  return new TaskBootstrapper(new RuntimeDescriptorDiscovery(runtimeDirectory));
};

describe('TaskBootstrapper over authenticated Core MCP', () => {
  it('discovers Core on disk and reads the confirmed task', async () => {
    const bootstrapper = await startCore((name, input) => {
      expect(name).toBe('getTaskContext');
      expect(input).toEqual({ taskId });
      return Promise.resolve(taskContext);
    });

    await expect(
      bootstrapper.getTaskContext(
        projectId,
        taskId,
        new AbortController().signal,
      ),
    ).resolves.toEqual(taskContext);
  });

  it('cancels a pending operation by its ID', async () => {
    const bootstrapper = await startCore((name, input) => {
      expect(name).toBe('cancelOperation');
      expect(input).toEqual({ operationId });
      return Promise.resolve(cancelled);
    });

    await expect(
      bootstrapper.cancelOperation(
        projectId,
        operationId,
        new AbortController().signal,
      ),
    ).resolves.toEqual(cancelled);
  });

  it('returns the committed task when confirmation wins the cancellation race', async () => {
    const committed: OperationView = {
      ...cancelled,
      state: 'succeeded',
      result: { task: taskContext },
    };
    const bootstrapper = await startCore(() => Promise.resolve(committed));

    await expect(
      bootstrapper.cancelOperation(
        projectId,
        operationId,
        new AbortController().signal,
      ),
    ).resolves.toEqual(committed);
  });

  it('rejects a context with noncanonical tracks', async () => {
    const bootstrapper = await startCore(() =>
      Promise.resolve({ ...taskContext, trackIds: ['track.drums'] }),
    );

    await expect(
      bootstrapper.getTaskContext(
        projectId,
        taskId,
        new AbortController().signal,
      ),
    ).rejects.toThrow('Music Core returned an invalid Task bootstrap context');
  });

  it('rejects a successful operation with no task result', async () => {
    const bootstrapper = await startCore(() =>
      Promise.resolve({ ...cancelled, state: 'succeeded' }),
    );

    await expect(
      bootstrapper.cancelOperation(
        projectId,
        operationId,
        new AbortController().signal,
      ),
    ).rejects.toThrow('Music Core returned an invalid Operation result');
  });

  it('rejects tool errors instead of treating them as a task', async () => {
    const bootstrapper = await startCore(() =>
      Promise.reject(new Error('Task not active')),
    );

    await expect(
      bootstrapper.getTaskContext(
        projectId,
        taskId,
        new AbortController().signal,
      ),
    ).rejects.toThrow('Music Core returned an invalid Task bootstrap result');
  });

  it('propagates an in-flight abort to Core and preserves the reason', async () => {
    const controller = new AbortController();
    const reason = new Error('Invocation cancelled');
    let coreSignal: AbortSignal | undefined;
    const bootstrapper = await startCore((_name, _input, options) => {
      coreSignal = options?.signal;
      controller.abort(reason);
      return new Promise((resolve) => {
        coreSignal?.addEventListener(
          'abort',
          () => {
            resolve(taskContext);
          },
          { once: true },
        );
      });
    });

    await expect(
      bootstrapper.getTaskContext(projectId, taskId, controller.signal),
    ).rejects.toBe(reason);
    await expect.poll(() => coreSignal?.aborted).toBe(true);
  });
});
