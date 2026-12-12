import type { AgentExecutionId } from '@agent-music/contracts';

/**
 * Per-model-call usage as reported by the provider. Cache counters are kept
 * separate because providers differ on whether they are already included in
 * `inputTokens`; consumers must not add them again blindly.
 */
export interface ReportedUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly cacheReadInputTokens?: number;
  readonly cacheWriteInputTokens?: number;
}

export interface DiagnosticExecution {
  readonly executionId: AgentExecutionId;
  readonly invocationId: string;
  readonly repairMode: boolean;
}

export type AgentDiagnosticEvent =
  | {
      readonly type: 'codex.turn.started';
      readonly context: DiagnosticExecution;
      readonly threadId: string;
    }
  | {
      readonly type: 'codex.turn.ended';
      readonly context: DiagnosticExecution;
      readonly usage?: ReportedUsage;
    }
  | {
      readonly type: 'execution.started';
      readonly executionId: AgentExecutionId;
      readonly projectId: string;
      readonly sessionId: string;
    }
  | {
      readonly type: 'execution.settled';
      readonly executionId: AgentExecutionId;
      readonly status: 'completed' | 'failed' | 'cancelled';
    }
  | {
      readonly type: 'invocation.started';
      readonly context: DiagnosticExecution;
    }
  | {
      readonly type: 'invocation.ended';
      readonly context: DiagnosticExecution;
      readonly stopReason: string;
    }
  | {
      readonly type: 'model.call.started';
      readonly context: DiagnosticExecution;
      readonly callId: string;
      readonly configurationId: string;
      readonly model: string;
    }
  | {
      readonly type: 'model.call.ended';
      readonly context: DiagnosticExecution;
      readonly callId: string;
      readonly status: 'success' | 'error' | 'aborted';
      readonly usage?: ReportedUsage;
      readonly latencyMs: number;
      readonly error?: string;
    }
  | {
      readonly type: 'tool.call.started';
      readonly context: DiagnosticExecution;
      readonly toolUseId: string;
      readonly toolName: string;
      readonly input: unknown;
    }
  | {
      readonly type: 'tool.call.ended';
      readonly context: DiagnosticExecution;
      readonly toolUseId: string;
      readonly toolName: string;
      readonly status: 'success' | 'error';
      readonly result: unknown;
      readonly error?: string;
    };

/** Sink for structured, host-side execution observations. */
export interface AgentDiagnostics {
  record(event: AgentDiagnosticEvent): void;
}

export const noopAgentDiagnostics: AgentDiagnostics = {
  record: () => undefined,
};

/**
 * Per-trial usage/failure ledger. It is a consumer of diagnostics, not a second
 * source of truth: callers still record raw events, and this only aggregates
 * them under the same identity rules.
 */
export class InMemoryDiagnostics implements AgentDiagnostics {
  private readonly events: AgentDiagnosticEvent[] = [];
  private usage: ReportedUsage | undefined;
  private usageComplete = true;

  public record(event: AgentDiagnosticEvent): void {
    this.events.push(event);
    if (
      event.type !== 'model.call.ended' &&
      event.type !== 'codex.turn.ended'
    ) {
      return;
    }
    if (event.usage === undefined) {
      this.usageComplete = false;
      return;
    }
    this.usage = accumulateUsage(this.usage, event.usage);
  }

  public snapshot(): {
    readonly events: readonly AgentDiagnosticEvent[];
    readonly usage?: ReportedUsage;
    readonly usageComplete: boolean;
  } {
    return {
      events: [...this.events],
      ...(this.usage === undefined ? {} : { usage: this.usage }),
      usageComplete: this.usageComplete,
    };
  }
}

const accumulateUsage = (
  current: ReportedUsage | undefined,
  next: ReportedUsage,
): ReportedUsage => ({
  inputTokens: (current?.inputTokens ?? 0) + next.inputTokens,
  outputTokens: (current?.outputTokens ?? 0) + next.outputTokens,
  totalTokens: (current?.totalTokens ?? 0) + next.totalTokens,
  ...(next.cacheReadInputTokens === undefined &&
  current?.cacheReadInputTokens === undefined
    ? {}
    : {
        cacheReadInputTokens:
          (current?.cacheReadInputTokens ?? 0) +
          (next.cacheReadInputTokens ?? 0),
      }),
  ...(next.cacheWriteInputTokens === undefined &&
  current?.cacheWriteInputTokens === undefined
    ? {}
    : {
        cacheWriteInputTokens:
          (current?.cacheWriteInputTokens ?? 0) +
          (next.cacheWriteInputTokens ?? 0),
      }),
});
