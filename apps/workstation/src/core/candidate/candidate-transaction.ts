import {
  TRACK_IDS,
  DEFAULT_SOUND_CONFIG,
  sameTrackSound,
  isTrackSoundPatch,
  patchTrackSound,
  type SoundConfig,
  type SoundEditSource,
  type TrackId,
  type TrackSound,
  type TrackSoundPatch,
  type CandidateId,
  type CandidateOperation,
  type CandidateRecoveryReport,
  type CandidateState,
  type CandidateView,
  type CurrentCommittedResult,
  type FinishTaskResult,
  type OperationId,
  type PendingScopeExtensionView,
  type ProjectId,
  type ScopeExtensionRequestId,
  type TaskContextView,
  type TaskExecutionEnvelope,
  type TaskId,
  type TaskScope,
  type TaskState,
} from '@agent-music/contracts';

import {
  CompositionValidationError,
  type CompositionCompilation,
  type CompositionPipeline,
  type MusicalPropertiesUpdate,
  type ScopedComposition,
  type TrackReplacement,
  type ValidationReport,
} from '../composition/index.js';
import type { ProjectAuthorityAccess } from '../project/project-authority-access.js';
import {
  CandidateError,
  normalizeCandidateError,
  tagCandidateValidationPhase,
} from './candidate-error.js';
import type { CandidateCleanupManagerPort } from './candidate-cleanup.js';
import type {
  CandidateRepository,
  CandidateWorkspace,
} from './candidate-repository.js';
import type { CandidateLiveDraftPreview } from '../../shared/candidate-bridge.js';

interface TrackSoundRequest {
  readonly envelope: TaskExecutionEnvelope;
  readonly trackId: TrackId;
}
interface StartTaskInput {
  readonly projectId: ProjectId;
  readonly scope: TaskScope;
  readonly soundOnly?: boolean;
  readonly expected?: SoundEditSource;
}

export interface CandidateAgentPort {
  readArrangementSounds(): Promise<SoundConfig>;
  getTrackSound(input: TrackSoundRequest): Promise<TrackSound>;
  updateTrackSound(
    input: TrackSoundRequest & { readonly patch: TrackSoundPatch },
  ): Promise<TrackSound>;
  getTaskContext(taskId: TaskId): Promise<TaskContextView>;
  getScopedComposition(
    envelope: TaskExecutionEnvelope,
    targetScope?: TaskScope,
  ): Promise<ScopedComposition>;
  requestScopeExtension(input: {
    readonly operationId?: OperationId;
    readonly envelope: TaskExecutionEnvelope;
    readonly requestedScope: TaskScope;
  }): Promise<PendingScopeExtensionView>;
  applyScopedMusicChange(input: {
    readonly envelope: TaskExecutionEnvelope;
    readonly targetScope?: TaskScope;
    readonly replacements: readonly TrackReplacement[];
  }): Promise<CompositionCompilation>;
  updateMusicalProperties(input: {
    readonly envelope: TaskExecutionEnvelope;
    readonly meter?: MusicalPropertiesUpdate['meter'];
    readonly tempo?: MusicalPropertiesUpdate['tempo'];
  }): Promise<CompositionCompilation>;
  resizeComposition(input: {
    readonly envelope: TaskExecutionEnvelope;
    readonly targetMeasureCount: number;
  }): Promise<CompositionCompilation>;
  finishTask(envelope: TaskExecutionEnvelope): Promise<FinishTaskResult>;
}

/** Current committed revision label when a Candidate has no readable snapshot. */
export interface CandidateStateSnapshot {
  readonly candidate: CandidateView | undefined;
  readonly task: TaskContextView | undefined;
}

export interface CandidateControlPort {
  startTask(input: StartTaskInput): Promise<TaskContextView>;
  cancelTask(input: {
    readonly projectId: ProjectId;
    readonly candidateId: CandidateId;
    readonly taskId: TaskId;
  }): Promise<CandidateView | undefined>;
  cancelActiveTaskForAgentLoss(
    projectId: ProjectId,
  ): Promise<CandidateView | undefined>;
  approveScopeExtension(input: {
    readonly taskId: TaskId;
    readonly requestId: ScopeExtensionRequestId;
  }): Promise<TaskContextView>;
  rejectScopeExtension(input: {
    readonly taskId: TaskId;
    readonly requestId: ScopeExtensionRequestId;
  }): Promise<TaskContextView>;
  acceptCandidate(input: {
    readonly projectId: ProjectId;
    readonly candidateId: CandidateId;
  }): Promise<CurrentCommittedResult>;
  rejectCandidate(input: {
    readonly projectId: ProjectId;
    readonly candidateId: CandidateId;
  }): Promise<void>;
  reconcileProjectResources(): Promise<CandidateRecoveryReport>;
}

type Awaitable<T> = T | Promise<T>;

interface CandidateCompositionPort {
  compileCanonical(
    ...args: Parameters<CompositionPipeline['compileCanonical']>
  ): Awaitable<ReturnType<CompositionPipeline['compileCanonical']>>;
  compileFinalCanonical(
    ...args: Parameters<CompositionPipeline['compileFinalCanonical']>
  ): Awaitable<ReturnType<CompositionPipeline['compileFinalCanonical']>>;
  getScopedComposition(
    ...args: Parameters<CompositionPipeline['getScopedComposition']>
  ): Awaitable<ReturnType<CompositionPipeline['getScopedComposition']>>;
  replaceScopedMusic(
    ...args: Parameters<CompositionPipeline['replaceScopedMusic']>
  ): Awaitable<ReturnType<CompositionPipeline['replaceScopedMusic']>>;
  updateMusicalProperties(
    ...args: Parameters<CompositionPipeline['updateMusicalProperties']>
  ): Awaitable<ReturnType<CompositionPipeline['updateMusicalProperties']>>;
  resizeComposition(
    ...args: Parameters<CompositionPipeline['resizeComposition']>
  ): Awaitable<ReturnType<CompositionPipeline['resizeComposition']>>;
}

export interface CandidateTransactionDependencies {
  readonly project: ProjectAuthorityAccess;
  readonly composition: CandidateCompositionPort;
  readonly repository: CandidateRepository;
  readonly cleanup: CandidateCleanupManagerPort;
  readonly createId: () => string;
  readonly now: () => string;
}

interface PendingScopeExtension {
  readonly operationId: OperationId;
  readonly requestId: ScopeExtensionRequestId;
  readonly fromScopeRevision: number;
  readonly requestedScope: TaskScope;
  readonly createdAt: string;
}

interface ActiveTask {
  readonly soundOnly: boolean;
  readonly manual: boolean;
  readonly soundWrites: Map<TrackId, TrackSoundPatch>;
  readonly taskId: TaskId;
  readonly projectId: ProjectId;
  readonly candidateId: CandidateId;
  scope: TaskScope;
  scopeRevision: number;
  readonly taskBaseCheckpoint: string;
  state: TaskState;
  pendingScopeExtension: PendingScopeExtension | undefined;
  readonly createdAt: string;
}

interface CandidateRecord {
  readonly candidateId: CandidateId;
  readonly projectId: ProjectId;
  readonly baseRevision: string;
  readonly workspace: CandidateWorkspace;
  state: CandidateState;
  latestCheckpoint?: string;
  draftSequence: number;
  liveDraftPreview: CandidateLiveDraftPreview | undefined;
  activeTask: ActiveTask | undefined;
  acceptLease: AcceptLease | undefined;
}

const TRACK_LABELS: Readonly<Record<TrackId, string>> = {
  'track.drums': 'Drums',
  'track.bass': 'Bass',
  'track.guitar': 'Guitar',
  'track.keys': 'Piano',
  'track.strings': 'Strings',
  'track.winds': 'Winds',
};

const formatTrackLabels = (trackIds: readonly TrackId[]): string =>
  trackIds.map((id) => TRACK_LABELS[id]).join(', ');

interface AcceptLease {
  readonly abortController: AbortController;
  committed: boolean;
  readonly settlement: Promise<void>;
  readonly settle: () => void;
}

interface MutationLease {
  readonly taskId: TaskId;
  writeEntered: boolean;
  readonly settlement: Promise<void>;
  readonly settle: () => void;
}

const hasAllTracks = (scope: TaskScope): boolean =>
  scope.type === 'wholeProject' &&
  scope.trackIds.length === TRACK_IDS.length &&
  TRACK_IDS.every((trackId) => scope.trackIds.includes(trackId));

export class CandidateTransaction
  implements CandidateAgentPort, CandidateControlPort
{
  private candidate: CandidateRecord | undefined;
  private startingTask = false;
  private mutationLease: MutationLease | undefined;
  private readonly stateChangeListeners = new Set<
    (change: CandidateStateSnapshot) => void
  >();

  public constructor(
    private readonly dependencies: CandidateTransactionDependencies,
  ) {}

  /**
   * Subscribes to committed Candidate/Task state changes. Every mutating
   * production path emits through this seam — including the Agent/MCP path,
   * which never flows through CandidateIpcHandler — so Core can push
   * `candidateState.event` notifications to the Renderer.
   */
  public onStateChange(
    listener: (change: CandidateStateSnapshot) => void,
  ): () => void {
    this.stateChangeListeners.add(listener);
    return () => {
      this.stateChangeListeners.delete(listener);
    };
  }

  /** Reads the current Candidate/Task state for a bootstrap snapshot. */
  public readState(): CandidateStateSnapshot {
    return this.snapshot();
  }

  private snapshot(): CandidateStateSnapshot {
    const candidate = this.candidate;
    return {
      candidate:
        candidate === undefined ? undefined : this.toCandidateView(candidate),
      task:
        candidate?.activeTask === undefined
          ? undefined
          : this.toTaskContextView(candidate, candidate.activeTask),
    };
  }

  private notifyStateChange(): void {
    if (this.stateChangeListeners.size === 0) {
      return;
    }
    const change = this.readState();
    for (const listener of [...this.stateChangeListeners]) {
      listener(change);
    }
  }

  /**
   * Identity of the audition-ready Candidate snapshot. Only a Ready Candidate
   * has a stable, reviewable composition; its checkpoint (not baseRevision)
   * identifies the candidate content, which may be regenerated while the base
   * Current revision stays unchanged.
   */
  public readCandidatePlaybackReference():
    | { readonly candidateId: CandidateId; readonly revision: string }
    | undefined {
    const candidate = this.candidate;
    if (candidate?.state !== 'ready') {
      return undefined;
    }
    return {
      candidateId: candidate.candidateId,
      revision: candidate.latestCheckpoint ?? candidate.baseRevision,
    };
  }

  /**
   * Lightweight visual-only snapshot of the latest in-memory compilation while
   * a Task is actively editing the Candidate. Never triggers Git commits or
   * audio engine reloads.
   */
  public readLiveDraftPreview(): CandidateLiveDraftPreview | undefined {
    const candidate = this.candidate;
    if (candidate?.state !== 'active') {
      return undefined;
    }
    return candidate.liveDraftPreview;
  }

  private recordLiveDraft(
    candidate: CandidateRecord,
    compilation: CompositionCompilation,
    changedTrackIds: readonly TrackId[],
    actionLabel: string,
  ): void {
    candidate.draftSequence += 1;
    candidate.liveDraftPreview = {
      candidateId: candidate.candidateId,
      revision: `draft-${String(candidate.draftSequence)}`,
      updatedAt: this.dependencies.now(),
      actionLabel,
      changedTrackIds,
      timeline: compilation.timelineViewModel,
      compilation: compilation.playback,
    };
    this.notifyStateChange();
  }

  /** Reads the Ready Candidate's composition source for playback compilation. */
  public async readCandidateComposition(): Promise<
    | {
        readonly candidateId: CandidateId;
        readonly revision: string;
        readonly compositionSource: string;
        readonly soundConfig: SoundConfig;
      }
    | undefined
  > {
    const candidate = this.candidate;
    if (candidate?.state !== 'ready') {
      return undefined;
    }
    const revision = candidate.latestCheckpoint ?? candidate.baseRevision;
    const authority = await this.dependencies.repository.readCheckpoint(
      candidate.workspace,
      revision,
    );
    if (
      this.candidate !== candidate ||
      this.readCandidatePlaybackReference()?.revision !== revision
    )
      return undefined;
    return {
      candidateId: candidate.candidateId,
      revision,
      compositionSource: authority.compositionSource,
      soundConfig: authority.soundConfig ?? DEFAULT_SOUND_CONFIG,
    };
  }

  public async startTask(input: StartTaskInput): Promise<TaskContextView> {
    if (this.startingTask)
      throw new CandidateError('TASK_BUSY', 'Another task is starting.');
    this.startingTask = true;
    try {
      const existing = this.candidate;
      if (
        input.expected &&
        (input.expected.candidateId !== (existing?.candidateId ?? null) ||
          (existing && input.expected.revision !== existing.latestCheckpoint))
      ) {
        throw new CandidateError(
          'CANDIDATE_BASELINE_CHANGED',
          'The audition has changed. Review it before saving your sound.',
        );
      }
      if (existing !== undefined) {
        if (existing.projectId !== input.projectId) {
          throw new CandidateError(
            'TASK_PROJECT_MISMATCH',
            'Project does not match the active Candidate',
          );
        }
        if (existing.state === 'stale') {
          throw new CandidateError(
            'CANDIDATE_STALE',
            'Candidate baseline is stale',
          );
        }
        if (existing.state !== 'ready' || existing.activeTask !== undefined) {
          throw new CandidateError(
            'CANDIDATE_NOT_READY',
            'Candidate is not ready for a new Task',
          );
        }
        await this.assertCandidateBaseline(existing);
        this.assertReadyCandidateStillAuthorized(existing);
        const task = this.createTask(
          existing,
          input,
          existing.latestCheckpoint ?? existing.baseRevision,
        );
        existing.activeTask = task;
        existing.state = 'active';
        this.notifyStateChange();
        return this.toTaskContextView(existing, task);
      }

      const current = await this.dependencies.project.readCleanCurrent();
      if (input.expected && input.expected.revision !== current.currentRevision)
        throw new CandidateError(
          'CANDIDATE_BASELINE_CHANGED',
          'Current changed. Review the latest version first.',
        );
      if (current.manifest.projectId !== input.projectId) {
        throw new CandidateError(
          'TASK_PROJECT_MISMATCH',
          'Project does not match the active Current',
        );
      }
      const candidateId = this.dependencies.createId() as CandidateId;
      const workspace = await this.dependencies.repository.create(
        this.dependencies.project.getProjectPath(),
        candidateId,
        current.currentRevision,
      );
      const candidate: CandidateRecord = {
        candidateId,
        projectId: input.projectId,
        baseRevision: current.currentRevision,
        workspace,
        state: 'active',
        draftSequence: 0,
        liveDraftPreview: undefined,
        activeTask: undefined,
        acceptLease: undefined,
      };
      const task = this.createTask(candidate, input, current.currentRevision);
      candidate.activeTask = task;
      this.candidate = candidate;
      this.notifyStateChange();
      return this.toTaskContextView(candidate, task);
    } catch (error) {
      throw normalizeCandidateError(error, 'Unable to start Candidate Task');
    } finally {
      this.startingTask = false;
    }
  }

  public getTaskContext(taskId: TaskId): Promise<TaskContextView> {
    try {
      const candidate = this.candidate;
      const task = candidate?.activeTask;
      if (candidate === undefined || task?.taskId !== taskId) {
        throw new CandidateError('TASK_NOT_ACTIVE', 'Task is not active');
      }
      return Promise.resolve(this.toTaskContextView(candidate, task));
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  }

  public async getScopedComposition(
    envelope: TaskExecutionEnvelope,
    targetScope?: TaskScope,
  ): Promise<ScopedComposition> {
    try {
      const { candidate, task } = await this.guardTaskEnvelope(envelope);
      const authority = await this.dependencies.repository.readAuthority(
        candidate.workspace,
      );
      const compilation = await this.dependencies.composition.compileCanonical(
        authority.compositionSource,
        authority.soundConfig,
      );
      const operationScope = targetScope ?? task.scope;
      this.assertScopeWithinTask(task.scope, operationScope);
      const scoped = await this.dependencies.composition.getScopedComposition(
        compilation,
        operationScope,
      );
      this.assertTaskStillAuthorized(candidate, task, envelope);
      return scoped;
    } catch (error) {
      throw normalizeCandidateError(
        error,
        'Unable to read Candidate composition',
      );
    }
  }

  public async requestScopeExtension(input: {
    readonly operationId?: OperationId;
    readonly envelope: TaskExecutionEnvelope;
    readonly requestedScope: TaskScope;
  }): Promise<PendingScopeExtensionView> {
    this.assertTaskMutationIdle(input.envelope.taskId);
    const { task } = await this.guardTaskEnvelope(input.envelope);
    this.assertTaskMutationIdle(input.envelope.taskId);
    if (task.pendingScopeExtension !== undefined) {
      throw this.scopeExtensionPendingError(
        task,
        'A Scope Extension request is already pending',
      );
    }
    if (!this.isScopeSuperset(task.scope, input.requestedScope)) {
      throw new CandidateError(
        'SCOPE_EXTENSION_NOT_SUPERSET',
        'Requested Scope must contain the current Scope',
      );
    }

    const requestId = this.dependencies.createId() as ScopeExtensionRequestId;
    const pending: PendingScopeExtension = {
      operationId: input.operationId ?? (requestId as unknown as OperationId),
      requestId,
      fromScopeRevision: task.scopeRevision,
      requestedScope: input.requestedScope,
      createdAt: this.dependencies.now(),
    };
    task.pendingScopeExtension = pending;
    this.notifyStateChange();
    return this.toPendingScopeExtensionView(task, pending);
  }

  public approveScopeExtension(input: {
    readonly taskId: TaskId;
    readonly requestId: ScopeExtensionRequestId;
  }): Promise<TaskContextView> {
    try {
      const { candidate, task } = this.resolveActiveTask(input.taskId);
      const pending = task.pendingScopeExtension;
      if (pending?.requestId !== input.requestId) {
        throw new CandidateError(
          'STALE_SCOPE_EXTENSION_REQUEST',
          'Scope Extension request is no longer current',
        );
      }
      if (
        pending.fromScopeRevision !== task.scopeRevision ||
        !this.isScopeSuperset(task.scope, pending.requestedScope)
      ) {
        throw new CandidateError(
          'STALE_SCOPE_EXTENSION_REQUEST',
          'Scope Extension request was based on stale authorization state',
        );
      }

      task.scope = pending.requestedScope;
      task.scopeRevision += 1;
      task.pendingScopeExtension = undefined;
      this.notifyStateChange();
      return Promise.resolve(this.toTaskContextView(candidate, task));
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  }

  public rejectScopeExtension(input: {
    readonly taskId: TaskId;
    readonly requestId: ScopeExtensionRequestId;
  }): Promise<TaskContextView> {
    try {
      const { candidate, task } = this.resolveActiveTask(input.taskId);
      const pending = task.pendingScopeExtension;
      if (pending?.requestId !== input.requestId) {
        throw new CandidateError(
          'STALE_SCOPE_EXTENSION_REQUEST',
          'Scope Extension request is no longer current',
        );
      }
      if (pending.fromScopeRevision !== task.scopeRevision) {
        throw new CandidateError(
          'STALE_SCOPE_EXTENSION_REQUEST',
          'Scope Extension request was based on a stale Scope revision',
        );
      }

      task.pendingScopeExtension = undefined;
      this.notifyStateChange();
      return Promise.resolve(this.toTaskContextView(candidate, task));
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  }

  // Planning may identify a slot before task authorization, but never reads an unreviewed worktree.
  public async readArrangementSounds(): Promise<SoundConfig> {
    const candidate = this.candidate;
    const snapshot = candidate?.latestCheckpoint
      ? await this.dependencies.repository.readCheckpoint(
          candidate.workspace,
          candidate.latestCheckpoint,
        )
      : await this.dependencies.project.readCleanCurrent();
    return snapshot.soundConfig ?? DEFAULT_SOUND_CONFIG;
  }

  public async getTrackSound({
    envelope,
    trackId,
  }: TrackSoundRequest): Promise<TrackSound> {
    const { candidate, task } = await this.guardTaskEnvelope(envelope);
    if (!task.scope.trackIds.includes(trackId))
      throw new CandidateError(
        'OPERATION_NOT_ALLOWED',
        'Track is outside the authorized scope.',
      );
    const { soundConfig } = await this.dependencies.repository.readAuthority(
      candidate.workspace,
    );
    this.assertTaskStillAuthorized(candidate, task, envelope);
    return (soundConfig ?? DEFAULT_SOUND_CONFIG).tracks[trackId];
  }

  public async updateTrackSound({
    envelope,
    trackId,
    patch,
  }: TrackSoundRequest & {
    readonly patch: TrackSoundPatch;
  }): Promise<TrackSound> {
    return this.runOrdinaryMutation(envelope.taskId, async (lease) => {
      const { candidate, task } = await this.guardTaskEnvelope(envelope);
      this.assertMutationAllowed(task, 'updateTrackSound');
      if (patch.effects !== undefined)
        this.assertMutationAllowed(task, 'setTrackEffects');
      if (!task.scope.trackIds.includes(trackId))
        throw new CandidateError(
          'OPERATION_NOT_ALLOWED',
          'Track is outside the authorized scope.',
        );
      if (!isTrackSoundPatch(trackId, patch))
        throw new CandidateError(
          'VALIDATION_FAILED',
          'Invalid preset or mix value for this track.',
        );
      const { soundConfig } = await this.dependencies.repository.readAuthority(
        candidate.workspace,
      );
      this.assertTaskStillAuthorized(candidate, task, envelope);
      const before = soundConfig ?? DEFAULT_SOUND_CONFIG;
      const next = patchTrackSound(before, trackId, patch);
      if (next !== before) {
        lease.writeEntered = true;
        await this.dependencies.repository.writeSoundConfig(
          candidate.workspace,
          next,
        );
        this.assertTaskStillAuthorized(candidate, task, envelope);
        task.soundWrites.set(trackId, {
          ...task.soundWrites.get(trackId),
          ...patch,
        });
      }
      return next.tracks[trackId];
    });
  }

  public async applyScopedMusicChange(input: {
    readonly envelope: TaskExecutionEnvelope;
    readonly targetScope?: TaskScope;
    readonly replacements: readonly TrackReplacement[];
  }): Promise<CompositionCompilation> {
    return this.runOrdinaryMutation(input.envelope.taskId, async (lease) => {
      const { candidate, task } = await this.guardTaskEnvelope(input.envelope);
      this.assertMutationAllowed(task, 'replaceScopedMusic');
      const authority = await this.dependencies.repository.readAuthority(
        candidate.workspace,
      );
      this.assertTaskStillAuthorized(candidate, task, input.envelope);
      let compilation: CompositionCompilation;
      try {
        compilation = await this.dependencies.composition.compileCanonical(
          authority.compositionSource,
          authority.soundConfig,
        );
      } catch (error) {
        throw tagCandidateValidationPhase(error, 'currentComposition');
      }
      const operationScope = input.targetScope ?? task.scope;
      this.assertScopeWithinTask(task.scope, operationScope);
      let result: Awaited<
        ReturnType<CandidateCompositionPort['replaceScopedMusic']>
      >;
      try {
        result = await this.dependencies.composition.replaceScopedMusic(
          compilation,
          operationScope,
          input.replacements,
        );
      } catch (error) {
        throw tagCandidateValidationPhase(error, {
          scope: operationScope,
          totalTicks: compilation.totalTicks,
        });
      }

      await this.guardTaskEnvelope(input.envelope);
      this.assertMutationAllowed(task, 'replaceScopedMusic');
      this.assertTaskStillAuthorized(candidate, task, input.envelope);
      lease.writeEntered = true;
      await this.dependencies.repository.writeComposition(
        candidate.workspace,
        result.compilation.canonicalAbc,
      );
      this.assertTaskStillAuthorized(candidate, task, input.envelope);
      const changedTrackIds = [
        ...new Set(input.replacements.map((item) => item.trackId)),
      ];
      this.recordLiveDraft(
        candidate,
        result.compilation,
        changedTrackIds,
        changedTrackIds.length > 0
          ? `Updated ${formatTrackLabels(changedTrackIds)}`
          : 'Updated arrangement',
      );
      return result.compilation;
    });
  }

  public async updateMusicalProperties(input: {
    readonly envelope: TaskExecutionEnvelope;
    readonly meter?: MusicalPropertiesUpdate['meter'];
    readonly tempo?: MusicalPropertiesUpdate['tempo'];
  }): Promise<CompositionCompilation> {
    return this.runOrdinaryMutation(input.envelope.taskId, async (lease) => {
      const { candidate, task } = await this.guardTaskEnvelope(input.envelope);
      this.assertMutationAllowed(task, 'updateMusicalProperties');
      const authority = await this.dependencies.repository.readAuthority(
        candidate.workspace,
      );
      this.assertTaskStillAuthorized(candidate, task, input.envelope);
      const compilation = await this.dependencies.composition.compileCanonical(
        authority.compositionSource,
        authority.soundConfig,
      );
      const result =
        await this.dependencies.composition.updateMusicalProperties(
          compilation,
          task.scope,
          {
            ...(input.meter === undefined ? {} : { meter: input.meter }),
            ...(input.tempo === undefined ? {} : { tempo: input.tempo }),
          },
        );

      await this.guardTaskEnvelope(input.envelope);
      this.assertMutationAllowed(task, 'updateMusicalProperties');
      this.assertTaskStillAuthorized(candidate, task, input.envelope);
      lease.writeEntered = true;
      await this.dependencies.repository.writeComposition(
        candidate.workspace,
        result.compilation.canonicalAbc,
      );
      this.assertTaskStillAuthorized(candidate, task, input.envelope);
      const parts: string[] = [];
      if (input.tempo !== undefined)
        parts.push(`${String(input.tempo.bpm)} BPM`);
      if (input.meter !== undefined) {
        parts.push(
          `${String(input.meter.numerator)}/${String(input.meter.denominator)}`,
        );
      }
      this.recordLiveDraft(
        candidate,
        result.compilation,
        [],
        parts.length > 0
          ? `Updated ${parts.join(' · ')}`
          : 'Updated tempo / meter',
      );
      return result.compilation;
    });
  }

  public async resizeComposition(input: {
    readonly envelope: TaskExecutionEnvelope;
    readonly targetMeasureCount: number;
  }): Promise<CompositionCompilation> {
    return this.runOrdinaryMutation(input.envelope.taskId, async (lease) => {
      const { candidate, task } = await this.guardTaskEnvelope(input.envelope);
      this.assertMutationAllowed(task, 'resizeComposition');
      const authority = await this.dependencies.repository.readAuthority(
        candidate.workspace,
      );
      this.assertTaskStillAuthorized(candidate, task, input.envelope);
      const compilation = await this.dependencies.composition.compileCanonical(
        authority.compositionSource,
        authority.soundConfig,
      );
      const result = await this.dependencies.composition.resizeComposition(
        compilation,
        task.scope,
        input.targetMeasureCount,
      );
      await this.guardTaskEnvelope(input.envelope);
      this.assertMutationAllowed(task, 'resizeComposition');
      this.assertTaskStillAuthorized(candidate, task, input.envelope);
      lease.writeEntered = true;
      await this.dependencies.repository.writeComposition(
        candidate.workspace,
        result.compilation.canonicalAbc,
      );
      this.assertTaskStillAuthorized(candidate, task, input.envelope);
      this.recordLiveDraft(
        candidate,
        result.compilation,
        [],
        `Resized to ${String(input.targetMeasureCount)} bars`,
      );
      return result.compilation;
    });
  }

  public async finishTask(
    envelope: TaskExecutionEnvelope,
  ): Promise<FinishTaskResult> {
    return this.runOrdinaryMutation(envelope.taskId, async (lease) => {
      let candidate: CandidateRecord | undefined;
      let task: ActiveTask | undefined;
      try {
        ({ candidate, task } = await this.guardTaskEnvelope(envelope));
        if (task.pendingScopeExtension !== undefined) {
          throw this.scopeExtensionPendingError(
            task,
            'Task cannot finish while a Scope Extension is pending',
          );
        }
        task.state = 'validating';

        const changes = await this.dependencies.repository.inspectChanges(
          candidate.workspace,
        );
        this.assertTaskStillAuthorized(candidate, task, envelope, 'validating');
        if (
          changes.projectJsonChangedFromBase ||
          changes.unexpectedPaths.length > 0
        ) {
          throw new CandidateError(
            'UNEXPECTED_CANDIDATE_CHANGE',
            'Candidate contains unauthorized authority or filesystem changes',
            {
              projectJsonChangedFromBase: changes.projectJsonChangedFromBase,
              unexpectedPaths: changes.unexpectedPaths,
            },
          );
        }

        const authority = await this.dependencies.repository.readAuthority(
          candidate.workspace,
        );
        this.assertTaskStillAuthorized(candidate, task, envelope, 'validating');
        const baseline = await this.dependencies.repository.readCheckpoint(
          candidate.workspace,
          task.taskBaseCheckpoint,
        );
        this.assertTaskStillAuthorized(candidate, task, envelope, 'validating');
        const original = baseline.soundConfig ?? DEFAULT_SOUND_CONFIG;
        const actual = authority.soundConfig ?? DEFAULT_SOUND_CONFIG;
        const { soundWrites } = task;
        if (
          (task.soundOnly &&
            authority.compositionSource !== baseline.compositionSource) ||
          (baseline.soundConfig !== undefined &&
            authority.soundConfig === undefined) ||
          (soundWrites.size === 0 &&
            !!baseline.soundConfig !== !!authority.soundConfig) ||
          TRACK_IDS.some(
            (id) =>
              !sameTrackSound(actual.tracks[id], {
                ...original.tracks[id],
                ...soundWrites.get(id),
              }),
          )
        ) {
          throw new CandidateError(
            'UNEXPECTED_CANDIDATE_CHANGE',
            'The task changed unapproved notes or sound settings.',
          );
        }
        let validation: ValidationReport = { valid: true, issues: [] };
        try {
          await this.dependencies.composition.compileFinalCanonical(
            authority.compositionSource,
            authority.soundConfig,
          );
        } catch (error) {
          if (!(error instanceof CompositionValidationError)) {
            throw error;
          }
          validation = error.report;
        }

        await this.assertCandidateBaseline(candidate);
        this.assertTaskStillAuthorized(candidate, task, envelope, 'validating');
        if (!validation.valid) {
          task.state = 'editing';
          this.notifyStateChange();
          return {
            candidate: this.toCandidateView(candidate),
            validation,
          };
        }

        lease.writeEntered = true;
        const checkpoint = await this.dependencies.repository.createCheckpoint(
          candidate.workspace,
          `Finish Task ${task.taskId}`,
        );
        this.assertTaskStillAuthorized(candidate, task, envelope, 'validating');
        candidate.latestCheckpoint = checkpoint;
        candidate.liveDraftPreview = undefined;
        candidate.activeTask = undefined;
        candidate.state = 'ready';
        return {
          candidate: this.toCandidateView(candidate),
          validation,
        };
      } catch (error) {
        if (
          task?.state === 'validating' &&
          candidate?.activeTask === task &&
          this.candidate === candidate &&
          candidate.state === 'active'
        ) {
          task.state = 'editing';
        }
        throw error;
      }
    });
  }

  public async cancelTask(input: {
    readonly projectId: ProjectId;
    readonly candidateId: CandidateId;
    readonly taskId: TaskId;
  }): Promise<CandidateView | undefined> {
    const candidate = this.requireCandidate(input.projectId, input.candidateId);
    const task = candidate.activeTask;
    if (task?.taskId !== input.taskId) {
      throw new CandidateError('TASK_NOT_ACTIVE', 'Task is not active');
    }

    const lease = this.mutationLeaseFor(task.taskId);
    candidate.liveDraftPreview = undefined;
    candidate.activeTask = undefined;
    try {
      if (lease?.writeEntered === true) {
        await lease.settlement;
      }
      await this.dependencies.repository.resetTo(
        candidate.workspace,
        task.taskBaseCheckpoint,
      );
      if (candidate.latestCheckpoint !== undefined) {
        candidate.state = 'ready';
        this.notifyStateChange();
        return this.toCandidateView(candidate);
      }

      this.candidate = undefined;
      this.notifyStateChange();
      await this.attemptCleanup(candidate);
      return undefined;
    } catch (error) {
      throw normalizeCandidateError(error, 'Unable to cancel Candidate Task');
    }
  }

  public async cancelActiveTaskForAgentLoss(
    projectId: ProjectId,
  ): Promise<CandidateView | undefined> {
    const candidate = this.candidate;
    if (candidate === undefined) {
      return undefined;
    }
    if (candidate.projectId !== projectId) {
      throw new CandidateError(
        'TASK_PROJECT_MISMATCH',
        'Project does not match the active Candidate',
      );
    }
    const task = candidate.activeTask;
    if (task === undefined || task.manual) {
      return this.toCandidateView(candidate);
    }
    return this.cancelTask({
      projectId,
      candidateId: candidate.candidateId,
      taskId: task.taskId,
    });
  }

  public async acceptCandidate(input: {
    readonly projectId: ProjectId;
    readonly candidateId: CandidateId;
  }): Promise<CurrentCommittedResult> {
    const candidate = this.requireCandidate(input.projectId, input.candidateId);
    if (candidate.state === 'stale') {
      throw new CandidateError(
        'CANDIDATE_STALE',
        'Candidate baseline is stale',
      );
    }
    if (candidate.state !== 'ready' || candidate.activeTask !== undefined) {
      throw new CandidateError(
        'CANDIDATE_NOT_READY',
        'Only a Task-free Ready Candidate can be accepted',
      );
    }

    if (this.startingTask)
      throw new CandidateError('TASK_BUSY', 'A new task is starting.');
    let acceptLease: AcceptLease | undefined;
    try {
      await this.validateReadyCandidate(candidate);
      this.assertReadyCandidateStillAuthorized(candidate);

      candidate.state = 'accepting';
      this.notifyStateChange();
      acceptLease = this.beginAccept(candidate);
      const currentRevision =
        await this.dependencies.project.runSerializedWrite(async () => {
          await this.assertCandidateBaseline(candidate);
          this.assertAcceptingCandidateStillAuthorized(candidate);
          return this.dependencies.repository.commitCompositionToCurrent(
            this.dependencies.project.getProjectPath(),
            candidate.workspace,
            `Accept Candidate ${candidate.candidateId}`,
            acceptLease?.abortController.signal,
            candidate.latestCheckpoint,
          );
        });

      // Business linearization point: main commit has succeeded.
      acceptLease.committed = true;
      this.candidate = undefined;
      this.notifyStateChange();
      await this.attemptCleanup(candidate);
      return {
        projectId: candidate.projectId,
        candidateId: candidate.candidateId,
        currentRevision,
      };
    } catch (error) {
      if (this.candidate === candidate && candidate.state === 'accepting') {
        candidate.state = 'ready';
        this.notifyStateChange();
      }
      throw normalizeCandidateError(error, 'Unable to accept Candidate');
    } finally {
      if (acceptLease !== undefined) {
        if (candidate.acceptLease === acceptLease) {
          candidate.acceptLease = undefined;
        }
        acceptLease.settle();
      }
    }
  }

  public async rejectCandidate(input: {
    readonly projectId: ProjectId;
    readonly candidateId: CandidateId;
  }): Promise<void> {
    const candidate = this.requireCandidate(input.projectId, input.candidateId);
    const acceptLease =
      candidate.state === 'accepting' ? candidate.acceptLease : undefined;
    const mutationLease = candidate.activeTask
      ? this.mutationLeaseFor(candidate.activeTask.taskId)
      : undefined;

    // Reject linearizes by invalidating Candidate authorization immediately.
    this.candidate = undefined;
    this.notifyStateChange();

    if (acceptLease !== undefined) {
      acceptLease.abortController.abort();
      await acceptLease.settlement;
      if (acceptLease.committed) {
        throw new CandidateError(
          'CANDIDATE_NOT_FOUND',
          'Candidate was already accepted',
        );
      }
    } else if (mutationLease?.writeEntered === true) {
      await mutationLease.settlement;
    }

    await this.attemptCleanup(candidate);
  }

  public async reconcileProjectResources(): Promise<CandidateRecoveryReport> {
    try {
      return await this.dependencies.cleanup.reconcile(
        this.dependencies.project.getProjectPath(),
      );
    } catch (error) {
      throw normalizeCandidateError(
        error,
        'Unable to reconcile Candidate resources',
      );
    }
  }

  private createTask(
    candidate: CandidateRecord,
    input: StartTaskInput,
    taskBaseCheckpoint: string,
  ): ActiveTask {
    return {
      taskId: this.dependencies.createId() as TaskId,
      projectId: candidate.projectId,
      candidateId: candidate.candidateId,
      scope: input.scope,
      manual: input.expected !== undefined,
      soundOnly: input.soundOnly === true,
      soundWrites: new Map(),
      scopeRevision: 0,
      taskBaseCheckpoint,
      state: 'editing',
      pendingScopeExtension: undefined,
      createdAt: this.dependencies.now(),
    };
  }

  private requireCandidate(
    projectId: ProjectId,
    candidateId: CandidateId,
  ): CandidateRecord {
    const candidate = this.candidate;
    if (candidate?.candidateId !== candidateId) {
      throw new CandidateError(
        'CANDIDATE_NOT_FOUND',
        'Candidate was not found',
      );
    }
    if (candidate.projectId !== projectId) {
      throw new CandidateError(
        'TASK_PROJECT_MISMATCH',
        'Project does not match the Candidate',
      );
    }
    return candidate;
  }

  private resolveActiveTask(taskId: TaskId): {
    readonly candidate: CandidateRecord;
    readonly task: ActiveTask;
  } {
    const candidate = this.candidate;
    if (candidate?.state === 'stale') {
      throw new CandidateError(
        'CANDIDATE_STALE',
        'Candidate baseline is stale',
      );
    }
    const task = candidate?.activeTask;
    if (candidate === undefined || task?.taskId !== taskId) {
      throw new CandidateError('TASK_NOT_ACTIVE', 'Task is not active');
    }
    return { candidate, task };
  }

  private async guardTaskEnvelope(envelope: TaskExecutionEnvelope): Promise<{
    readonly candidate: CandidateRecord;
    readonly task: ActiveTask;
  }> {
    const candidate = this.candidate;
    if (candidate?.state === 'stale') {
      throw new CandidateError(
        'CANDIDATE_STALE',
        'Candidate baseline is stale',
      );
    }
    const task = candidate?.activeTask;
    if (candidate === undefined || task?.taskId !== envelope.taskId) {
      throw new CandidateError('TASK_NOT_ACTIVE', 'Task is not active');
    }
    if (task.projectId !== envelope.projectId) {
      throw new CandidateError(
        'TASK_PROJECT_MISMATCH',
        'Execution envelope project does not match the active Task',
      );
    }
    if (task.candidateId !== envelope.candidateId) {
      throw new CandidateError(
        'TASK_CANDIDATE_MISMATCH',
        'Execution envelope Candidate does not match the active Task',
      );
    }
    if (candidate.baseRevision !== envelope.baseRevision) {
      throw new CandidateError(
        'TASK_BASE_REVISION_MISMATCH',
        'Execution envelope base revision does not match the Candidate',
      );
    }

    try {
      await this.assertCandidateBaseline(candidate);
    } catch (error) {
      throw normalizeCandidateError(
        error,
        'Unable to verify Candidate baseline',
      );
    }

    if (task.scopeRevision !== envelope.expectedScopeRevision) {
      throw new CandidateError(
        'STALE_SCOPE_REVISION',
        'Execution envelope Scope revision is stale',
      );
    }
    if (candidate.state !== 'active' || task.state !== 'editing') {
      throw new CandidateError('TASK_NOT_ACTIVE', 'Task is not editable');
    }
    this.assertTaskStillAuthorized(candidate, task, envelope);
    return { candidate, task };
  }

  private async assertCandidateBaseline(
    candidate: CandidateRecord,
  ): Promise<void> {
    const current = await this.dependencies.project.readCleanCurrent();
    if (current.currentRevision !== candidate.baseRevision) {
      candidate.state = 'stale';
      candidate.activeTask = undefined;
      this.notifyStateChange();
      throw new CandidateError(
        'CANDIDATE_BASELINE_CHANGED',
        'Current revision no longer matches Candidate baseline',
      );
    }
  }

  private async validateReadyCandidate(
    candidate: CandidateRecord,
  ): Promise<void> {
    await this.assertCandidateBaseline(candidate);
    const changes = await this.dependencies.repository.inspectChanges(
      candidate.workspace,
    );
    if (
      changes.projectJsonChangedFromBase ||
      changes.unexpectedPaths.length > 0
    ) {
      throw new CandidateError(
        'UNEXPECTED_CANDIDATE_CHANGE',
        'Candidate contains unauthorized authority or filesystem changes',
        {
          projectJsonChangedFromBase: changes.projectJsonChangedFromBase,
          unexpectedPaths: changes.unexpectedPaths,
        },
      );
    }

    const authority = await this.dependencies.repository.readAuthority(
      candidate.workspace,
    );
    const committed = await this.dependencies.repository.readCheckpoint(
      candidate.workspace,
      candidate.latestCheckpoint ?? candidate.baseRevision,
    );
    if (
      authority.compositionSource !== committed.compositionSource ||
      JSON.stringify(authority.soundConfig) !==
        JSON.stringify(committed.soundConfig)
    )
      throw new CandidateError(
        'UNEXPECTED_CANDIDATE_CHANGE',
        'The reviewed checkpoint changed after audition.',
      );
    await this.dependencies.composition.compileFinalCanonical(
      authority.compositionSource,
      authority.soundConfig,
    );
  }

  private assertReadyCandidateStillAuthorized(
    candidate: CandidateRecord,
  ): void {
    if (
      this.candidate !== candidate ||
      candidate.state !== 'ready' ||
      candidate.activeTask !== undefined
    ) {
      throw new CandidateError(
        'CANDIDATE_NOT_READY',
        'Candidate changed while final Accept validation was running',
      );
    }
  }

  private assertAcceptingCandidateStillAuthorized(
    candidate: CandidateRecord,
  ): void {
    if (this.candidate !== candidate || candidate.state !== 'accepting') {
      throw new CandidateError(
        'CANDIDATE_NOT_READY',
        'Candidate authorization ended before Current commit',
      );
    }
  }

  private toTaskContextView(
    candidate: CandidateRecord,
    task: ActiveTask,
  ): TaskContextView {
    return {
      taskId: task.taskId,
      projectId: task.projectId,
      candidateId: task.candidateId,
      baseRevision: candidate.baseRevision,
      scope: task.scope,
      scopeRevision: task.scopeRevision,
      state: task.state,
      candidateState: candidate.state,
      allowedOperations: this.deriveAllowedOperations(task),
      trackIds: TRACK_IDS,
      createdAt: task.createdAt,
      ...(task.pendingScopeExtension === undefined
        ? {}
        : {
            pendingScopeExtension: this.toPendingScopeExtensionView(
              task,
              task.pendingScopeExtension,
            ),
          }),
    };
  }

  private toCandidateView(candidate: CandidateRecord): CandidateView {
    return {
      candidateId: candidate.candidateId,
      projectId: candidate.projectId,
      baseRevision: candidate.baseRevision,
      state: candidate.state,
    };
  }

  private deriveAllowedOperations({
    scope,
    soundOnly,
  }: ActiveTask): readonly CandidateOperation[] {
    const operations: CandidateOperation[] = soundOnly
      ? []
      : ['replaceScopedMusic'];
    if (!soundOnly && hasAllTracks(scope))
      operations.push('updateMusicalProperties', 'resizeComposition');
    if (scope.type === 'wholeProject')
      operations.push('updateTrackSound', 'updateTrackMix', 'setTrackEffects');
    return operations;
  }

  private scopeExtensionPendingError(
    task: ActiveTask,
    message: string,
  ): CandidateError {
    const pending = task.pendingScopeExtension;
    return new CandidateError(
      'TASK_SCOPE_EXTENSION_PENDING',
      message,
      pending === undefined
        ? undefined
        : {
            requestId: pending.requestId,
            requestedScope: pending.requestedScope,
            fromScopeRevision: pending.fromScopeRevision,
            createdAt: pending.createdAt,
          },
    );
  }

  private assertMutationAllowed(
    task: ActiveTask,
    operation: CandidateOperation,
  ): void {
    if (task.pendingScopeExtension !== undefined) {
      throw this.scopeExtensionPendingError(
        task,
        'Candidate writes are blocked while a Scope Extension is pending',
      );
    }
    if (!this.deriveAllowedOperations(task).includes(operation)) {
      throw new CandidateError(
        'OPERATION_NOT_ALLOWED',
        'Operation is not allowed by the current Task Scope',
      );
    }
  }

  private assertTaskStillAuthorized(
    candidate: CandidateRecord,
    task: ActiveTask,
    envelope: TaskExecutionEnvelope,
    expectedState: TaskState = 'editing',
  ): void {
    if (
      this.candidate !== candidate ||
      candidate.activeTask !== task ||
      candidate.state !== 'active' ||
      task.state !== expectedState
    ) {
      throw new CandidateError('TASK_NOT_ACTIVE', 'Task authorization ended');
    }
    if (task.scopeRevision !== envelope.expectedScopeRevision) {
      throw new CandidateError(
        'STALE_SCOPE_REVISION',
        'Execution envelope Scope revision is stale',
      );
    }
  }

  private beginMutation(taskId: TaskId): MutationLease {
    if (this.mutationLease !== undefined) {
      throw new CandidateError(
        'TASK_BUSY',
        'Another Candidate mutation is already active',
      );
    }
    let settle = (): void => undefined;
    const settlement = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const lease: MutationLease = {
      taskId,
      writeEntered: false,
      settlement,
      settle,
    };
    this.mutationLease = lease;
    return lease;
  }

  private beginAccept(candidate: CandidateRecord): AcceptLease {
    let settle = (): void => undefined;
    const settlement = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const lease: AcceptLease = {
      abortController: new AbortController(),
      committed: false,
      settlement,
      settle,
    };
    candidate.acceptLease = lease;
    return lease;
  }

  private mutationLeaseFor(taskId: TaskId): MutationLease | undefined {
    return this.mutationLease?.taskId === taskId
      ? this.mutationLease
      : undefined;
  }

  private assertTaskMutationIdle(taskId: TaskId): void {
    if (this.mutationLeaseFor(taskId) !== undefined) {
      throw new CandidateError(
        'TASK_BUSY',
        'Another Candidate mutation is already active',
      );
    }
  }

  private async runOrdinaryMutation<T>(
    taskId: TaskId,
    operation: (lease: MutationLease) => Promise<T>,
  ): Promise<T> {
    const lease = this.beginMutation(taskId);
    try {
      const result = await operation(lease);
      this.notifyStateChange();
      return result;
    } catch (error) {
      throw normalizeCandidateError(error, 'Candidate mutation failed');
    } finally {
      if (this.mutationLease === lease) {
        this.mutationLease = undefined;
      }
      lease.settle();
    }
  }

  private assertScopeWithinTask(
    authorizedScope: TaskScope,
    targetScope: TaskScope,
  ): void {
    if (!this.isScopeSuperset(targetScope, authorizedScope)) {
      throw new CandidateError(
        'OPERATION_NOT_ALLOWED',
        'Requested operation Scope must stay within the authorized Task Scope',
      );
    }
  }

  private isScopeSuperset(current: TaskScope, requested: TaskScope): boolean {
    if (
      !current.trackIds.every((trackId) => requested.trackIds.includes(trackId))
    ) {
      return false;
    }
    if (current.type === 'wholeProject') {
      return requested.type === 'wholeProject';
    }
    if (requested.type === 'wholeProject') {
      return true;
    }
    return (
      requested.startTick <= current.startTick &&
      requested.endTick >= current.endTick
    );
  }

  private toPendingScopeExtensionView(
    task: ActiveTask,
    pending: PendingScopeExtension,
  ): PendingScopeExtensionView {
    return {
      operationId: pending.operationId,
      taskId: task.taskId,
      requestId: pending.requestId,
      fromScopeRevision: pending.fromScopeRevision,
      requestedScope: pending.requestedScope,
      createdAt: pending.createdAt,
    };
  }

  private async attemptCleanup(candidate: CandidateRecord): Promise<void> {
    try {
      await this.dependencies.cleanup.authorizeAndAttempt(
        this.dependencies.project.getProjectPath(),
        candidate.workspace,
      );
    } catch {
      // Candidate business termination is already complete; cleanup remains best-effort.
    }
  }
}
