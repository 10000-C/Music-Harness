/* global OfflineAudioContext */
import { buildEffectGraph } from '../src/renderer/effects/effect-graph.ts';
import { streamMix } from '../src/renderer/export/render-effect-mix.ts';
import { encodeStereoPcm } from '../src/renderer/export/wav-encoder.ts';
import {
  WAV_CHUNK_FRAMES as size,
  WAV_RATE as rate,
} from '../src/shared/wav-format.ts';
export { buildEffectGraph };

export async function verifyChunkBoundaries() {
  const effects = [
    { id: 'chorus@1' },
    { id: 'delay@1', params: { time: 625, feedback: 40 } },
    { id: 'reverb@1' },
  ];

  const frames = 16 * size + 571;
  // The continuous reference feeds zeros through the tail instead of disconnecting the input.
  const ctx = new OfflineAudioContext(2, frames + rate * 3, rate);
  const source = ctx.createBufferSource();
  const audio = ctx.createBuffer(2, ctx.length, rate);
  const left = audio.getChannelData(0),
    right = audio.getChannelData(1);
  for (let i = 0; i < frames; i++) {
    left[i] = Math.sin(i * 0.057) * 0.23;
    right[i] = i % size === size - 8 ? 0.5 : 0;
  }
  const rack = buildEffectGraph(ctx, effects);
  source.buffer = audio;
  source.connect(rack.input);
  rack.output.connect(ctx.destination);
  source.start();
  const reference = await ctx.startRendering();
  rack.dispose();
  const expected = new Int16Array(
    encodeStereoPcm(reference.getChannelData(0), reference.getChannelData(1))
      .buffer,
  );
  async function* input() {
    for (let offset = 0; offset < frames; offset += size) {
      const l = left.slice(offset, Math.min(frames, offset + size)),
        r = right.slice(offset, Math.min(frames, offset + size));
      const zero = new Float32Array(l.length);
      yield {
        scoreFrames: frames,
        offset,
        stems: [
          { effects: [], left: zero, right: zero },
          { effects, left: l, right: r },
        ],
      };
    }
  }
  let compared = 0,
    maxError = 0;
  const kept = await streamMix(input(), (bytes, offset) => {
    const pcm = new Int16Array(bytes.buffer);
    for (let i = 0; i < pcm.length && offset * 2 + i < expected.length; i++) {
      maxError = Math.max(
        maxError,
        Math.abs(pcm[i] - expected[offset * 2 + i]),
      );
      compared++;
    }
    return Promise.resolve();
  });
  if (compared !== expected.length || maxError > 1 || kept < frames + rate / 2)
    throw new Error(
      `Chunked audio mismatch: ${compared} samples, peak PCM error ${maxError}, kept ${kept}`,
    );
  return { compared, maxError, kept };
}
