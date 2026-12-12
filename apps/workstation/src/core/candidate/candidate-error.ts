import {
  isTaskScope,
  type TaskScope,
  type CandidateErrorCode,
} from '@agent-music/contracts';

import { CompositionValidationError } from '../composition/index.js';
import { ProjectError } from '../project/project-error.js';

export class CandidateError extends Error {
  public constructor(
    readonly code: CandidateErrorCode,
    message: string,
    readonly details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = 'CandidateError';
  }
}

export const normalizeCandidateError = (
  error: unknown,
  fallbackMessage = 'Candidate transaction failed',
): CandidateError => {
  if (error instanceof CandidateError) {
    return error;
  }
  if (
    error instanceof ProjectError &&
    error.code === 'CURRENT_WORKTREE_DIRTY'
  ) {
    return new CandidateError(
      'CURRENT_NOT_CLEAN',
      'Current must be clean before Candidate operations continue',
    );
  }
  if (error instanceof CompositionValidationError) {
    return new CandidateError(
      'VALIDATION_FAILED',
      'Composition validation failed',
      {
        validation: error.report,
      },
    );
  }
  return new CandidateError('CANDIDATE_TRANSACTION_FAILED', fallbackMessage);
};

// Core reports whole-track lengths. A time-range edit only owns the fragment between its boundaries.
const replacementLengthMessage = (
  error: CompositionValidationError,
  scope: TaskScope,
  totalTicks: number,
): string | undefined => {
  const issue = error.report.issues[0];
  if (scope.type !== 'timeRange' || issue?.code !== 'TRACK_LENGTH_MISMATCH')
    return undefined;
  const tracks = issue.details?.tracks;
  if (!tracks || typeof tracks !== 'object') return undefined;
  const expected = scope.endTick - scope.startTick;
  const differences = Object.entries(tracks).flatMap(([id, ticks]) => {
    if (typeof ticks !== 'number' || ticks === totalTicks) return [];
    const delta = ticks - totalTicks;
    return [
      `${id}: expected ${String(expected)} ticks, got ${String(expected + delta)} (${delta < 0 ? 'short' : 'long'} by ${String(Math.abs(delta))})`,
    ];
  });
  return differences.length
    ? `TRACK_LENGTH_MISMATCH in replacement: ${differences.join('; ')}. Recount each bar and retry the same range.`
    : undefined;
};

export const tagCandidateValidationPhase = (
  error: unknown,
  source: 'currentComposition' | { scope: TaskScope; totalTicks: number },
): unknown => {
  if (!(error instanceof CompositionValidationError)) {
    return error;
  }
  const message =
    source === 'currentComposition'
      ? undefined
      : replacementLengthMessage(error, source.scope, source.totalTicks);
  return new CandidateError(
    'VALIDATION_FAILED',
    message ?? 'Composition validation failed',
    {
      validation: error.report,
      phase:
        source === 'currentComposition' ? 'currentComposition' : 'replacement',
    },
  );
};

export interface CandidateErrorPayload {
  readonly code: CandidateErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

const safeCandidateErrorDetails = (
  error: CandidateError,
): Readonly<Record<string, unknown>> | undefined => {
  if (error.code === 'VALIDATION_FAILED') {
    const validation = error.details?.validation;
    const phase = error.details?.phase;
    if (validation === undefined) {
      return undefined;
    }
    return {
      validation,
      ...(phase === 'currentComposition' || phase === 'replacement'
        ? { phase }
        : {}),
    };
  }
  if (error.code === 'TASK_SCOPE_EXTENSION_PENDING') {
    const requestId = error.details?.requestId;
    const requestedScope = error.details?.requestedScope;
    const fromScopeRevision = error.details?.fromScopeRevision;
    const createdAt = error.details?.createdAt;
    return {
      ...(typeof requestId === 'string' ? { requestId } : {}),
      ...(isTaskScope(requestedScope) ? { requestedScope } : {}),
      ...(typeof fromScopeRevision === 'number' ? { fromScopeRevision } : {}),
      ...(typeof createdAt === 'string' ? { createdAt } : {}),
    };
  }
  if (error.code === 'UNEXPECTED_CANDIDATE_CHANGE') {
    const projectJsonChangedFromBase =
      error.details?.projectJsonChangedFromBase;
    const unexpectedPaths = error.details?.unexpectedPaths;
    return {
      ...(typeof projectJsonChangedFromBase === 'boolean'
        ? { projectJsonChangedFromBase }
        : {}),
      ...(Array.isArray(unexpectedPaths) &&
      unexpectedPaths.every((path) => typeof path === 'string')
        ? { unexpectedPaths }
        : {}),
    };
  }
  if (error.code === 'ORPHAN_CANDIDATE_RESOURCE') {
    const candidateId = error.details?.candidateId;
    return typeof candidateId === 'string' ? { candidateId } : undefined;
  }
  return undefined;
};

export const candidateErrorPayload = (
  error: unknown,
  fallbackMessage = 'Candidate transaction failed',
): CandidateErrorPayload => {
  const normalized =
    error instanceof CandidateError
      ? error
      : new CandidateError('CANDIDATE_TRANSACTION_FAILED', fallbackMessage);
  const details = safeCandidateErrorDetails(normalized);
  return {
    code: normalized.code,
    message: normalized.message,
    ...(details === undefined ? {} : { details }),
  };
};
