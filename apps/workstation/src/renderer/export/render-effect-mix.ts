import { buildEffectGraph } from '../effects/effect-graph.js';
import {
  MAX_WAV_FRAMES,
  WAV_CHUNK_FRAMES,
  WAV_RATE,
} from '../../shared/wav-format.js';
import type { Stem, StudioBlock } from './render-studio-wav.js';
import { encodeStereoPcm } from './wav-encoder.js';

export type WritePcm = (bytes: Uint8Array, offset: number) => Promise<void>;
type Stereo = Pick<Stem, 'left' | 'right'>;

async function createEffectMix(
  { scoreFrames, stems }: StudioBlock,
  maxFrames: number,
) {
  const tailSeconds = stems.some((stem) =>
    stem.effects.some((e) => !e.bypass && e.id === 'delay@1'),
  )
    ? 30
    : 5;
  const limit = Math.min(maxFrames, scoreFrames + (2 + tailSeconds) * WAV_RATE);
  if (limit > MAX_WAV_FRAMES) throw new Error('WAV exceeds RIFF size limit');
  const length = Math.ceil(limit / WAV_CHUNK_FRAMES) * WAV_CHUNK_FRAMES;
  // Chromium requires a destination for the full timeline. Use one silent channel,
  // not a stereo copy of each instrument, and keep the same graph across suspensions.
  const context = new OfflineAudioContext(1, length, WAV_RATE);
  await context.audioWorklet.addModule(
    new URL('./wav-capture.js?no-inline', import.meta.url),
  );
  const tap = new AudioWorkletNode(context, 'studio-wav-capture', {
    channelCount: 2,
    channelCountMode: 'explicit',
    outputChannelCount: [1],
    processorOptions: { frames: WAV_CHUNK_FRAMES },
  });
  tap.connect(context.destination);
  // Chromium can drop delay history if the last input disconnects between blocks.
  const silence = context.createConstantSource();
  silence.offset.value = 0;
  silence.start();
  const racks = stems.map(({ effects }) => {
    const rack = buildEffectGraph(context, effects);
    rack.input.channelCountMode = 'explicit';
    rack.input.channelCount = 2;
    silence.connect(rack.input);
    rack.output.connect(tap);
    return rack;
  });
  let rendered: Promise<AudioBuffer>;
  async function render(
    offset: number,
    parts: readonly Stem[],
  ): Promise<Stereo> {
    const sources = parts.map(({ left, right }, i) => {
      const rack = racks[i];
      if (!rack) throw new Error('Unexpected export channel');
      const source = context.createBufferSource();
      const audio = context.createBuffer(2, left.length, WAV_RATE);
      audio.getChannelData(0).set(left);
      audio.getChannelData(1).set(right);
      source.buffer = audio;
      source.connect(rack.input);
      source.start(offset / WAV_RATE);
      return source;
    });
    const end = offset + WAV_CHUNK_FRAMES;
    const suspended =
      end < length ? context.suspend(end / WAV_RATE) : undefined;
    const captured = new Promise<Stereo>((resolve, reject) => {
      tap.port.onmessageerror = () => {
        reject(new Error('Invalid WAV capture'));
      };
      tap.port.onmessage = ({ data }: MessageEvent<Stereo>) => {
        resolve(data);
      };
      tap.onprocessorerror = () => {
        reject(new Error('WAV capture failed'));
      };
    });
    try {
      if (offset === 0) rendered = context.startRendering();
      else await context.resume();
      const [chunk] = await Promise.all([captured, suspended ?? rendered]);
      const valid = Math.min(WAV_CHUNK_FRAMES, limit - offset);
      return {
        left: chunk.left.subarray(0, valid),
        right: chunk.right.subarray(0, valid),
      };
    } finally {
      for (const source of sources) source.disconnect();
    }
  }
  return {
    limit,
    render,
    dispose() {
      silence.stop();
      silence.disconnect();
      tap.port.close();
      tap.disconnect();
      for (const rack of racks) rack.dispose();
      // Offline contexts have no close(). Drain the disconnected destination on cancellation.
      if (context.state === 'suspended')
        void context.resume().catch(() => undefined);
    },
  };
}

export async function streamMix(
  blocks: AsyncIterable<StudioBlock>,
  write: WritePcm,
  signal?: AbortSignal,
  onProgress?: (percent: number) => void,
  maxFrames = Infinity,
) {
  let mix: Awaited<ReturnType<typeof createEffectMix>> | undefined;
  let offset = 0;
  let keep = 0;
  let total = 0;
  async function emit({ left, right }: Stereo) {
    signal?.throwIfAborted();
    // Do not trim silence between notes or before a delayed repeat.
    for (let i = left.length - 1; i >= 0 && offset + i >= keep; i--) {
      if (
        Math.abs(left[i] ?? 0) > 1 / 32768 ||
        Math.abs(right[i] ?? 0) > 1 / 32768
      ) {
        keep = offset + i + 1;
        break;
      }
    }
    await write(encodeStereoPcm(left, right), offset);
    offset += left.length;
    onProgress?.(Math.min(99, Math.floor((100 * offset) / total)));
  }
  try {
    for await (const block of blocks) {
      signal?.throwIfAborted();
      const main = block.stems[0];
      if (!main || block.offset !== offset)
        throw new Error('Missing WAV block');
      if (offset === 0) {
        keep = block.scoreFrames;
        if (block.stems.length > 1)
          mix = await createEffectMix(block, maxFrames);
        total = mix?.limit ?? block.scoreFrames + 2 * WAV_RATE;
      }
      await emit(mix ? await mix.render(offset, block.stems) : main);
      if (offset >= maxFrames) return Math.min(keep, maxFrames);
    }
    while (mix && offset < mix.limit) {
      signal?.throwIfAborted();
      await emit(await mix.render(offset, []));
    }
    if (keep === 0 || offset < keep) throw new Error('Incomplete WAV render');
    return keep;
  } finally {
    mix?.dispose();
  }
}
