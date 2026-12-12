import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { SoundBankLoader } from 'spessasynth_core';
import { trackInstruments } from '../shared/track-instruments.js';

const input = process.argv[2];
if (!input) throw new Error('Pass the path to the original FluidR3_GM.sf2.');
const source = await readFile(input);
if (
  createHash('sha256').update(source).digest('hex') !==
  '74594e8f4250680adf590507a306655a299935343583256f3b722c48a1bc1cb0'
) {
  throw new Error(
    'Expected FluidR3_GM.sf2 from Debian fluid-soundfont-gm 3.1-6.',
  );
}
const bank = SoundBankLoader.fromArrayBuffer(Uint8Array.from(source).buffer);
const instruments = Object.values(trackInstruments);
for (const preset of [...bank.presets]) {
  const keep =
    preset.bankMSB === 0 &&
    preset.bankLSB === 0 &&
    instruments.some(
      ({ channel, program }) =>
        preset.program === program && preset.isGMGSDrum === (channel === 9),
    );
  if (!keep) bank.deletePreset(preset);
}
if (bank.presets.length !== instruments.length)
  throw new Error('Missing GM preset');
bank.removeUnusedElements();
bank.flush();
await bank.setSampleFormat({
  format: 'compressed',
  compressionFunction: (samples, rate) =>
    Promise.resolve(
      execFileSync(
        'ffmpeg',
        [
          '-loglevel',
          'error',
          '-f',
          'f32le',
          '-ar',
          String(rate),
          '-ac',
          '1',
          '-i',
          'pipe:0',
          '-flags:a',
          '+bitexact',
          '-fflags',
          '+bitexact',
          '-c:a',
          'libvorbis',
          '-q:a',
          '7',
          '-f',
          'ogg',
          'pipe:1',
        ],
        {
          input: Buffer.from(
            samples.buffer,
            samples.byteOffset,
            samples.byteLength,
          ),
          maxBuffer: 16 * 1024 * 1024,
        },
      ),
    ),
});
if (bank.samples.some((sample) => !sample.isCompressed))
  throw new Error('Could not encode all samples. Check FFmpeg and libvorbis.');
const directory = new URL('../renderer/public/soundfonts/', import.meta.url);
await mkdir(directory, { recursive: true });
await writeFile(
  new URL('studio.sf3', directory),
  new Uint8Array(bank.writeSF2()),
);
