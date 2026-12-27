import {
  canonicalizeExternalAbc,
  compileComposition,
} from '../composition/index.js';
import type { ProjectAuthorityAccess } from './project-authority-access.js';

interface CompiledCurrentCacheEntry {
  readonly revision: string;
  readonly compositionSource: string;
  readonly soundConfigKey: string;
  readonly result: {
    readonly revision: string;
    readonly compilation: ReturnType<typeof compileComposition>['playback'];
    readonly timeline: ReturnType<
      typeof compileComposition
    >['timelineViewModel'];
  };
}

/**
 * B-owned composition seam: compile exactly the clean Current read through A1
 * authority. It neither writes Current nor exposes Candidate state.
 */
export class CurrentPlaybackReader {
  private cached: CompiledCurrentCacheEntry | null = null;

  constructor(private readonly authority: ProjectAuthorityAccess) {}

  async read(): Promise<{
    readonly revision: string;
    readonly compilation: ReturnType<typeof compileComposition>['playback'];
    readonly timeline: ReturnType<
      typeof compileComposition
    >['timelineViewModel'];
  }> {
    const current = await this.authority.readCleanCurrent();
    const soundConfigKey =
      current.soundConfig === undefined
        ? ''
        : JSON.stringify(current.soundConfig);
    if (
      this.cached !== null &&
      this.cached.revision === current.currentRevision &&
      this.cached.compositionSource === current.compositionSource &&
      this.cached.soundConfigKey === soundConfigKey
    ) {
      return this.cached.result;
    }

    const compiled = compileComposition(
      canonicalizeExternalAbc(current.compositionSource),
      current.soundConfig,
    );
    const result = {
      revision: current.currentRevision,
      compilation: compiled.playback,
      timeline: compiled.timelineViewModel,
    };
    this.cached = {
      revision: current.currentRevision,
      compositionSource: current.compositionSource,
      soundConfigKey,
      result,
    };
    return result;
  }
}
