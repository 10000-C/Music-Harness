import { readFile } from 'node:fs/promises';
import { createInitialComposition } from '../src/core/project/initial-composition.js';
import { renderStudioWav } from '../src/renderer/export/render-studio-wav.js';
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

it('keeps silent bars and leading rests in the stereo WAV and lets notes ring out', async () => {
  const bank = await readFile(
    new URL('../src/renderer/public/soundfonts/studio.sf3', import.meta.url),
  );
  const render = async (abc: string) => {
    const { midiDocument } = compileComposition(
      canonicalizeExternalAbc(abc),
    ).playback;
    const bytes = await renderStudioWav(
      midiDocument.fileBytes,
      Uint8Array.from(bank).buffer,
    );
    return new Int16Array(bytes.buffer, 44);
  };
  const blank = createInitialComposition();
  const silence = await render(blank);
  const bar = 44100 * 2 * 2;
  expect(silence.length).toBe(bar);
  expect(silence.every((sample) => sample === 0)).toBe(true);
  const keys = await render(
    blank.replace('[V:track.keys] z4', '[V:track.keys] z2 C2'),
  );
  expect(keys.subarray(0, bar / 2).every((sample) => sample === 0)).toBe(true);
  expect(keys.subarray(bar / 2, bar).some((sample) => sample !== 0)).toBe(true);
  expect(keys.subarray(bar).some((sample) => sample !== 0)).toBe(true);
});
