import type { SoundConfig } from '@agent-music/contracts';
import { encodeMix, renderStudioMix } from './render-studio-wav.js';

type Request =
  | { midi: Uint8Array; soundFont: ArrayBuffer; config?: SoundConfig }
  | { frames: number; left: Float32Array; right: Float32Array };

async function processRequest(data: Request) {
  if ('midi' in data) {
    const mix = await renderStudioMix(data.midi, data.soundFont, data.config);
    // OfflineAudioContext is a window API. Only transfer stems when inserts are active.
    if (mix.stems.length > 1) {
      self.postMessage(mix, {
        transfer: mix.stems.flatMap((s) => [s.left.buffer, s.right.buffer]),
      });
      return;
    }
    const main = mix.stems[0];
    if (!main) throw new Error('Missing mix');
    data = { frames: mix.frames, left: main.left, right: main.right };
  }
  const bytes = encodeMix(data.frames, data.left, data.right);
  self.postMessage(bytes, { transfer: [bytes.buffer] });
}
self.onmessage = ({ data }: MessageEvent<Request>) => {
  void processRequest(data).catch(() => {
    self.postMessage(null);
  });
};
