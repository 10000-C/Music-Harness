import type { PlaybackCompilation } from '@agent-music/contracts';

export function secondsAtTick(
  compilation: PlaybackCompilation,
  targetTick: number,
): number {
  const tempos = [...compilation.tempoMap].sort(
    (left, right) => left.tick - right.tick,
  );
  let seconds = 0;
  let cursor = 0;
  const initialTempo = tempos.at(0);
  let bpm = initialTempo?.tick === 0 ? initialTempo.bpm : 120;
  for (const tempo of tempos) {
    if (tempo.tick <= cursor) {
      bpm = tempo.bpm;
      continue;
    }
    if (tempo.tick >= targetTick) break;
    seconds +=
      ((tempo.tick - cursor) * 60) / (bpm * compilation.midiDocument.ppq);
    cursor = tempo.tick;
    bpm = tempo.bpm;
  }
  return (
    seconds +
    ((targetTick - cursor) * 60) / (bpm * compilation.midiDocument.ppq)
  );
}
