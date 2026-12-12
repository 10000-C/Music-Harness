import type {
  AgentExecutionId,
  ProjectId,
  TaskScope,
} from '@agent-music/contracts';
import { analyzeCanonicalComposition } from '@agent-music/workstation/core-runtime';
import { describe, expect, it } from 'vitest';
import type { MusicEvidence, Oracle, TrialArtifact } from '../domain/index.js';
import { gradeTrial } from './deterministic.js';

const abc = `X:1
T:Test
M:4/4
L:1/4
Q:1/4=120
K:C
V:track.drums
V:track.bass
V:track.guitar
V:track.keys
V:track.strings
V:track.winds
[V:track.drums] C4 |
[V:track.bass] z4 |
[V:track.guitar] z4 |
[V:track.keys] z4 |
[V:track.strings] z4 |
[V:track.winds] z4 |
`;
const music = (source: string): MusicEvidence => {
  const compiled = analyzeCanonicalComposition(source).playback;
  return {
    revision: 'r',
    ppq: compiled.midiDocument.ppq,
    totalTicks: compiled.totalTicks,
    meterMap: compiled.meterMap,
    tempoMap: compiled.tempoMap,
    keyMap: compiled.keyMap,
    tracks: compiled.midiDocument.tracks,
    midiBytes: Array.from(compiled.midiDocument.fileBytes),
  };
};
const before = music(abc.replace('C4', 'z4'));
const after = music(abc);
const fixture = (overrides: Partial<TrialArtifact> = {}): TrialArtifact => ({
  schemaVersion: 2,
  target: 'production-desktop',
  approvalPolicy: 'production-auto-approve',
  trialId: 't',
  caseId: 'c',
  variantId: 'v',
  mode: 'scripted',
  startedAt: '2026-10-22',
  durationMs: 10,
  projectId: '11111111-1111-4111-8111-111111111111' as ProjectId,
  initialCurrentRevision: before.revision,
  finalCurrentRevision: before.revision,
  executionOutcome: 'completed',
  validity: 'valid',
  turns: [
    {
      index: 0,
      mode: 'generation',
      text: 'drums',
      executionId: 'exec' as AgentExecutionId,
      executionOutcome: 'completed',
      before,
      after,
      assistantText: 'ready',
      candidate: { candidateId: 'id', revision: 'r', state: 'ready' },
      taskId: undefined,
    },
  ],
  stateAfter: { candidate: { state: 'ready' }, task: null },
  currentBefore: before,
  currentAfter: before,
  usage: {
    status: 'reported',
    inputTokens: 10,
    outputTokens: 5,
    totalTokens: 15,
  },
  diagnosticsComplete: true,
  eventPropagationComplete: true,
  codexTurns: 1,
  toolCalls: 2,
  failures: [],
  cleanupErrors: [],
  artifactPaths: { trace: 'trace.jsonl' },
  ...overrides,
});
const oracle: Oracle = {
  expectedOutcome: 'readyCandidate',
  requiredTrackIds: ['track.drums'],
  forbiddenChangeTrackIds: [],
};

describe('production evidence graders', () => {
  it('passes a completed production Candidate with musical changes', () => {
    expect(gradeTrial(fixture(), oracle).verdict).toBe('pass');
  });
  it('fails a no-op even if it reports completion and Ready', () => {
    const trial = fixture();
    expect(
      gradeTrial(
        fixture({
          turns: trial.turns.map((turn) => ({ ...turn, after: before })),
        }),
        oracle,
      ).verdict,
    ).toBe('fail');
  });
  it('fails changes to Current without Accept', () => {
    expect(gradeTrial(fixture({ currentAfter: after }), oracle).verdict).toBe(
      'fail',
    );
  });
  it('never treats incomplete IPC evidence as successful', () => {
    expect(
      gradeTrial(fixture({ validity: 'incomplete', stateAfter: null }), oracle)
        .verdict,
    ).toBe('unknown');
  });
  it('does not turn missing provider usage into a task failure', () => {
    expect(
      gradeTrial(
        fixture({
          usage: { status: 'missing', reason: 'provider omitted usage' },
        }),
        oracle,
      ).verdict,
    ).toBe('pass');
  });
  it('fails protected track changes and wrong requested properties', () => {
    expect(
      gradeTrial(fixture(), {
        ...oracle,
        forbiddenChangeTrackIds: ['track.drums'],
      }).verdict,
    ).toBe('fail');
    expect(
      gradeTrial(fixture(), { ...oracle, requiredTempo: 90 }).verdict,
    ).toBe('fail');
  });
  it('checks each scoped edit rather than just the final Candidate', () => {
    const scope: TaskScope = { type: 'wholeProject', trackIds: ['track.bass'] };
    const trial = fixture();
    const result = gradeTrial(
      fixture({
        turns: trial.turns.map((turn) => ({
          ...turn,
          mode: 'scopedEdit',
          scope,
        })),
      }),
      oracle,
    );
    expect(
      result.entries.find((item) => item.graderId === 'scope-preservation')
        ?.status,
    ).toBe('fail');
  });
});
