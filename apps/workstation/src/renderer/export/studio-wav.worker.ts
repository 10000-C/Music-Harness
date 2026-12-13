import type { SoundConfig } from '@agent-music/contracts';
import { renderStudioBlocks } from './render-studio-wav.js';

type Request =
  { midi: Uint8Array; soundFont: ArrayBuffer; config?: SoundConfig } | 'next';
let blocks: ReturnType<typeof renderStudioBlocks>;
async function next(data: Request) {
  if (data !== 'next')
    blocks = renderStudioBlocks(data.midi, data.soundFont, data.config);
  const block = await blocks.next();
  if (block.done) {
    self.postMessage('done');
    return;
  }
  self.postMessage(block.value, {
    transfer: block.value.stems.flatMap((s) => [s.left.buffer, s.right.buffer]),
  });
}
self.onmessage = ({ data }: MessageEvent<Request>) => {
  void next(data).catch(() => {
    self.postMessage(null);
  });
};
