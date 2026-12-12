import type {
  CandidateCommand,
  CandidateEvent,
  CandidateRecoveryReport,
  CandidateView,
  TaskContextView,
  SaveSoundCommand,
} from '@agent-music/contracts';

import { CandidateError, candidateErrorPayload } from './candidate-error.js';
import type {
  CandidateControlPort,
  CandidateAgentPort,
} from './candidate-transaction.js';

export type CandidateControlHandlerPort = CandidateControlPort &
  Pick<CandidateAgentPort, 'updateTrackSound' | 'finishTask'>;

export interface CandidateReconciliationOutcome {
  readonly report: CandidateRecoveryReport;
  readonly events: readonly CandidateEvent[];
}

export class CandidateIpcHandler {
  /**
   * Every Candidate/Task wire event must share one monotonic sequence space
   * with the pushed `onStateChange` events, or the Renderer (which drops any
   * event whose sequence is not greater than the last it applied) will discard
   * one source's events as stale. The allocator is therefore required — Core
   * injects its single counter — and this handler never keeps a private one.
   */
  public constructor(
    private readonly control: CandidateControlHandlerPort,
    private readonly allocateSequence: () => number,
  ) {}

  public async handle(
    command: CandidateCommand,
  ): Promise<readonly CandidateEvent[]> {
    try {
      switch (command.type) {
        case 'candidate.saveSound': {
          const candidate = await this.saveSound(command);
          return [this.candidateChanged(command.requestId, candidate)];
        }
        case 'candidate.startTask': {
          const task = await this.control.startTask({
            projectId: command.projectId,
            scope: command.scope,
          });
          return [
            this.taskChanged(command.requestId, task),
            this.candidateChanged(
              command.requestId,
              this.candidateFromTask(task),
            ),
          ];
        }
        case 'candidate.cancelTask': {
          const candidate = await this.control.cancelTask({
            projectId: command.projectId,
            candidateId: command.candidateId,
            taskId: command.taskId,
          });
          return [
            this.taskChanged(command.requestId, undefined),
            this.candidateChanged(command.requestId, candidate),
          ];
        }
        case 'candidate.cancelActiveTaskForAgentLoss': {
          const candidate = await this.control.cancelActiveTaskForAgentLoss(
            command.projectId,
          );
          return [
            this.taskChanged(command.requestId, undefined),
            this.candidateChanged(command.requestId, candidate),
          ];
        }
        case 'candidate.approveScopeExtension': {
          const task = await this.control.approveScopeExtension({
            taskId: command.taskId,
            requestId: command.requestIdToApprove,
          });
          return [this.taskChanged(command.requestId, task)];
        }
        case 'candidate.rejectScopeExtension': {
          const task = await this.control.rejectScopeExtension({
            taskId: command.taskId,
            requestId: command.requestIdToReject,
          });
          return [this.taskChanged(command.requestId, task)];
        }
        case 'candidate.accept': {
          const result = await this.control.acceptCandidate({
            projectId: command.projectId,
            candidateId: command.candidateId,
          });
          return [
            {
              type: 'candidate.currentCommitted',
              requestId: command.requestId,
              sequence: this.nextSequence(),
              result,
            },
          ];
        }
        case 'candidate.reject': {
          await this.control.rejectCandidate({
            projectId: command.projectId,
            candidateId: command.candidateId,
          });
          return [
            {
              type: 'candidate.invalidated',
              requestId: command.requestId,
              sequence: this.nextSequence(),
              candidateId: command.candidateId,
            },
            this.candidateChanged(command.requestId, undefined),
          ];
        }
      }
    } catch (error: unknown) {
      return [this.failed(command.requestId, error)];
    }
  }

  private async saveSound(command: SaveSoundCommand): Promise<CandidateView> {
    const task = await this.control.startTask({
      projectId: command.projectId,
      expected: command.expected,
      soundOnly: true,
      scope: {
        type: 'wholeProject',
        trackIds: command.edits.map((edit) => edit.trackId),
      },
    });
    const { taskId, projectId, candidateId, baseRevision, scopeRevision } =
      task;
    const envelope = {
      taskId,
      projectId,
      candidateId,
      baseRevision,
      expectedScopeRevision: scopeRevision,
    };
    try {
      for (const edit of command.edits)
        await this.control.updateTrackSound({ envelope, ...edit });
      const result = await this.control.finishTask(envelope);
      if (!result.validation.valid)
        throw new CandidateError(
          'VALIDATION_FAILED',
          'Sound draft validation failed.',
        );
      return result.candidate;
    } catch (error) {
      await this.control.cancelTask({ taskId, projectId, candidateId });
      throw error;
    }
  }

  public async reconcileProjectResources(
    requestId: string,
  ): Promise<CandidateReconciliationOutcome> {
    const report = await this.control.reconcileProjectResources();
    const events = report.orphanCandidateIds.map<CandidateEvent>(
      (candidateId) => ({
        type: 'candidate.failed',
        requestId,
        sequence: this.nextSequence(),
        code: 'ORPHAN_CANDIDATE_RESOURCE',
        message: 'Unmarked Candidate resource requires manual inspection',
        details: { candidateId },
      }),
    );
    return { report, events };
  }

  private nextSequence(): number {
    return this.allocateSequence();
  }

  private taskChanged(
    requestId: string,
    task: TaskContextView | undefined,
  ): CandidateEvent {
    return {
      type: 'task.changed',
      requestId,
      sequence: this.nextSequence(),
      task,
    };
  }

  private candidateChanged(
    requestId: string,
    candidate: CandidateView | undefined,
  ): CandidateEvent {
    return {
      type: 'candidate.changed',
      requestId,
      sequence: this.nextSequence(),
      candidate,
    };
  }

  private candidateFromTask(task: TaskContextView): CandidateView {
    return {
      candidateId: task.candidateId,
      projectId: task.projectId,
      baseRevision: task.baseRevision,
      state: task.candidateState,
    };
  }

  private failed(requestId: string, error: unknown): CandidateEvent {
    const payload = candidateErrorPayload(
      error,
      'Unexpected candidate failure',
    );
    return {
      type: 'candidate.failed',
      requestId,
      sequence: this.nextSequence(),
      ...payload,
    };
  }
}
