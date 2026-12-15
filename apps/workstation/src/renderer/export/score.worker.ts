import { engraveScore } from './engrave-score.js';

self.onmessage = ({ data }: MessageEvent<string>) => {
  void engraveScore(data)
    .then((pages) => {
      self.postMessage(pages);
    })
    .catch(() => {
      self.postMessage(null);
    });
};
