import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  TRACK_IDS,
  type AgentExecutionId,
  type AgentSessionId,
  type CandidateId,
  type OperationId,
  type ProjectId,
  type TaskContextView,
  type TaskId,
} from '@agent-music/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MusicCoreMcpHttpServer } from '../../../workstation/src/core/mcp/music-core-mcp-server.js';
import { P0_MCP_TOOL_NAMES } from '../../../workstation/src/core/mcp/music-core-tool-host.js';
import { TaskBootstrapper } from '../mcp/task-bootstrapper.js';
import { CodexAgentRuntimeFactory } from '../runtime/codex-agent-factory.js';
import { AgentWorkflow } from './agent-workflow.js';
import {
  modelToolNames,
  runWorkflow,
  startFakeResponses,
} from './workflow-test-support.js';

const projectId = '11111111-1111-4111-8111-111111111111' as ProjectId;
const sessionId = '22222222-2222-4222-8222-222222222222' as AgentSessionId;
const executionId = '33333333-3333-4333-8333-333333333333' as AgentExecutionId;
const candidateId = '44444444-4444-4444-8444-444444444444' as CandidateId;
const taskId = '55555555-5555-4555-8555-555555555555' as TaskId;
const operationId = '66666666-6666-4666-8666-666666666666' as OperationId;
const baseRevision = 'abc123';

const task: TaskContextView = {
  taskId,
  projectId,
  candidateId,
  baseRevision,
  scope: { type: 'wholeProject', trackIds: TRACK_IDS },
  scopeRevision: 0,
  state: 'editing',
  candidateState: 'active',
  allowedOperations: ['replaceScopedMusic', 'updateMusicalProperties'],
  trackIds: TRACK_IDS,
  createdAt: '2026-09-09T00:00:00.000Z',
};

const mcpServers: MusicCoreMcpHttpServer[] = [];
const tempDirectories: string[] = [];

const makeTempDirectory = async (): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), 'workflow-mcp-'));
  tempDirectories.push(directory);
  return directory;
};

afterEach(async () => {
  await Promise.all(mcpServers.splice(0).map((server) => server.stop()));
  await Promise.all(
    tempDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('AgentWorkflow + real Codex CLI + MCP', { timeout: 60_000 }, () => {
  it('reaches submitGenerationPlan and finishTask through Codex MCP calls', async () => {
    const fake = await startFakeResponses([
      {
        toolCall: {
          name: 'submitGenerationPlan',
          arguments: {
            operationId,
            summary: 'Generate one bar.',
            scope: { type: 'wholeProject', trackIds: TRACK_IDS },
          },
        },
      },
      {
        toolCall: {
          name: 'getOperation',
          arguments: { operationId },
        },
      },
      {
        toolCall: {
          name: 'finishTask',
          arguments: {
            taskId,
            projectId,
            candidateId,
            baseRevision,
            expectedScopeRevision: 0,
          },
        },
      },
      { text: 'Candidate is ready.' },
    ]);
    const toolCalls: string[] = [];
    const mcpServer = new MusicCoreMcpHttpServer({
      resolveProjectId: () => projectId,
      runtimeDirectory: await makeTempDirectory(),
      toolHost: {
        listTools: () => P0_MCP_TOOL_NAMES,
        call: (name) => {
          toolCalls.push(name);
          if (name === 'submitGenerationPlan') {
            return Promise.resolve({
              operationId,
              type: 'generationPlan',
              state: 'pending',
              createdAt: '2026-09-09T00:00:00.000Z',
              summary: 'Generate one bar.',
              scope: task.scope,
            });
          }
          if (name === 'getOperation') {
            return Promise.resolve({
              operationId,
              type: 'generationPlan',
              state: 'succeeded',
              createdAt: '2026-09-09T00:00:00.000Z',
              result: { task },
            });
          }
          if (name === 'finishTask') {
            return Promise.resolve({
              candidate: {
                candidateId,
                projectId,
                baseRevision,
                state: 'ready',
              },
              validation: { valid: true, issues: [] },
            });
          }
          return Promise.resolve(task);
        },
      },
      createToken: () => 'workflow-mcp-token',
    });
    mcpServers.push(mcpServer);
    const descriptor = await mcpServer.start();
    const storageRoot = join(await makeTempDirectory(), 'sessions');
    const settings = {
      getActiveModelConfig: () =>
        Promise.resolve({
          id: 'workflow-test',
          endpoint: fake.endpoint,
          apiKey: 'workflow-test-key',
          model: 'workflow-test-model',
        }),
      getMaxRepairAttempts: () => Promise.resolve(2),
    };
    const descriptors = { read: () => Promise.resolve(descriptor) };
    const workflow = new AgentWorkflow({
      runtimeFactory: new CodexAgentRuntimeFactory({
        settings,
        descriptors,
        storageRoot,
      }),
      taskBootstrap: new TaskBootstrapper(descriptors),
      rollback: { cancelTask: vi.fn().mockResolvedValue(undefined) },
      settings,
      createExecutionId: () => executionId,
    });
    const events = await runWorkflow(workflow, {
      projectId,
      sessionId,
      text: 'Create a one-bar idea.',
    });

    expect(toolCalls).toEqual([
      'submitGenerationPlan',
      'getOperation',
      'finishTask',
    ]);
    const activity = events.filter(
      (event) => event.type === 'agent.toolStatus',
    );
    expect(activity.map((event) => [event.toolName, event.status])).toEqual(
      toolCalls.flatMap((name) => [
        [name, 'running'],
        [name, 'succeeded'],
      ]),
    );
    expect(new Set(activity.map((event) => event.callId)).size).toBe(3);
    expect(activity[0]?.callId).toBe(activity[1]?.callId);
    expect(fake.requests).toHaveLength(4);
    expect(events).toContainEqual({
      type: 'agent.textDelta',
      projectId,
      sessionId,
      executionId,
      text: 'Candidate is ready.',
    });
    expect(events.at(-1)).toEqual({
      type: 'agent.executionCompleted',
      projectId,
      sessionId,
      executionId,
    });
  });
  it('mechanically bootstraps a confirmed Task through MCP before the first model call', async () => {
    const fake = await startFakeResponses([
      {
        toolCall: {
          name: 'finishTask',
          arguments: {
            taskId,
            projectId,
            candidateId,
            baseRevision,
            expectedScopeRevision: 0,
          },
        },
      },
      { text: 'Confirmed Task finished.' },
    ]);
    const toolCalls: string[] = [];
    const mcpServer = new MusicCoreMcpHttpServer({
      resolveProjectId: () => projectId,
      runtimeDirectory: await makeTempDirectory(),
      toolHost: {
        listTools: () => P0_MCP_TOOL_NAMES,
        call: (name) => {
          toolCalls.push(name);
          if (name === 'getTaskContext') {
            return Promise.resolve(task);
          }
          if (name === 'finishTask') {
            return Promise.resolve({
              candidate: {
                candidateId,
                projectId,
                baseRevision,
                state: 'ready',
              },
              validation: { valid: true, issues: [] },
            });
          }
          return Promise.resolve({ ok: true });
        },
      },
      createToken: () => 'workflow-bootstrap-token',
    });
    mcpServers.push(mcpServer);
    const descriptor = await mcpServer.start();
    const storageRoot = join(await makeTempDirectory(), 'sessions');
    const settings = {
      getActiveModelConfig: () =>
        Promise.resolve({
          id: 'workflow-bootstrap-test',
          endpoint: fake.endpoint,
          apiKey: 'workflow-bootstrap-key',
          model: 'workflow-test-model',
        }),
      getMaxRepairAttempts: () => Promise.resolve(2),
    };
    const descriptors = { read: () => Promise.resolve(descriptor) };
    const workflow = new AgentWorkflow({
      runtimeFactory: new CodexAgentRuntimeFactory({
        settings,
        descriptors,
        storageRoot,
      }),
      taskBootstrap: new TaskBootstrapper(descriptors),
      rollback: { cancelTask: vi.fn().mockResolvedValue(undefined) },
      settings,
      createExecutionId: () => executionId,
    });
    const events = await runWorkflow(workflow, {
      projectId,
      sessionId,
      task: { taskId, candidateId },
      text: 'Finish the confirmed local edit.',
    });

    expect(toolCalls).toEqual(['getTaskContext', 'finishTask']);
    expect(fake.requests).toHaveLength(2);
    const firstModelRequest = JSON.stringify(fake.requests[0]);
    expect(firstModelRequest).toContain(`baseRevision: ${baseRevision}`);
    expect(firstModelRequest).toContain('expectedScopeRevision: 0');
    expect(events.at(-1)?.type).toBe('agent.executionCompleted');
  });

  it('enters repair from a real finishTask result and removes Scope Extension from repair tools', async () => {
    const toolCalls: string[] = [];
    let finishCount = 0;
    const fake = await startFakeResponses(() => {
      if (finishCount === 2) return { text: 'Repair succeeded.' };
      // Codex can start another request before the workflow abort reaches the CLI.
      if (finishCount === 1 && toolCalls.at(-1) === 'finishTask') {
        return { text: 'Validation failed.' };
      }
      return {
        toolCall: {
          name: 'finishTask',
          arguments: {
            taskId,
            projectId,
            candidateId,
            baseRevision,
            expectedScopeRevision: 0,
          },
        },
      };
    });
    const mcpServer = new MusicCoreMcpHttpServer({
      resolveProjectId: () => projectId,
      runtimeDirectory: await makeTempDirectory(),
      toolHost: {
        listTools: () => P0_MCP_TOOL_NAMES,
        call: (name) => {
          toolCalls.push(name);
          if (name === 'getTaskContext') {
            return Promise.resolve(task);
          }
          if (name === 'finishTask') {
            finishCount += 1;
            return Promise.resolve({
              candidate: {
                candidateId,
                projectId,
                baseRevision,
                state: finishCount === 1 ? 'active' : 'ready',
              },
              validation:
                finishCount === 1
                  ? {
                      valid: false,
                      issues: [
                        { code: 'METER_MISMATCH', message: 'Repair the bar.' },
                      ],
                    }
                  : { valid: true, issues: [] },
            });
          }
          return Promise.resolve({ ok: true });
        },
      },
      createToken: () => 'workflow-repair-token',
    });
    mcpServers.push(mcpServer);
    const descriptor = await mcpServer.start();
    const storageRoot = join(await makeTempDirectory(), 'sessions');
    const settings = {
      getActiveModelConfig: () =>
        Promise.resolve({
          id: 'workflow-repair-test',
          endpoint: fake.endpoint,
          apiKey: 'workflow-repair-key',
          model: 'workflow-test-model',
        }),
      getMaxRepairAttempts: () => Promise.resolve(2),
    };
    const descriptors = { read: () => Promise.resolve(descriptor) };
    const rollback = vi.fn().mockResolvedValue(undefined);
    const workflow = new AgentWorkflow({
      runtimeFactory: new CodexAgentRuntimeFactory({
        settings,
        descriptors,
        storageRoot,
      }),
      taskBootstrap: new TaskBootstrapper(descriptors),
      rollback: { cancelTask: rollback },
      settings,
      createExecutionId: () => executionId,
    });
    const events = await runWorkflow(workflow, {
      projectId,
      sessionId,
      task: { taskId, candidateId },
      text: 'Validate this confirmed edit.',
    });

    expect(toolCalls).toEqual([
      'getTaskContext',
      'finishTask',
      'getTaskContext',
      'finishTask',
    ]);
    expect(modelToolNames(fake.requests[0])).toContain('requestScopeExtension');
    const repairRequest = fake.requests.at(-2);
    const repairTools = modelToolNames(repairRequest);
    expect(repairTools).not.toContain('requestScopeExtension');
    expect(repairTools).toContain('finishTask');
    expect(JSON.stringify(repairRequest)).toContain('Repair the bar.');
    expect(rollback).not.toHaveBeenCalled();
    expect(events.at(-1)?.type).toBe('agent.executionCompleted');
  });
});
