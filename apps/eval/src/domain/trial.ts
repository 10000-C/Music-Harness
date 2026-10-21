import type {
  CandidateState,
  CandidateValidationReport,
  ProjectId,
  TaskContextView,
} from '@agent-music/contracts';

export type ExecutionOutcome =
  'completed' | 'failed' | 'cancelled' | 'budgetExceeded' | 'workerCrashed';

export type EvaluationValidity = 'valid' | 'incomplete' | 'invalid';
export type TaskVerdict = 'pass' | 'fail' | 'unknown';

export interface TurnArtifact {
  readonly index: number;
  readonly mode: 'generation' | 'scopedEdit';
  readonly text: string;
  readonly executionOutcome: ExecutionOutcome;
  readonly candidate:
    | {
        readonly candidateId: string;
        readonly revision: string;
        readonly state: CandidateState;
      }
    | undefined;
  readonly taskId: string | undefined;
  readonly validation?: CandidateValidationReport;
  /** Canonical ABC captured only when the Candidate was Ready. */
  readonly candidateAbc?: string;
}

export interface TrialArtifact {
  readonly schemaVersion: 1;
  readonly trialId: string;
  readonly caseId: string;
  readonly variantId: string;
  readonly mode: 'scripted' | 'provider';
  readonly startedAt: string;
  readonly durationMs: number;
  readonly projectId: ProjectId;
  readonly initialCurrentRevision: string;
  readonly finalCurrentRevision: string | undefined;
  readonly executionOutcome: ExecutionOutcome;
  readonly validity: EvaluationValidity;
  readonly invalidReason?: string;
  readonly turns: readonly TurnArtifact[];
  readonly stateAfter: {
    readonly candidate: { readonly state: CandidateState } | undefined;
    readonly task: TaskContextView | undefined;
  };
  readonly usage:
    | {
        readonly status: 'reported';
        readonly inputTokens: number;
        readonly outputTokens: number;
        readonly totalTokens: number;
      }
    | { readonly status: 'missing'; readonly reason: string };
  readonly modelCalls: number;
  readonly toolCalls: number;
  readonly failures: readonly string[];
  readonly artifactPaths: {
    readonly trace: string;
  };
}

export interface GradeEntry {
  readonly graderId: string;
  readonly status: 'pass' | 'fail' | 'unknown' | 'notApplicable';
  readonly detail: string;
  readonly evidence?: readonly string[];
}

export interface GradeReport {
  readonly graderSetVersion: string;
  readonly verdict: TaskVerdict;
  readonly entries: readonly GradeEntry[];
}
