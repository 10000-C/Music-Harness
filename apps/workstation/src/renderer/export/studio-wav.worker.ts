import { renderStudioWav } from './render-studio-wav.js';

self.onmessage = ({
  data,
}: MessageEvent<{ midi: Uint8Array; soundFont: ArrayBuffer }>) => {
  void renderStudioWav(data.midi, data.soundFont).then(
    (bytes) => {
      self.postMessage(bytes, { transfer: [bytes.buffer] });
    },
    () => {
      self.postMessage(null);
    },
  );
};
