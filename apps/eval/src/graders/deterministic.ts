import type {
  GradeEntry,
  GradeReport,
  MusicEvidence,
  Oracle,
  TrialArtifact,
} from '../domain/index.js';

export const GRADER_SET_VERSION = 'production-desktop-v2';
const entry = (
  graderId: string,
  pass: boolean,
  detail: string,
): GradeEntry => ({
  graderId,
  status: pass ? 'pass' : 'fail',
  detail,
  evidence: ['manifest.json'],
});

const musicalValue = (music: MusicEvidence) => ({
  totalTicks: music.totalTicks,
  tempoMap: music.tempoMap,
  meterMap: music.meterMap,
  keyMap: music.keyMap,
  tracks: music.tracks,
});
const equalMusic = (a: MusicEvidence, b: MusicEvidence) =>
  JSON.stringify(musicalValue(a)) === JSON.stringify(musicalValue(b));

const validMusic = (music: MusicEvidence): boolean =>
  music.totalTicks > 0 &&
  music.ppq > 0 &&
  music.tracks.length === 6 &&
  music.midiBytes.slice(0, 4).join(',') === '77,84,104,100' &&
  music.tracks.every((track) =>
    track.notes.every(
      (note) =>
        note.startTick >= 0 &&
        note.durationTick > 0 &&
        note.startTick + note.durationTick <= music.totalTicks &&
        note.pitch >= 0 &&
        note.pitch <= 127 &&
        note.velocity > 0 &&
        note.velocity <= 127,
    ),
  );

const gradeOutcome = (trial: TrialArtifact, oracle: Oracle): GradeEntry => {
  const last = trial.turns.at(-1);
  if (oracle.expectedOutcome === 'readyCandidate')
    return entry(
      'outcome',
      trial.executionOutcome === 'completed' &&
        last?.candidate?.state === 'ready' &&
        last.after !== null &&
        trial.turns.every((turn) => turn.executionOutcome === 'completed'),
      'All requested turns must complete with a Ready Candidate',
    );
  if (oracle.expectedOutcome === 'cancelled')
    return entry(
      'outcome',
      trial.executionOutcome === 'cancelled',
      'Cancellation must be observed through the production Agent event channel',
    );
  return entry(
    'outcome',
    trial.executionOutcome === 'completed' &&
      trial.turns.every(
        (turn) => turn.after === null || equalMusic(turn.before, turn.after),
      ),
    'No requested music changes occurred',
  );
};

const scopePreserved = (trial: TrialArtifact): boolean =>
  trial.turns.every((turn) => {
    if (!turn.after || !turn.scope) return true;
    const scope = turn.scope;
    const protectedView = (music: MusicEvidence) =>
      music.tracks.map((track) => {
        const notes = track.notes.flatMap((note) => {
          if (!scope.trackIds.includes(track.trackId)) return [note];
          if (scope.type === 'wholeProject') return [];
          const end = note.startTick + note.durationTick;
          const intervals = [
            [note.startTick, Math.min(end, scope.startTick)],
            [Math.max(note.startTick, scope.endTick), end],
          ];
          return intervals
            .filter(
              ([start, stop]) =>
                start !== undefined && stop !== undefined && start < stop,
            )
            .map(([start, stop]) => ({
              ...note,
              startTick: start,
              durationTick: Number(stop) - Number(start),
            }));
        });
        return { trackId: track.trackId, notes };
      });
    const globalAllowed =
      scope.type === 'wholeProject' && scope.trackIds.length === 6;
    return (
      JSON.stringify(protectedView(turn.before)) ===
        JSON.stringify(protectedView(turn.after)) &&
      (globalAllowed ||
        (turn.before.totalTicks === turn.after.totalTicks &&
          JSON.stringify([
            turn.before.tempoMap,
            turn.before.meterMap,
            turn.before.keyMap,
          ]) ===
            JSON.stringify([
              turn.after.tempoMap,
              turn.after.meterMap,
              turn.after.keyMap,
            ])))
    );
  });

export const gradeTrial = (
  trial: TrialArtifact,
  oracle: Oracle,
): GradeReport => {
  if (
    trial.validity !== 'valid' ||
    !trial.currentBefore ||
    !trial.currentAfter ||
    !trial.stateAfter
  )
    return {
      graderSetVersion: GRADER_SET_VERSION,
      verdict: 'unknown',
      entries: [
        {
          graderId: 'evaluation-validity',
          status: 'unknown',
          detail: trial.invalidReason ?? 'Missing production evidence',
        },
      ],
    };
  const last = trial.turns.at(-1);
  const after = last?.after;
  const entries: GradeEntry[] = [
    gradeOutcome(trial, oracle),
    entry(
      'event-propagation',
      trial.eventPropagationComplete,
      'Ready Candidate events must reach the production preload subscription',
    ),
    entry(
      'current-integrity',
      trial.currentBefore.revision === trial.currentAfter.revision &&
        equalMusic(trial.currentBefore, trial.currentAfter),
      'Current authority must remain unchanged without Accept',
    ),
    entry(
      'lifecycle',
      trial.stateAfter.task === null &&
        trial.stateAfter.candidate?.state !== 'active',
      'No active Task remains in the production state',
    ),
    entry(
      'scope-preservation',
      scopePreserved(trial),
      'Protected musical events and global facts are preserved',
    ),
    entry(
      'composition-valid',
      trial.turns.every((turn) => !turn.after || validMusic(turn.after)),
      'Production playback snapshots contain valid six-track MIDI facts',
    ),
  ];
  if (oracle.expectedOutcome === 'readyCandidate')
    entries.push(
      entry(
        'required-change',
        !!last && !!after && !equalMusic(last.before, after),
        'The requested generation/edit must not be a no-op',
      ),
    );
  if (oracle.expectedOutcome === 'cancelled' && last)
    entries.push(
      entry(
        'rollback',
        equalMusic(last.before, last.after ?? trial.currentAfter),
        'Cancellation preserves the Task baseline, including previous Candidate work',
      ),
    );
  if (oracle.requiredTrackIds.length)
    entries.push(
      entry(
        'required-tracks',
        !!after &&
          oracle.requiredTrackIds.every((id) =>
            after.tracks.some(
              (track) => track.trackId === id && track.notes.length > 0,
            ),
          ),
        'Requested tracks contain notes',
      ),
    );
  if (oracle.forbiddenChangeTrackIds.length)
    entries.push(
      entry(
        'protected-tracks',
        trial.turns.every(
          (turn) =>
            !turn.after ||
            oracle.forbiddenChangeTrackIds.every(
              (id) =>
                JSON.stringify(
                  turn.before.tracks.find((t) => t.trackId === id),
                ) ===
                JSON.stringify(
                  turn.after?.tracks.find((t) => t.trackId === id),
                ),
            ),
        ),
        'Explicitly protected tracks are unchanged',
      ),
    );
  if (oracle.requiredTempo !== undefined || oracle.requiredMeter !== undefined)
    entries.push(
      entry(
        'requested-properties',
        !!after &&
          (oracle.requiredTempo === undefined ||
            after.tempoMap[0]?.bpm === oracle.requiredTempo) &&
          (oracle.requiredMeter === undefined ||
            (after.meterMap[0]?.numerator === oracle.requiredMeter.numerator &&
              after.meterMap[0].denominator ===
                oracle.requiredMeter.denominator)),
        'Requested tempo and meter hold',
      ),
    );
  entries.push({
    graderId: 'usage-summary',
    status: trial.usage.status === 'reported' ? 'pass' : 'unknown',
    detail:
      trial.usage.status === 'reported'
        ? `${String(trial.usage.totalTokens)} provider-reported tokens`
        : trial.usage.reason,
  });
  const mandatory = entries.filter((item) => item.graderId !== 'usage-summary');
  return {
    graderSetVersion: GRADER_SET_VERSION,
    verdict: mandatory.some((item) => item.status === 'fail')
      ? 'fail'
      : mandatory.some((item) => item.status === 'unknown')
        ? 'unknown'
        : 'pass',
    entries,
  };
};
