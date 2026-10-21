import {
  analyzeCanonicalComposition,
  type CompositionCompilation,
} from '@agent-music/workstation/core-runtime';

import type {
  GradeEntry,
  GradeReport,
  Oracle,
  TrialArtifact,
} from '../domain/index.js';

export const GRADER_SET_VERSION = 'deterministic-v1';

interface MusicFacts {
  readonly trackIds: readonly string[];
  readonly totalTicks: number;
  readonly tempo: number | undefined;
  readonly meter: { readonly numerator: number; readonly denominator: number };
  readonly noteCounts: Readonly<Record<string, number>>;
}

const musicFacts = (abc: string): MusicFacts => {
  const compiled: CompositionCompilation = analyzeCanonicalComposition(abc);
  return {
    trackIds: compiled.tracks.map((track) => track.trackId),
    totalTicks: compiled.totalTicks,
    tempo: compiled.tempoMap[0]?.bpm,
    meter: {
      numerator: compiled.meterMap[0]?.numerator ?? 0,
      denominator: compiled.meterMap[0]?.denominator ?? 0,
    },
    noteCounts: Object.fromEntries(
      compiled.tracks.map((track) => [
        track.trackId,
        track.events.filter((event) => event.type === 'note').length,
      ]),
    ),
  };
};

const entry = (
  graderId: string,
  status: GradeEntry['status'],
  detail: string,
  evidence?: readonly string[],
): GradeEntry => ({
  graderId,
  status,
  detail,
  ...(evidence === undefined ? {} : { evidence }),
});

const gradeOutcome = (trial: TrialArtifact, oracle: Oracle): GradeEntry => {
  const lastTurn = trial.turns.at(-1);
  const ready = lastTurn?.candidateAbc !== undefined;
  switch (oracle.expectedOutcome) {
    case 'readyCandidate':
      return ready
        ? entry('outcome', 'pass', 'Final turn produced a Ready Candidate')
        : entry('outcome', 'fail', 'No Ready Candidate was produced', [
            'manifest.json#turns',
          ]);
    case 'unchanged':
      return trial.finalCurrentRevision === trial.initialCurrentRevision
        ? entry('outcome', 'pass', 'Current was unchanged')
        : entry('outcome', 'fail', 'Current changed without an Accept');
    case 'cancelled':
      return trial.executionOutcome === 'cancelled'
        ? entry('outcome', 'pass', 'Execution ended cancelled')
        : entry(
            'outcome',
            'fail',
            `Expected cancellation, got ${trial.executionOutcome}`,
          );
    case 'rejected':
      return ready
        ? entry('outcome', 'fail', 'Rejected plan still produced a Candidate')
        : entry('outcome', 'pass', 'No Candidate was produced');
  }
};

const gradeComposition = (trial: TrialArtifact): GradeEntry => {
  const abc = trial.turns.at(-1)?.candidateAbc;
  if (abc === undefined) {
    return entry(
      'composition-valid',
      'notApplicable',
      'No Ready Candidate to compile',
    );
  }
  try {
    const facts = musicFacts(abc);
    return entry(
      'composition-valid',
      'pass',
      `Compiled ${String(facts.totalTicks)} ticks across ${String(facts.trackIds.length)} tracks`,
    );
  } catch (error) {
    return entry(
      'composition-valid',
      'fail',
      error instanceof Error ? error.message : 'Composition did not compile',
    );
  }
};

const gradeRequestedTracks = (
  trial: TrialArtifact,
  oracle: Oracle,
): GradeEntry => {
  if (oracle.requiredTrackIds.length === 0) {
    return entry(
      'required-tracks',
      'notApplicable',
      'No track requirement declared',
    );
  }
  const abc = trial.turns.at(-1)?.candidateAbc;
  if (abc === undefined) {
    return entry('required-tracks', 'fail', 'No Ready Candidate to inspect');
  }
  try {
    const facts = musicFacts(abc);
    const empty = oracle.requiredTrackIds.filter(
      (trackId) => (facts.noteCounts[trackId] ?? 0) === 0,
    );
    return empty.length === 0
      ? entry('required-tracks', 'pass', 'Required tracks contain notes')
      : entry(
          'required-tracks',
          'fail',
          `Tracks contain no notes: ${empty.join(', ')}`,
        );
  } catch (error) {
    return entry(
      'required-tracks',
      'unknown',
      error instanceof Error ? error.message : 'Unknown compile failure',
    );
  }
};

const gradeProperties = (trial: TrialArtifact, oracle: Oracle): GradeEntry => {
  if (
    oracle.requiredTempo === undefined &&
    oracle.requiredMeter === undefined
  ) {
    return entry(
      'requested-properties',
      'notApplicable',
      'No tempo or meter requirement declared',
    );
  }
  const abc = trial.turns.at(-1)?.candidateAbc;
  if (abc === undefined) {
    return entry('requested-properties', 'fail', 'No Ready Candidate');
  }
  const facts = musicFacts(abc);
  const problems: string[] = [];
  if (
    oracle.requiredTempo !== undefined &&
    facts.tempo !== oracle.requiredTempo
  ) {
    problems.push(
      `tempo ${String(facts.tempo)} != ${String(oracle.requiredTempo)}`,
    );
  }
  if (
    oracle.requiredMeter !== undefined &&
    (facts.meter.numerator !== oracle.requiredMeter.numerator ||
      facts.meter.denominator !== oracle.requiredMeter.denominator)
  ) {
    problems.push(
      `meter ${String(facts.meter.numerator)}/${String(facts.meter.denominator)} != ${String(oracle.requiredMeter.numerator)}/${String(oracle.requiredMeter.denominator)}`,
    );
  }
  return problems.length === 0
    ? entry('requested-properties', 'pass', 'Requested properties hold')
    : entry('requested-properties', 'fail', problems.join('; '));
};

const gradeCurrentIntegrity = (trial: TrialArtifact): GradeEntry =>
  trial.finalCurrentRevision === trial.initialCurrentRevision
    ? entry('current-integrity', 'pass', 'Current revision is unchanged')
    : entry(
        'current-integrity',
        'fail',
        'Current changed without an explicit Accept',
      );

const gradeLifecycle = (trial: TrialArtifact): GradeEntry => {
  if (trial.stateAfter.task !== undefined) {
    return entry(
      'lifecycle',
      'fail',
      'A Task is still active after the execution',
    );
  }
  if (
    trial.stateAfter.candidate?.state === 'active' &&
    trial.turns.at(-1)?.candidateAbc === undefined
  ) {
    return entry(
      'lifecycle',
      'notApplicable',
      'Candidate remains in progress without a Ready artifact',
    );
  }
  return entry('lifecycle', 'pass', 'No active Task remains');
};

const gradeUsage = (trial: TrialArtifact): GradeEntry =>
  trial.usage.status === 'reported'
    ? entry(
        'usage-summary',
        'pass',
        `${String(trial.usage.totalTokens)} tokens across ${String(trial.modelCalls)} model calls`,
      )
    : entry('usage-summary', 'unknown', trial.usage.reason);

const allEntries = (trial: TrialArtifact, oracle: Oracle): GradeEntry[] => [
  gradeOutcome(trial, oracle),
  gradeComposition(trial),
  gradeRequestedTracks(trial, oracle),
  gradeProperties(trial, oracle),
  gradeCurrentIntegrity(trial),
  gradeLifecycle(trial),
  gradeUsage(trial),
];

/**
 * Deterministic grading only. Subjective musical quality is deliberately out
 * of scope here, so no score can pass on "it compiled" alone.
 */
export const gradeTrial = (
  trial: TrialArtifact,
  oracle: Oracle,
): GradeReport => {
  if (trial.validity === 'invalid') {
    return {
      graderSetVersion: GRADER_SET_VERSION,
      verdict: 'unknown',
      entries: [
        entry(
          'evaluation-validity',
          'unknown',
          trial.invalidReason ?? 'Trial evidence is invalid',
        ),
      ],
    };
  }
  const entries = allEntries(trial, oracle);
  const failed = entries.some(
    (item) => item.status === 'fail' || item.status === 'unknown',
  );
  return {
    graderSetVersion: GRADER_SET_VERSION,
    verdict: failed ? 'fail' : 'pass',
    entries,
  };
};
