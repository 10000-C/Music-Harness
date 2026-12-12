import {
  TRACK_IDS,
  DEFAULT_SOUND_CONFIG,
  type SoundConfig,
  type PlaybackCompilation,
  type TimelineViewModel,
} from '@agent-music/contracts';

import { compileCanonicalAbc } from './canonical-abc.js';
import type { CanonicalAbcCompilation } from './composition-types.js';
import { createStandardMidiDocument } from './midi-document.js';
import {
  createScopeMappingCache,
  type ScopeMappingCache,
} from './scope-mapping.js';
import { createTimelineViewModel } from './timeline-view-model.js';

export interface CompositionCompilation extends CanonicalAbcCompilation {
  readonly playback: PlaybackCompilation;
  readonly scopeMapping: ScopeMappingCache;
  readonly timelineViewModel: TimelineViewModel;
}

export const compileComposition = (
  source: string,
  soundConfig: SoundConfig = DEFAULT_SOUND_CONFIG,
): CompositionCompilation => {
  const canonical = compileCanonicalAbc(source);
  return {
    ...canonical,
    playback: {
      soundConfig,
      midiDocument: createStandardMidiDocument(canonical, soundConfig),
      totalTicks: canonical.totalTicks,
      trackIds: TRACK_IDS,
      meterMap: canonical.meterMap,
      tempoMap: canonical.tempoMap,
      keyMap: canonical.keyMap,
    },
    scopeMapping: createScopeMappingCache(canonical),
    timelineViewModel: createTimelineViewModel(canonical),
  };
};
