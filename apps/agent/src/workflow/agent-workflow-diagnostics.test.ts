import { isTerminalAgentEvent } from '@agent-music/contracts';
import type {
  AgentEvent,
  AgentExecutionId,
  AgentSessionId,
  ProjectId,
} from '@agent-music/contracts';
import { describe, expect, it } from 'vitest';

import {
  InMemoryDiagnostics,
  type DiagnosticExecution,
} from '../diagnostics/index.js';
import {
  AgentWorkflow,
  type AgentRuntimeFactoryPort,
  type AgentRuntimePort,
} from './agent-workflow.js';

const projectId = '11111111-1111-4111-8111-111111111111' as ProjectId;
const sessionId = '22222222-2222-4222-8222-222222222222' as AgentSessionId;
const executionId = '33333333-3333-4333-8333-333333333333' as AgentExecutionId;

const makeWorkflow = (
  diagnostics: InMemoryDiagnostics,
  seen: DiagnosticExecution[],
) => {
  const runtime: AgentRuntimePort = {
    stream: () =>
      (async function* () {
        await Promise.resolve();
        yield { type: 'reply' as const, text: 'done' };
        return { stopReason: 'endTurn' };
      })(),
    dispose: () => Promise.resolve(),
  };
  const runtimeFactory: AgentRuntimeFactoryPort = {
    create: (_projectId, _sessionId, options) => {
      if (options.diagnosticContext !== undefined) {
        seen.push(options.diagnosticContext);
      }
      return Promise.resolve(runtime);
    },
  };
  return new AgentWorkflow({
    runtimeFactory,
    taskBootstrap: {
      getTaskContext: () => Promise.reject(new Error('unused')),
    },
    rollback: { cancelTask: () => Promise.resolve() },
    settings: { getMaxRepairAttempts: () => Promise.resolve(0) },
    createExecutionId: () => executionId,
    createInvocationId: () => 'invocation-1',
    diagnostics,
  });
};

const runToTerminal = async (
  workflow: AgentWorkflow,
): Promise<readonly AgentEvent[]> => {
  const events: AgentEvent[] = [];
  let resolveTerminal: (() => void) | undefined;
  const terminal = new Promise<void>((resolve) => {
    resolveTerminal = resolve;
  });
  workflow.startExecution(
    { projectId, sessionId, text: 'make a groove' },
    (event) => {
      events.push(event);
      if (isTerminalAgentEvent(event)) {
        resolveTerminal?.();
      }
    },
  );
  await terminal;
  await workflow.waitForIdle();
  return events;
};

describe('AgentWorkflow diagnostics', () => {
  it('links the invocation to its execution and records settlement after unwind', async () => {
    const diagnostics = new InMemoryDiagnostics();
    const seen: DiagnosticExecution[] = [];
    const workflow = makeWorkflow(diagnostics, seen);

    await runToTerminal(workflow);

    expect(seen).toEqual([
      {
        executionId,
        invocationId: 'invocation-1',
        repairMode: false,
      },
    ]);
    expect(diagnostics.snapshot().events.map((event) => event.type)).toEqual([
      'execution.started',
      'invocation.started',
      'invocation.ended',
      'execution.settled',
    ]);
    expect(diagnostics.snapshot().events.at(-1)).toMatchObject({
      type: 'execution.settled',
      status: 'completed',
    });
  });

  it('resolves waitForIdle only after a terminal execution can be followed by another', async () => {
    const diagnostics = new InMemoryDiagnostics();
    const workflow = makeWorkflow(diagnostics, []);
    await runToTerminal(workflow);
    expect(workflow.isRunning()).toBe(false);
    await expect(workflow.waitForIdle()).resolves.toBeUndefined();
  });
});
