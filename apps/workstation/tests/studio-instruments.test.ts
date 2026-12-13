import { parseMidi } from 'midi-file';
import { readFile } from 'node:fs/promises';
import { createInitialComposition } from '../src/core/project/initial-composition.js';
import { renderStudioBlocks } from '../src/renderer/export/render-studio-wav.js';
import { streamMix } from '../src/renderer/export/render-effect-mix.js';
import { wavHeader, WAV_CHUNK_FRAMES } from '../src/shared/wav-format.js';
import {
  TRACK_IDS,
  SOUND_PRESETS,
  DEFAULT_SOUND_CONFIG,
  patchTrackSound,
} from '@agent-music/contracts';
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

async function renderStudioWav(midi: Uint8Array, soundFont: ArrayBuffer) {
  const chunks: Uint8Array[] = [];
  const length = await streamMix(
    renderStudioBlocks(midi, soundFont),
    (bytes) => {
      chunks.push(bytes);
      return Promise.resolve();
    },
  );
  return Uint8Array.from(
    Buffer.concat([wavHeader(length), ...chunks], 44 + length * 4),
  );
}

it('renders a five-stem song over the former 512 MiB limit without allocating full-length tracks', async () => {
  const bank = await readFile(
    new URL('../src/renderer/public/soundfonts/studio.sf3', import.meta.url),
  );
  let config = DEFAULT_SOUND_CONFIG;
  for (const id of TRACK_IDS.slice(2))
    config = patchTrackSound(config, id, { effects: [{ id: 'delay@1' }] });
  const source = createInitialComposition().replaceAll(
    'z4',
    Array(168).fill('C4').join(' | '),
  );
  const { midiDocument } = compileComposition(
    canonicalizeExternalAbc(source),
    config,
  ).playback;
  const stream = renderStudioBlocks(
    midiDocument.fileBytes,
    Uint8Array.from(bank).buffer,
    config,
  );
  let count = 0;
  for await (const block of stream) {
    expect(block.scoreFrames * 5 * 8).toBeGreaterThan(512 * 1024 * 1024);
    expect(block.offset).toBe(count * WAV_CHUNK_FRAMES);
    expect(block.stems).toHaveLength(5);
    for (const part of block.stems)
      expect(part.left.length).toBe(WAV_CHUNK_FRAMES);
    if (++count === 3) break;
  }
  expect(count).toBe(3);
}, 20000);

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

it.each([false, true])(
  'renders six independent copies, including the former drum and guitar slots (kits: %s)',
  async (kits) => {
    const source = canonicalizeExternalAbc(
      createInitialComposition().replaceAll('z4', kits ? 'D,,4' : 'E4'),
    );
    const presetId = kits ? 'room-kit' : 'nylon-guitar';
    let sound = DEFAULT_SOUND_CONFIG;
    for (const id of TRACK_IDS)
      sound = patchTrackSound(sound, id, { presetId });
    const { playback, canonicalAbc } = compileComposition(source, sound);
    expect(canonicalAbc).toBe(source);
    const tracks = playback.midiDocument.tracks;
    expect(tracks.map((t) => t.channel)).toEqual([kits ? 9 : 5, 0, 1, 2, 3, 4]);
    const bytes = playback.midiDocument.fileBytes;
    const midi = parseMidi(bytes);
    for (const [i, events] of midi.tracks.slice(1).entries()) {
      expect(events.find((e) => e.type === 'programChange')).toMatchObject({
        channel: tracks[i]?.channel,
        programNumber: kits ? 8 : 24,
      });
      expect(events.find((e) => e.type === 'noteOn')).toMatchObject({
        channel: tracks[i]?.channel,
        noteNumber: kits ? 38 : 64,
      });
    }
    await BasicSoundBank.isSF3DecoderReady;
    const sf = await readFile(
      new URL('../src/renderer/public/soundfonts/studio.sf3', import.meta.url),
    );
    const synth = new SpessaSynthProcessor(44100);
    try {
      synth.soundBankManager.addSoundBank(
        SoundBankLoader.fromArrayBuffer(Uint8Array.from(sf).buffer),
        'studio',
      );
      const seq = new SpessaSynthSequencer(synth);
      seq.loadNewSongList([
        BasicMIDI.fromArrayBuffer(Uint8Array.from(bytes).buffer),
      ]);
      seq.play();
      const pcm = Array.from({ length: 16 }, () => [
        new Float32Array(128),
        new Float32Array(128),
      ]);
      for (let i = 0; i < 64; i++) {
        seq.processTick();
        synth.processSplit(pcm, new Float32Array(128), new Float32Array(128));
      }
      for (const { channel } of tracks) {
        const preset = synth.midiChannels[channel]?.preset;
        expect(preset?.isGMGSDrum, `channel ${String(channel)}`).toBe(kits);
        expect(preset?.program).toBe(kits ? 8 : 24);
        expect(
          pcm[channel]?.[0]?.some((value) => Math.abs(value) > 0.0001),
        ).toBe(true);
      }
    } finally {
      synth.destroySynthProcessor();
    }
  },
);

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

it('selects every catalog entry without fallback and produces audio on its channel', async () => {
  const bytes = await readFile(
    new URL('../src/renderer/public/soundfonts/studio.sf3', import.meta.url),
  );
  await BasicSoundBank.isSF3DecoderReady;
  const bank = SoundBankLoader.fromArrayBuffer(Uint8Array.from(bytes).buffer);
  expect(bank.presets).toHaveLength(SOUND_PRESETS.length);
  const synth = new SpessaSynthProcessor(44100, { effectsEnabled: false });
  try {
    synth.soundBankManager.addSoundBank(bank, 'studio');
    for (const preset of SOUND_PRESETS) {
      const channel = preset.drums ? 9 : 1;
      synth.stopAllChannels(true);
      synth.programChange(channel, preset.program);
      const actual = synth.midiChannels[channel]?.preset;
      expect(actual?.program, preset.id).toBe(preset.program);
      expect(actual?.isGMGSDrum, preset.id).toBe(preset.drums);
      synth.noteOn(
        channel,
        preset.drums ? 38 : preset.group === 'track.bass' ? 41 : 60,
        95,
      );
      const left = new Float32Array(128);
      const right = new Float32Array(128);
      let peak = 0;
      for (let i = 0; i < 80; i++) {
        left.fill(0);
        right.fill(0);
        synth.process(left, right);
        if (i > 6) peak = Math.max(peak, ...left, ...right);
      }
      expect(peak, preset.id).toBeGreaterThan(0.0001);
    }
  } finally {
    synth.destroySynthProcessor();
  }
}, 15000);

it('renders real volume, pan and brightness changes through the exported MIDI', async () => {
  const bank = await readFile(
    new URL('../src/renderer/public/soundfonts/studio.sf3', import.meta.url),
  );
  const abc = canonicalizeExternalAbc(
    createInitialComposition().replace(
      '[V:track.keys] z4',
      '[V:track.keys] C4',
    ),
  );
  async function measure(volume = 100, brightness = 64, pan = 64) {
    const config = patchTrackSound(DEFAULT_SOUND_CONFIG, 'track.keys', {
      volume,
      brightness,
      pan,
    });
    const bytes = await renderStudioWav(
      compileComposition(abc, config).playback.midiDocument.fileBytes,
      Uint8Array.from(bank).buffer,
    );
    const pcm = new Int16Array(bytes.buffer, 44);
    let left = 0,
      right = 0,
      high = 0;
    for (let i = 2; i < 30000; i += 2) {
      const l = pcm[i] ?? 0;
      left += l * l;
      right += (pcm[i + 1] ?? 0) ** 2;
      high += (l - (pcm[i - 2] ?? 0)) ** 2;
    }
    return {
      energy: left + right,
      balance: left / (left + right),
      high: high / left,
    };
  }
  const neutral = await measure();
  expect(neutral.energy).toBeGreaterThan(0);
  expect((await measure(45)).energy).toBeLessThan(neutral.energy / 2);
  expect((await measure(100, 36)).high).toBeLessThan(neutral.high / 2);
  expect((await measure(100, 64, 0)).balance).toBeGreaterThan(
    (await measure(100, 64, 127)).balance,
  );
}, 15000);

it('isolates only the selected audio channels and bypasses both inserts and synth effects on dry listens', async () => {
  const bank = await readFile(
    new URL('../src/renderer/public/soundfonts/studio.sf3', import.meta.url),
  );
  const score = createInitialComposition().replace(
    '[V:track.keys] z4',
    '[V:track.keys] C4',
  );
  const config = patchTrackSound(DEFAULT_SOUND_CONFIG, 'track.keys', {
    effects: [{ id: 'delay@1' }],
  });
  const midi = compileComposition(canonicalizeExternalAbc(score), config)
    .playback.midiDocument.fileBytes;
  async function first(
    options: NonNullable<Parameters<typeof renderStudioBlocks>[3]>,
  ) {
    for await (const block of renderStudioBlocks(
      midi,
      Uint8Array.from(bank).buffer,
      config,
      options,
    ))
      return block.stems;
    throw new Error('Empty render');
  }
  const muted = await first({ trackIds: ['track.bass'] });
  expect(muted).toHaveLength(1);
  expect(muted[0]?.left.some((v) => Math.abs(v) > 1 / 32768)).toBe(false);
  const wet = await first({ trackIds: ['track.bass', 'track.keys'] });
  expect(wet[1]?.effects[0]?.id).toBe('delay@1');
  expect(wet[1]?.left.some((v) => Math.abs(v) > 0.001)).toBe(true);
  const dry = await first({ trackIds: ['track.keys'], includeEffects: false });
  expect(dry).toHaveLength(1);
  expect(dry[0]?.left.some((v) => Math.abs(v) > 0.001)).toBe(true);
  expect(wet[0]?.left.some((v) => Math.abs(v) > 1 / 32768)).toBe(true);
}, 20000);
