import { encodeListeningMp3, type ListeningPcm } from './listening-mp3.js';

self.onmessage = ({ data }: MessageEvent<ListeningPcm>) => {
  self.postMessage(encodeListeningMp3(data));
};
