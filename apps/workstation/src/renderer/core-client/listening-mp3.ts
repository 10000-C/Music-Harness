import { Mp3Encoder } from '@breezystack/lamejs';

export interface ListeningPcm {
  readonly samples: Int16Array<ArrayBuffer>;
  readonly channels: 1 | 2;
  readonly sampleRate: number;
}

/** Interleaved PCM16 in, MPEG Layer III frames out. Only for model input. */
export function encodeListeningMp3({
  samples,
  channels,
  sampleRate,
}: ListeningPcm): Blob {
  if (!samples.length || samples.length % channels !== 0)
    throw new Error('Incomplete listening audio');
  // MPEG-2 Layer III at 24 kHz is limited to 160 kbps.
  const kbps = channels === 1 ? 96 : sampleRate === 24000 ? 160 : 192;
  const encoder = new Mp3Encoder(channels, sampleRate, kbps);
  const parts: Uint8Array<ArrayBuffer>[] = [];
  const block = 1152 * 8;
  const left = new Int16Array(block);
  const right = new Int16Array(block);
  for (let offset = 0; offset < samples.length; offset += block * channels) {
    const count = Math.min(block, (samples.length - offset) / channels);
    if (channels === 1) {
      parts.push(
        Uint8Array.from(
          encoder.encodeBuffer(samples.subarray(offset, offset + count)),
        ),
      );
      continue;
    }
    for (let i = 0; i < count; i++) {
      left[i] = samples[offset + 2 * i] ?? 0;
      right[i] = samples[offset + 2 * i + 1] ?? 0;
    }
    parts.push(
      Uint8Array.from(
        encoder.encodeBuffer(left.subarray(0, count), right.subarray(0, count)),
      ),
    );
  }
  parts.push(Uint8Array.from(encoder.flush()));
  return new Blob(parts, { type: 'audio/mpeg' });
}
