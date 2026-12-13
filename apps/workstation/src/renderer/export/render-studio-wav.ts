import {
  TRACK_IDS,
  type SoundConfig,
  type TrackId,
  type EffectChain,
} from '@agent-music/contracts';
import { channelForTrack } from '../../shared/track-instruments.js';
import {
  MAX_WAV_FRAMES,
  WAV_CHUNK_FRAMES,
  WAV_RATE,
} from '../../shared/wav-format.js';
import {
  BasicSoundBank,
  SoundBankLoader,
  SpessaSynthProcessor,
  SpessaSynthSequencer,
} from 'spessasynth_core';
import { parsePlaybackMidi } from '../opendaw-runtime/playback-midi.js';

const quantum = 128;
export interface Stem {
  readonly left: Float32Array;
  readonly right: Float32Array;
  readonly effects: EffectChain;
}
export interface StudioBlock {
  readonly scoreFrames: number;
  readonly offset: number;
  readonly stems: readonly Stem[];
}

export interface RenderOptions {
  readonly maxFrames?: number;
  readonly trackIds?: readonly TrackId[];
  readonly includeEffects?: boolean;
}

export async function* renderStudioBlocks(
  midiBytes: Uint8Array,
  soundFont: ArrayBuffer,
  config?: SoundConfig,
  options: RenderOptions = {},
): AsyncGenerator<StudioBlock, void> {
  const midi = parsePlaybackMidi(midiBytes);
  const scoreFrames = Math.ceil(WAV_RATE * midi.duration);
  const limit = scoreFrames + 2 * WAV_RATE;
  if (
    !Number.isSafeInteger(scoreFrames) ||
    scoreFrames < 1 ||
    limit > MAX_WAV_FRAMES
  )
    throw new Error('Invalid WAV duration');
  const selected = options.trackIds ?? TRACK_IDS;
  const tracks = selected.flatMap((id) => {
    if (options.includeEffects === false) return [];
    const effects = config?.tracks[id].effects;
    return effects?.some((effect) => !effect.bypass)
      ? [{ effects, channel: channelForTrack(id, config) }]
      : [];
  });
  await BasicSoundBank.isSF3DecoderReady;
  const synth = new SpessaSynthProcessor(WAV_RATE, { eventsEnabled: false });
  try {
    synth.soundBankManager.addSoundBank(
      SoundBankLoader.fromArrayBuffer(soundFont),
      'workstation',
    );
    const sequencer = new SpessaSynthSequencer(synth);
    sequencer.skipToFirstNoteOn = false;
    sequencer.loopCount = 0;
    sequencer.loadNewSongList([midi]);
    sequencer.play();
    if (options.includeEffects === false)
      synth.setSystemParameter('effectsEnabled', false);
    for (const id of TRACK_IDS) {
      if (!selected.includes(id))
        synth.midiChannels[channelForTrack(id, config)]?.setSystemParameter(
          'isMuted',
          true,
        );
    }
    for (let offset = 0; offset < limit; offset += WAV_CHUNK_FRAMES) {
      const length = Math.min(WAV_CHUNK_FRAMES, limit - offset);
      const stem = (effects: EffectChain): Stem => ({
        left: new Float32Array(length),
        right: new Float32Array(length),
        effects,
      });
      const main = stem([]);
      const outputs = Array.from({ length: 16 }, () => [main.left, main.right]);
      const stems = [
        main,
        ...tracks.map(({ effects, channel }) => {
          const part = stem(effects);
          outputs[channel] = [part.left, part.right];
          return part;
        }),
      ];
      for (let start = 0; start < length; start += quantum) {
        sequencer.processTick();
        const count = Math.min(quantum, length - start);
        if (tracks.length)
          synth.processSplit(outputs, main.left, main.right, start, count);
        else synth.process(main.left, main.right, start, count);
      }
      yield { scoreFrames, offset, stems };
    }
  } finally {
    synth.destroySynthProcessor();
  }
}
