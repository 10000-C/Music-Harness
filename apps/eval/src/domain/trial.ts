import type {
  AgentExecutionId,
  CandidateState,
  KeyEvent,
  MeterEvent,
  MidiNoteEvent,
  ProjectId,
  TaskContextView,
  TaskScope,
  TempoEvent,
  TrackId,
} from '@agent-music/contracts';

export interface MusicEvidence {
  readonly revision: string;
  readonly ppq: number;
  readonly totalTicks: number;
  readonly tempoMap: readonly TempoEvent[];
  readonly meterMap: readonly MeterEvent[];
  readonly keyMap: readonly KeyEvent[];
  readonly tracks: readonly {
    readonly trackId: TrackId;
    readonly notes: readonly MidiNoteEvent[];
  }[];
  readonly midiBytes: readonly number[];
}

export type ExecutionOutcome =
  'completed' | 'failed' | 'cancelled' | 'budgetExceeded' | 'workerCrashed';
export type EvaluationValidity = 'valid' | 'incomplete' | 'invalid';
export type TaskVerdict = 'pass' | 'fail' | 'unknown';

export interface TurnArtifact {
  readonly index: number;
  readonly mode: 'generation' | 'scopedEdit';
  readonly text: string;
  readonly executionId: AgentExecutionId;
  readonly executionOutcome: ExecutionOutcome;
  readonly scope?: TaskScope;
  readonly before: MusicEvidence;
  readonly after: MusicEvidence | null;
  readonly assistantText: string;
  readonly candidate: {
    readonly candidateId: string;
    readonly revision: string;
    readonly state: CandidateState;
  } | null;
  readonly taskId: string | undefined;
  readonly error?: { readonly code: string; readonly message: string };
}

export interface TrialArtifact {
  readonly schemaVersion: 2;
  readonly target: 'production-desktop';
  readonly approvalPolicy: 'production-auto-approve';
  readonly trialId: string;
  readonly caseId: string;
  readonly variantId: string;
  readonly mode: 'scripted' | 'provider';
  readonly startedAt: string;
  readonly durationMs: number;
  readonly projectId?: ProjectId;
  readonly initialCurrentRevision?: string;
  readonly finalCurrentRevision?: string;
  readonly executionOutcome: ExecutionOutcome;
  readonly validity: EvaluationValidity;
  readonly invalidReason?: string;
  readonly turns: readonly TurnArtifact[];
  readonly stateAfter: {
    readonly candidate: { readonly state: CandidateState } | null;
    readonly task: TaskContextView | null;
  } | null;
  readonly currentBefore: MusicEvidence | null;
  readonly currentAfter: MusicEvidence | null;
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
  readonly diagnosticsComplete: boolean;
  readonly eventPropagationComplete: boolean;
  readonly processIds?: {
    readonly desktop: number;
    readonly core: number;
    readonly agent: number;
  };
  readonly buildHashes?: Readonly<Record<string, string>>;
  readonly failures: readonly string[];
  readonly cleanupErrors: readonly string[];
  readonly artifactPaths: { readonly trace: string };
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
