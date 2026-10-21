import type { AgentExecutionId } from '@agent-music/contracts';
import { describe, expect, it } from 'vitest';

import { InMemoryDiagnostics } from './agent-diagnostics.js';

const executionId = '11111111-1111-4111-8111-111111111111' as AgentExecutionId;
const context = {
  executionId,
  invocationId: 'invocation-1',
  repairMode: false,
};

describe('InMemoryDiagnostics', () => {
  it('sums reported per-call usage and never invents usage for missing calls', () => {
    const diagnostics = new InMemoryDiagnostics();
    diagnostics.record({
      type: 'model.call.ended',
      context,
      callId: 'call-1',
      status: 'success',
      usage: {
        inputTokens: 100,
        outputTokens: 20,
        totalTokens: 120,
      },
      latencyMs: 10,
    });
    diagnostics.record({
      type: 'model.call.ended',
      context,
      callId: 'call-2',
      status: 'success',
      usage: {
        inputTokens: 50,
        outputTokens: 5,
        totalTokens: 55,
      },
      latencyMs: 12,
    });

    expect(diagnostics.snapshot()).toMatchObject({
      usage: { inputTokens: 150, outputTokens: 25, totalTokens: 175 },
      usageComplete: true,
    });
  });

  it('marks usage incomplete instead of treating a missing report as zero', () => {
    const diagnostics = new InMemoryDiagnostics();
    diagnostics.record({
      type: 'model.call.ended',
      context,
      callId: 'call-1',
      status: 'error',
      latencyMs: 10,
    });

    expect(diagnostics.snapshot()).toMatchObject({ usageComplete: false });
    expect(diagnostics.snapshot().usage).toBeUndefined();
  });

  it('keeps raw events in arrival order for trajectory grading', () => {
    const diagnostics = new InMemoryDiagnostics();
    diagnostics.record({ type: 'invocation.started', context });
    diagnostics.record({
      type: 'tool.call.started',
      context,
      toolUseId: 'tool-1',
      toolName: 'getScopedComposition',
      input: {},
    });

    expect(diagnostics.snapshot().events.map((event) => event.type)).toEqual([
      'invocation.started',
      'tool.call.started',
    ]);
  });
});
