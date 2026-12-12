import { readFile } from 'node:fs/promises';
import { TRACK_IDS } from '@agent-music/contracts';
import {
  BasicMIDI,
  BasicSoundBank,
  SoundBankLoader,
  SpessaSynthProcessor,
  SpessaSynthSequencer,
} from 'spessasynth_core';
import { expect, it } from 'vitest';
import {
  canonicalizeExternalAbc,
  compileComposition,
} from '../src/core/composition/index.js';

it('plays each track through its own sampled preset, including the GM kit on channel 10', async () => {
  const source = `X:1
T:Six instruments
M:4/4
L:1/4
Q:1/4=120
K:C
${TRACK_IDS.map((id) => `V:${id}`).join('\n')}
[V:track.drums] C,,4 |
[V:track.bass] C,4 |
[V:track.guitar] E4 |
[V:track.keys] C4 |
[V:track.strings] C4 |
[V:track.winds] c4 |
`;
  const { midiDocument } = compileComposition(
    canonicalizeExternalAbc(source),
  ).playback;
  const bytes = await readFile(
    new URL('../src/renderer/public/soundfonts/studio.sf3', import.meta.url),
  );
  await BasicSoundBank.isSF3DecoderReady;
  const bank = SoundBankLoader.fromArrayBuffer(Uint8Array.from(bytes).buffer);
  const synth = new SpessaSynthProcessor(44100);
  try {
    synth.soundBankManager.addSoundBank(bank, 'studio');
    const sequence = new SpessaSynthSequencer(synth);
    sequence.loadNewSongList([
      BasicMIDI.fromArrayBuffer(Uint8Array.from(midiDocument.fileBytes).buffer),
    ]);
    sequence.play();
    const channels = Array.from({ length: 16 }, () => [
      new Float32Array(128),
      new Float32Array(128),
    ]);
    const peaks = channels.map(() => 0);
    for (let block = 0; block < 96; block++) {
      sequence.processTick();
      synth.processSplit(
        channels,
        new Float32Array(128),
        new Float32Array(128),
      );
      channels.forEach((pair, i) => {
        peaks[i] = Math.max(
          peaks[i] ?? 0,
          ...pair.map((data) => Math.max(...data)),
        );
      });
    }
    expect(
      midiDocument.tracks.map(
        ({ channel }) => synth.midiChannels[channel]?.preset?.name,
      ),
    ).toEqual([
      'Standard',
      'Fingered Bass',
      'Clean Guitar',
      'Yamaha Grand Piano',
      'Strings',
      'Flute',
    ]);
    expect(synth.midiChannels[9]?.preset?.isGMGSDrum).toBe(true);
    for (const track of midiDocument.tracks)
      expect(peaks[track.channel], track.trackId).toBeGreaterThan(0.0001);
  } finally {
    synth.destroySynthProcessor();
  }
});
