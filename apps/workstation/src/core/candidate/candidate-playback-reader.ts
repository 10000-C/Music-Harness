import type { CandidateId, SoundConfig } from '@agent-music/contracts';

import {
  canonicalizeExternalAbc,
  compileComposition,
} from '../composition/index.js';

export interface CandidateCompositionSourcePort {
  readCandidateComposition(): Promise<
    | {
        readonly candidateId: CandidateId;
        readonly revision: string;
        readonly compositionSource: string;
        readonly soundConfig?: SoundConfig;
      }
    | undefined
  >;
}

export type CandidatePlaybackSnapshot = Readonly<{
  readonly candidateId: CandidateId;
  readonly revision: string;
  readonly compilation: ReturnType<typeof compileComposition>['playback'];
  readonly timeline: ReturnType<typeof compileComposition>['timelineViewModel'];
}>;

/**
 * B-owned composition seam for Candidate audition. Compiles only a Ready
 * Candidate's worktree composition into a playback snapshot, mirroring
 * CurrentPlaybackReader. It never reads or writes Current, and it exposes no
 * Candidate worktree or authorization detail beyond the compiled snapshot.
 */
export class CandidatePlaybackReader {
  constructor(private readonly source: CandidateCompositionSourcePort) {}

  async read(): Promise<CandidatePlaybackSnapshot | undefined> {
    const candidate = await this.source.readCandidateComposition();
    if (candidate === undefined) {
      return undefined;
    }
    const compiled = compileComposition(
      canonicalizeExternalAbc(candidate.compositionSource),
      candidate.soundConfig,
    );
    return {
      candidateId: candidate.candidateId,
      revision: candidate.revision,
      compilation: compiled.playback,
      timeline: compiled.timelineViewModel,
    };
  }
}
