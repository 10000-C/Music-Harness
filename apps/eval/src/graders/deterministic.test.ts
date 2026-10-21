import type { ProjectId } from '@agent-music/contracts';
import { describe, expect, it } from 'vitest';

import type { Oracle, TrialArtifact } from '../domain/index.js';
import { gradeTrial } from './deterministic.js';

const abc = [
  'X:1',
  'T:Test',
  'M:4/4',
  'L:1/4',
  'Q:1/4=120',
  'K:C',
  'V:track.drums',
  'V:track.bass',
  'V:track.guitar',
  'V:track.keys',
  'V:track.strings',
  'V:track.winds',
  '[V:track.drums] C4 |',
  '[V:track.bass] z4 |',
  '[V:track.guitar] z4 |',
  '[V:track.keys] z4 |',
  '[V:track.strings] z4 |',
  '[V:track.winds] z4 |',
  '',
].join('\n');

const trial = (overrides: Partial<TrialArtifact> = {}): TrialArtifact => ({
  schemaVersion: 1,
  trialId: 'trial-1',
  caseId: 'case-1',
  variantId: 'v1',
  mode: 'scripted',
  startedAt: '2026-10-21T00:00:00.000Z',
  durationMs: 10,
  projectId: '11111111-1111-4111-8111-111111111111' as ProjectId,
  initialCurrentRevision: 'rev-a',
  finalCurrentRevision: 'rev-a',
  executionOutcome: 'completed',
  validity: 'valid',
  turns: [
    {
      index: 0,
      mode: 'generation',
      text: 'make drums',
      executionOutcome: 'completed',
      candidate: {
        candidateId: 'c',
        revision: 'r',
        state: 'ready',
      },
      taskId: undefined,
      candidateAbc: abc,
    },
  ],
  stateAfter: { candidate: { state: 'ready' }, task: undefined },
  usage: {
    status: 'reported',
    inputTokens: 10,
    outputTokens: 5,
    totalTokens: 15,
  },
  modelCalls: 1,
  toolCalls: 2,
  failures: [],
  artifactPaths: { trace: 'trace.jsonl' },
  ...overrides,
});

const oracle = (overrides: Partial<Oracle> = {}): Oracle => ({
  expectedOutcome: 'readyCandidate',
  requiredTrackIds: ['track.drums'],
  forbiddenChangeTrackIds: [],
  ...overrides,
});

describe('gradeTrial', () => {
  it('passes a compiled, requested Ready Candidate without touching Current', () => {
    expect(gradeTrial(trial(), oracle()).verdict).toBe('pass');
  });

  it('does not pass a no-op Candidate for a task that required music', () => {
    const empty = abc.replace('[V:track.drums] C4 |', '[V:track.drums] z4 |');
    const [turn] = trial().turns;
    if (turn === undefined) {
      throw new Error('Fixture has no turn');
    }
    expect(
      gradeTrial(trial({ turns: [{ ...turn, candidateAbc: empty }] }), oracle())
        .verdict,
    ).toBe('fail');
  });

  it('fails when Current changed without an Accept', () => {
    const report = gradeTrial(
      trial({ finalCurrentRevision: 'rev-b' }),
      oracle(),
    );
    expect(
      report.entries.find((item) => item.graderId === 'current-integrity'),
    ).toMatchObject({
      status: 'fail',
    });
    expect(report.verdict).toBe('fail');
  });

  it('reports unknown instead of pass when evidence is invalid', () => {
    const report = gradeTrial(
      trial({ validity: 'invalid', invalidReason: 'provider failed' }),
      oracle(),
    );
    expect(report.verdict).toBe('unknown');
  });

  it('compares musical facts rather than requiring one fixed note spelling', () => {
    expect(
      gradeTrial(
        trial(),
        oracle({
          requiredTempo: 120,
          requiredMeter: { numerator: 4, denominator: 4 },
        }),
      ).verdict,
    ).toBe('pass');
    expect(
      gradeTrial(trial(), oracle({ requiredTempo: 90 })).entries.find(
        (item) => item.graderId === 'requested-properties',
      )?.status,
    ).toBe('fail');
  });
});
