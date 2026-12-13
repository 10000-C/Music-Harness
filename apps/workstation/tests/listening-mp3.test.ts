import { expect, it } from 'vitest';
import { encodeListeningMp3 } from '../src/renderer/core-client/listening-mp3.js';

it.each([
  {
    sampleRate: 24000,
    channels: 1,
    header: [0xff, 0xf3, 0xa4],
    bytesPerSecond: 12000,
  },
  {
    sampleRate: 24000,
    channels: 2,
    header: [0xff, 0xf3, 0xe4],
    bytesPerSecond: 20000,
  },
  {
    sampleRate: 44100,
    channels: 2,
    header: [0xff, 0xfb, 0xb0],
    bytesPerSecond: 24000,
  },
] as const)(
  'encodes $sampleRate Hz, $channels channel listening clips, including a partial last frame',
  async ({ sampleRate, channels, header, bytesPerSecond }) => {
    const samples = Int16Array.from({ length: sampleRate * channels }, (_, i) =>
      Math.round(
        14000 *
          Math.sin((2 * Math.PI * 440 * Math.floor(i / channels)) / sampleRate),
      ),
    );
    const clip = encodeListeningMp3({ samples, channels, sampleRate });
    const bytes = new Uint8Array(await clip.arrayBuffer());
    expect(clip.type).toBe('audio/mpeg');
    expect([...bytes.subarray(0, 3)]).toEqual(header);
    expect((bytes[3] ?? 0) >> 6 === 3).toBe(channels === 1);
    expect(clip.size).toBeGreaterThanOrEqual(bytesPerSecond);
    expect(clip.size).toBeLessThan(bytesPerSecond * 1.1);
    const tiny = encodeListeningMp3({
      samples: samples.slice(0, Math.ceil(sampleRate / 40) * channels),
      sampleRate,
      channels,
    });
    expect(tiny.size).toBeGreaterThan(0);
  },
);

it('rejects incomplete stereo frames', () => {
  expect(() =>
    encodeListeningMp3({
      samples: new Int16Array(3),
      sampleRate: 44100,
      channels: 2,
    }),
  ).toThrow('Incomplete');
});
