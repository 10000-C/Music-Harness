import {
  BasicSoundBank,
  SoundBankLoader,
  SpessaSynthProcessor,
  SpessaSynthSequencer,
} from 'spessasynth_core';
import { parsePlaybackMidi } from '../opendaw-runtime/playback-midi.js';
import { encodeAudioBufferToWav } from './wav-encoder.js';

const sampleRate = 44_100;
const quantum = 128;

export async function renderStudioWav(
  midiBytes: Uint8Array,
  soundFont: ArrayBuffer,
): Promise<Uint8Array> {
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
    const left = new Float32Array(limit);
    const right = new Float32Array(limit);
    let length = frames;
    for (let offset = 0; offset < limit; offset += quantum) {
      sequencer.processTick();
      synth.process(left, right, offset, Math.min(quantum, limit - offset));
    }
    for (let i = limit - 1; i >= frames; i--) {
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
  } finally {
    synth.destroySynthProcessor();
  }
}
