import {
  TRACK_IDS,
  type SoundConfig,
  type EffectChain,
} from '@agent-music/contracts';
import { trackInstruments } from '../../shared/track-instruments.js';
import {
  BasicSoundBank,
  SoundBankLoader,
  SpessaSynthProcessor,
  SpessaSynthSequencer,
} from 'spessasynth_core';
import { parsePlaybackMidi } from '../opendaw-runtime/playback-midi.js';
import { encodeAudioBufferToWav } from './wav-encoder.js';

export const sampleRate = 44_100;
const quantum = 128;

export interface Stem {
  readonly left: Float32Array;
  readonly right: Float32Array;
  readonly effects: EffectChain;
}
export interface StudioMix {
  readonly frames: number;
  readonly stems: readonly Stem[];
}
export async function renderStudioWav(
  midiBytes: Uint8Array,
  soundFont: ArrayBuffer,
): Promise<Uint8Array> {
  const { frames, stems } = await renderStudioMix(midiBytes, soundFont);
  const mix = stems[0];
  if (!mix) throw new Error('Missing mix');
  return encodeMix(frames, mix.left, mix.right);
}
export async function renderStudioMix(
  midiBytes: Uint8Array,
  soundFont: ArrayBuffer,
  config?: SoundConfig,
): Promise<StudioMix> {
  const midi = parsePlaybackMidi(midiBytes);
  await BasicSoundBank.isSF3DecoderReady;
  const synth = new SpessaSynthProcessor(sampleRate, { eventsEnabled: false });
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
    // Keep up to two seconds of release after the final voice, including any written rests.
    const frames = Math.ceil(sampleRate * midi.duration);
    const limit = frames + 2 * sampleRate;
    const tracks = TRACK_IDS.flatMap((id) => {
      const effects = config?.tracks[id].effects;
      return effects?.some((effect) => !effect.bypass)
        ? [{ effects, channel: trackInstruments[id].channel }]
        : [];
    });
    // Only tracks with active inserts need their own stereo buffers. All others sum into the shared return.
    if (tracks.length && limit * 8 * (tracks.length + 1) > 512 * 1024 * 1024)
      throw new Error('Effect stems exceed the export memory budget');
    const stem = (effects: EffectChain): Stem => ({
      left: new Float32Array(limit),
      right: new Float32Array(limit),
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
    for (let offset = 0; offset < limit; offset += quantum) {
      sequencer.processTick();
      const count = Math.min(quantum, limit - offset);
      if (tracks.length)
        synth.processSplit(outputs, main.left, main.right, offset, count);
      else synth.process(main.left, main.right, offset, count);
    }
    return { frames, stems };
  } finally {
    synth.destroySynthProcessor();
  }
}
export function encodeMix(
  frames: number,
  left: Float32Array,
  right: Float32Array,
) {
  let length = frames;
  for (let i = left.length - 1; i >= frames; i--) {
    if (
      Math.abs(left[i] ?? 0) > 1 / 32768 ||
      Math.abs(right[i] ?? 0) > 1 / 32768
    ) {
      length = i + 1;
      break;
    }
  }
  return encodeAudioBufferToWav({
    sampleRate,
    length,
    numberOfChannels: 2,
    getChannelData: (channel) => (channel === 0 ? left : right),
  });
}
