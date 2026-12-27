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

interface CompiledCandidateCacheEntry {
  readonly candidateId: CandidateId;
  readonly revision: string;
  readonly compositionSource: string;
  readonly soundConfigKey: string;
  readonly snapshot: CandidatePlaybackSnapshot;
}

/**
 * B-owned composition seam for Candidate audition. Compiles only a Ready
 * Candidate's worktree composition into a playback snapshot, mirroring
 * CurrentPlaybackReader. It never reads or writes Current, and it exposes no
 * Candidate worktree or authorization detail beyond the compiled snapshot.
 */
export class CandidatePlaybackReader {
  private cached: CompiledCandidateCacheEntry | null = null;

  constructor(private readonly source: CandidateCompositionSourcePort) {}

  async read(): Promise<CandidatePlaybackSnapshot | undefined> {
    const candidate = await this.source.readCandidateComposition();
    if (candidate === undefined) {
      this.cached = null;
      return undefined;
    }
    const soundConfigKey =
      candidate.soundConfig === undefined
        ? ''
        : JSON.stringify(candidate.soundConfig);
    if (
      this.cached !== null &&
      this.cached.candidateId === candidate.candidateId &&
      this.cached.revision === candidate.revision &&
      this.cached.compositionSource === candidate.compositionSource &&
      this.cached.soundConfigKey === soundConfigKey
    ) {
      return this.cached.snapshot;
    }

    const compiled = compileComposition(
      canonicalizeExternalAbc(candidate.compositionSource),
      candidate.soundConfig,
    );
    const snapshot: CandidatePlaybackSnapshot = {
      candidateId: candidate.candidateId,
      revision: candidate.revision,
      compilation: compiled.playback,
      timeline: compiled.timelineViewModel,
    };
    this.cached = {
      candidateId: candidate.candidateId,
      revision: candidate.revision,
      compositionSource: candidate.compositionSource,
      soundConfigKey,
      snapshot,
    };
    return snapshot;
  }
}
