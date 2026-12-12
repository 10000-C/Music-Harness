import processorUrl from 'spessasynth_lib/dist/spessasynth_processor.min.js?url';
import { loadStudioSoundFont } from './builtin-soundfont.js';
import { createPlaybackRuntime } from './playback-runtime.js';
import { SpessaSynthRuntimeAdapter } from './spessasynth-runtime-adapter.js';
import type { PlaybackRuntime } from './types.js';

export const createSpessaSynthPlaybackRuntime = (): PlaybackRuntime => {
  return createPlaybackRuntime(
    new SpessaSynthRuntimeAdapter({
      processorUrl,
      soundFontBuffer: loadStudioSoundFont(),
    }),
  );
};
