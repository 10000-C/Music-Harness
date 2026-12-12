import { describe, expect, it } from 'vitest';

import {
  CANDIDATE_ERROR_CODES,
  isCandidateCommand,
  isTaskExecutionEnvelope,
  type TaskExecutionEnvelope,
} from './candidate.js';

describe('TaskExecutionEnvelope', () => {
  it('requires the complete task/candidate/base/scope revision tuple', () => {
    const envelope: TaskExecutionEnvelope = {
      taskId: '00000000-0000-4000-8000-000000000001' as never,
      projectId: '00000000-0000-4000-8000-000000000002' as never,
      candidateId: '00000000-0000-4000-8000-000000000003' as never,
      baseRevision: '0123456789abcdef',
      expectedScopeRevision: 3,
    };

    expect(isTaskExecutionEnvelope(envelope)).toBe(true);
    expect(
      isTaskExecutionEnvelope({
        ...envelope,
        expectedScopeRevision: -1,
      }),
    ).toBe(false);
    expect(
      isTaskExecutionEnvelope({
        taskId: envelope.taskId,
        projectId: envelope.projectId,
        baseRevision: envelope.baseRevision,
        expectedScopeRevision: envelope.expectedScopeRevision,
      }),
    ).toBe(false);
  });
});

describe('CandidateErrorCode', () => {
  it('pins the stable P0 error-code vocabulary', () => {
    expect(CANDIDATE_ERROR_CODES).toEqual(
      expect.arrayContaining([
        'TASK_BUSY',
        'TASK_NOT_ACTIVE',
        'TASK_PROJECT_MISMATCH',
        'TASK_CANDIDATE_MISMATCH',
        'TASK_BASE_REVISION_MISMATCH',
        'TASK_SCOPE_EXTENSION_PENDING',
        'STALE_SCOPE_REVISION',
        'STALE_SCOPE_EXTENSION_REQUEST',
        'SCOPE_EXTENSION_NOT_SUPERSET',
        'OPERATION_NOT_ALLOWED',
        'CANDIDATE_NOT_FOUND',
        'CANDIDATE_NOT_READY',
        'CANDIDATE_STALE',
        'CURRENT_NOT_CLEAN',
        'CANDIDATE_BASELINE_CHANGED',
        'UNEXPECTED_CANDIDATE_CHANGE',
        'VALIDATION_FAILED',
        'CANDIDATE_TRANSACTION_FAILED',
        'ORPHAN_CANDIDATE_RESOURCE',
      ]),
    );
  });
});

describe('Agent loss reconciliation command', () => {
  it('accepts a Core control command that identifies only the authoritative Project', () => {
    expect(
      isCandidateCommand({
        type: 'candidate.cancelActiveTaskForAgentLoss',
        requestId: 'agent-exit-1',
        projectId: '00000000-0000-4000-8000-000000000002',
      }),
    ).toBe(true);
  });
});

it('validates sound edit baselines and rejects out-of-range, duplicate or incompatible changes', () => {
  const guitar = {
    trackId: 'track.guitar',
    patch: { presetId: 'nylon-guitar', volume: 80 },
  };
  const command = {
    type: 'candidate.saveSound',
    projectId: '00000000-0000-4000-8000-000000000001',
    requestId: 'save',
    expected: { revision: 'c1', candidateId: null },
    edits: [guitar],
  };
  expect(isCandidateCommand(command)).toBe(true);
  for (const changes of [
    { expected: { revision: '' } },
    { edits: [] },
    { edits: [guitar, guitar] },
    { edits: [{ ...guitar, trackId: 'track.drums' }] },
    { edits: [{ ...guitar, patch: { volume: 128 } }] },
    { edits: [{ ...guitar, patch: { file: 'untrusted.sf2' } }] },
  ])
    expect(isCandidateCommand({ ...command, ...changes })).toBe(false);
});
