import { buildEffectGraph } from '../effects/effect-graph.js';
import { sampleRate, type StudioMix } from './render-studio-wav.js';

export async function renderEffectMix({ stems }: StudioMix) {
  const main = stems[0];
  if (!main) throw new Error('Missing mix');
  const tail = stems.some((s) =>
    s.effects.some((e) => !e.bypass && e.id === 'delay@1'),
  )
    ? 30
    : 5;
  const context = new OfflineAudioContext(
    2,
    main.left.length + tail * sampleRate,
    sampleRate,
  );
  const racks: ReturnType<typeof buildEffectGraph>[] = [];
  try {
    for (const { left, right, effects } of stems) {
      const source = context.createBufferSource();
      const buffer = context.createBuffer(2, left.length, sampleRate);
      buffer.getChannelData(0).set(left);
      buffer.getChannelData(1).set(right);
      source.buffer = buffer;
      if (effects.length) {
        const rack = buildEffectGraph(context, effects);
        racks.push(rack);
        source.connect(rack.input);
        rack.output.connect(context.destination);
      } else source.connect(context.destination);
      source.start();
    }
    const rendered = await context.startRendering();
    return [
      rendered.getChannelData(0).slice(),
      rendered.getChannelData(1).slice(),
    ] as const;
  } finally {
    for (const rack of racks) rack.dispose();
  }
}
