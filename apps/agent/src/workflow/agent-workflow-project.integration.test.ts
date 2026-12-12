import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import {
  TRACK_IDS,
  type AgentExecutionId,
  type AgentSessionId,
  type CandidateId,
  type OperationId,
  type TaskId,
} from '@agent-music/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { CandidateCleanupManager } from '../../../workstation/src/core/candidate/candidate-cleanup.js';
import { CandidateGitRepository } from '../../../workstation/src/core/candidate/candidate-repository.js';
import { CandidateTransaction } from '../../../workstation/src/core/candidate/candidate-transaction.js';
import { CompositionPipeline } from '../../../workstation/src/core/composition/index.js';
import { MusicCoreMcpHttpServer } from '../../../workstation/src/core/mcp/music-core-mcp-server.js';
import { MusicCoreToolHost } from '../../../workstation/src/core/mcp/music-core-tool-host.js';
import { ProjectFoundation } from '../../../workstation/src/core/project/project-foundation.js';
import { createTemporaryDirectory } from '../../../workstation/src/core/project/test-support.js';
import { TaskBootstrapper } from '../mcp/task-bootstrapper.js';
import { CodexAgentRuntimeFactory } from '../runtime/codex-agent-factory.js';
import { AgentWorkflow } from './agent-workflow.js';
import { runWorkflow, startFakeResponses } from './workflow-test-support.js';

const execFileAsync = promisify(execFile);
const candidateId = '70000000-0000-4000-8000-000000000001' as CandidateId;
const firstTaskId = '70000000-0000-4000-8000-000000000002' as TaskId;
const secondTaskId = '70000000-0000-4000-8000-000000000003' as TaskId;
const thirdTaskId = '70000000-0000-4000-8000-000000000004' as TaskId;
const executionId = '70000000-0000-4000-8000-000000000010' as AgentExecutionId;
const generationOperationId =
  '70000000-0000-4000-8000-000000000020' as OperationId;
const firstSessionId = '70000000-0000-4000-8000-000000000011' as AgentSessionId;
const secondSessionId =
  '70000000-0000-4000-8000-000000000012' as AgentSessionId;

const mcpServers: MusicCoreMcpHttpServer[] = [];
const tempDirectories: string[] = [];
const foundations: ProjectFoundation[] = [];

const git = async (path: string, ...args: string[]): Promise<string> =>
  (
    await execFileAsync('git', ['-C', path, ...args], {
      encoding: 'utf8',
      windowsHide: true,
    })
  ).stdout.trim();

const makeStorageRoot = async (): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), 'project-workflow-session-'));
  tempDirectories.push(directory);
  return directory;
};

afterEach(async () => {
  await Promise.all(mcpServers.splice(0).map((server) => server.stop()));
  await Promise.all(
    foundations.splice(0).map((foundation) => foundation.closeProject()),
  );
  await Promise.all(
    tempDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('AgentWorkflow full project acceptance', { concurrent: false }, () => {
  it('runs first generation and a confirmed local edit through real MCP/A3/A2/Git while Current stays unchanged', async () => {
    const parent = await createTemporaryDirectory('agent-project-e2e-');
    tempDirectories.push(parent);
    const projectPath = join(parent, 'Agent 整路径工程');
    const foundation = new ProjectFoundation();
    foundations.push(foundation);
    const opened = await foundation.createProject(projectPath);
    const initialMain = opened.currentRevision;
    const initialCurrentAbc = await readFile(
      join(projectPath, 'composition.abc'),
      'utf8',
    );
    const repository = new CandidateGitRepository();
    const transaction = new CandidateTransaction({
      project: foundation,
      composition: new CompositionPipeline(),
      repository,
      cleanup: new CandidateCleanupManager(repository),
      createId: (() => {
        const ids = [candidateId, firstTaskId, secondTaskId, thirdTaskId];
        return () => ids.shift() ?? '70000000-0000-4000-8000-000000000099';
      })(),
      now: () => '2026-09-09T00:00:00.000Z',
    });
    const toolHost = new MusicCoreToolHost({
      agent: transaction,
      control: transaction,
      generationPlanConfirmation: {
        request: () => Promise.resolve('approved'),
      },
      scopeExtensionConfirmation: {
        request: () => Promise.resolve('approved'),
      },
    });
    const runtimeDirectory = await makeStorageRoot();
    const mcpServer = new MusicCoreMcpHttpServer({
      resolveProjectId: () => opened.projectId,
      runtimeDirectory,
      toolHost,
      control: transaction,
      createToken: () => 'project-e2e-token',
    });
    mcpServers.push(mcpServer);
    const descriptor = await mcpServer.start();
    const fake = await startFakeResponses([
      {
        toolCall: {
          name: 'submitGenerationPlan',
          arguments: {
            operationId: generationOperationId,
            summary: 'Create a one-bar drum note.',
            scope: { type: 'wholeProject', trackIds: TRACK_IDS },
          },
        },
      },
      {
        toolCall: {
          name: 'getOperation',
          arguments: { operationId: generationOperationId },
        },
      },
      {
        toolCall: {
          name: 'getOperation',
          arguments: { operationId: generationOperationId },
        },
      },
      {
        toolCall: {
          name: 'replaceScopedMusic',
          arguments: {
            envelope: {
              taskId: firstTaskId,
              projectId: opened.projectId,
              candidateId,
              baseRevision: initialMain,
              expectedScopeRevision: 0,
            },
            replacements: [{ trackId: 'track.drums', abc: 'C4' }],
          },
        },
      },
      {
        toolCall: {
          name: 'getOperation',
          arguments: { operationId: generationOperationId },
        },
      },
      {
        toolCall: {
          name: 'finishTask',
          arguments: {
            taskId: firstTaskId,
            projectId: opened.projectId,
            candidateId,
            baseRevision: initialMain,
            expectedScopeRevision: 0,
          },
        },
      },
      { text: 'Candidate generated.' },
    ]);
    const settings = {
      getActiveModelConfig: () =>
        Promise.resolve({
          id: 'project-e2e',
          endpoint: fake.endpoint,
          apiKey: 'project-e2e-key',
          model: 'project-test-model',
        }),
      getMaxRepairAttempts: () => Promise.resolve(2),
    };
    const descriptors = { read: () => Promise.resolve(descriptor) };
    const workflow = new AgentWorkflow({
      runtimeFactory: new CodexAgentRuntimeFactory({
        settings,
        descriptors,
        storageRoot: join(await makeStorageRoot(), 'sessions'),
      }),
      taskBootstrap: new TaskBootstrapper(descriptors),
      rollback: transaction,
      settings,
      createExecutionId: () => executionId,
    });

    const firstEvents = await runWorkflow(workflow, {
      projectId: opened.projectId,
      sessionId: firstSessionId,
      text: 'Create a one-bar idea.',
    });

    const worktreePath = join(
      projectPath,
      '.agent-music',
      'worktrees',
      candidateId,
    );
    const firstCandidateAbc = await readFile(
      join(worktreePath, 'composition.abc'),
      'utf8',
    );
    const firstCheckpoint = await git(worktreePath, 'rev-parse', 'HEAD');
    expect(firstEvents.at(-1)?.type).toBe('agent.executionCompleted');
    expect(firstCandidateAbc).toContain('[V:track.drums] C4 |');
    expect(firstCheckpoint).not.toBe(initialMain);
    expect(await git(projectPath, 'rev-parse', 'main')).toBe(initialMain);
    expect(await readFile(join(projectPath, 'composition.abc'), 'utf8')).toBe(
      initialCurrentAbc,
    );
    await expect(transaction.getTaskContext(firstTaskId)).rejects.toMatchObject(
      {
        code: 'TASK_NOT_ACTIVE',
      },
    );

    const secondTask = await transaction.startTask({
      projectId: opened.projectId,
      scope: { type: 'wholeProject', trackIds: ['track.drums'] },
    });
    expect(secondTask.taskId).toBe(secondTaskId);
    const secondFake = await startFakeResponses([
      {
        toolCall: {
          name: 'replaceScopedMusic',
          arguments: {
            envelope: {
              taskId: secondTaskId,
              projectId: opened.projectId,
              candidateId,
              baseRevision: initialMain,
              expectedScopeRevision: 0,
            },
            replacements: [{ trackId: 'track.drums', abc: 'D4' }],
          },
        },
      },
      {
        toolCall: {
          name: 'finishTask',
          arguments: {
            taskId: secondTaskId,
            projectId: opened.projectId,
            candidateId,
            baseRevision: initialMain,
            expectedScopeRevision: 0,
          },
        },
      },
      { text: 'Local edit finished.' },
    ]);
    const secondSettings = {
      getActiveModelConfig: () =>
        Promise.resolve({
          id: 'project-e2e-local',
          endpoint: secondFake.endpoint,
          apiKey: 'project-e2e-local-key',
          model: 'project-test-model',
        }),
      getMaxRepairAttempts: () => Promise.resolve(2),
    };
    const secondWorkflow = new AgentWorkflow({
      runtimeFactory: new CodexAgentRuntimeFactory({
        settings: secondSettings,
        descriptors,
        storageRoot: join(await makeStorageRoot(), 'sessions'),
      }),
      taskBootstrap: new TaskBootstrapper(descriptors),
      rollback: transaction,
      settings: secondSettings,
      createExecutionId: () => executionId,
    });
    const secondEvents = await runWorkflow(secondWorkflow, {
      projectId: opened.projectId,
      sessionId: secondSessionId,
      task: { taskId: secondTaskId, candidateId },
      text: 'Change the confirmed drum part.',
    });

    const secondCandidateAbc = await readFile(
      join(worktreePath, 'composition.abc'),
      'utf8',
    );
    const secondCheckpoint = await git(worktreePath, 'rev-parse', 'HEAD');
    expect(secondEvents.at(-1)?.type).toBe('agent.executionCompleted');
    expect(secondCandidateAbc).toContain('[V:track.drums] D4 |');
    expect(secondCheckpoint).not.toBe(firstCheckpoint);
    expect(await git(projectPath, 'rev-parse', 'main')).toBe(initialMain);
    expect(await readFile(join(projectPath, 'composition.abc'), 'utf8')).toBe(
      initialCurrentAbc,
    );
    expect(JSON.stringify(secondFake.requests[0])).toContain(
      `baseRevision: ${initialMain}`,
    );
    expect(JSON.stringify(secondFake.requests[0])).toContain(
      'expectedScopeRevision: 0',
    );

    const thirdTask = await transaction.startTask({
      projectId: opened.projectId,
      scope: { type: 'wholeProject', trackIds: ['track.drums'] },
    });
    expect(thirdTask.taskId).toBe(thirdTaskId);
    const thirdFake = await startFakeResponses([
      {
        toolCall: {
          name: 'replaceScopedMusic',
          arguments: {
            envelope: {
              taskId: thirdTaskId,
              projectId: opened.projectId,
              candidateId,
              baseRevision: initialMain,
              expectedScopeRevision: 0,
            },
            replacements: [{ trackId: 'track.drums', abc: 'E4' }],
          },
        },
      },
    ]);
    const thirdSettings = {
      getActiveModelConfig: () =>
        Promise.resolve({
          id: 'project-e2e-failure',
          endpoint: thirdFake.endpoint,
          apiKey: 'project-e2e-failure-key',
          model: 'project-test-model',
        }),
      getMaxRepairAttempts: () => Promise.resolve(2),
    };
    const thirdWorkflow = new AgentWorkflow({
      runtimeFactory: new CodexAgentRuntimeFactory({
        settings: thirdSettings,
        descriptors,
        storageRoot: join(await makeStorageRoot(), 'sessions'),
      }),
      taskBootstrap: new TaskBootstrapper(descriptors),
      rollback: transaction,
      settings: thirdSettings,
      createExecutionId: () => executionId,
    });
    const thirdEvents = await runWorkflow(thirdWorkflow, {
      projectId: opened.projectId,
      sessionId: '70000000-0000-4000-8000-000000000013' as AgentSessionId,
      task: { taskId: thirdTaskId, candidateId },
      text: 'Make one more confirmed drum change.',
    });

    const rolledBackAbc = await readFile(
      join(worktreePath, 'composition.abc'),
      'utf8',
    );
    expect(thirdFake.requests[1]?.input).toContainEqual(
      expect.objectContaining({
        type: 'function_call_output',
        call_id: 'call_1',
      }),
    );
    expect(thirdEvents.at(-1)).toMatchObject({
      type: 'agent.executionFailed',
      code: 'AGENT_EXECUTION_FAILED',
    });
    expect(rolledBackAbc).toBe(secondCandidateAbc);
    expect(rolledBackAbc).toContain('[V:track.drums] D4 |');
    expect(rolledBackAbc).not.toContain('[V:track.drums] E4 |');
    expect(await git(worktreePath, 'rev-parse', 'HEAD')).toBe(secondCheckpoint);
    expect(await git(projectPath, 'rev-parse', 'main')).toBe(initialMain);
    await expect(transaction.getTaskContext(thirdTaskId)).rejects.toMatchObject(
      {
        code: 'TASK_NOT_ACTIVE',
      },
    );
  }, 120_000);
});
