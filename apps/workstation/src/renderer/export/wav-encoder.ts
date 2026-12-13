import { wavHeader, WAV_HEADER_BYTES } from '../../shared/wav-format.js';
export interface AudioBufferLike {
  readonly sampleRate: number;
  readonly length: number;
  readonly numberOfChannels: number;
  getChannelData(channel: number): Float32Array;
}

const clampSample = (value: number): number =>
  Math.max(-1, Math.min(1, Number.isFinite(value) ? value : 0));

/** Encode a rendered audio buffer into a canonical PCM16 RIFF/WAV payload. */
export const encodeAudioBufferToWav = (
  audioBuffer: AudioBufferLike,
): Uint8Array<ArrayBuffer> => {
  if (
    !Number.isInteger(audioBuffer.sampleRate) ||
    audioBuffer.sampleRate <= 0 ||
    !Number.isInteger(audioBuffer.length) ||
    audioBuffer.length <= 0 ||
    !Number.isInteger(audioBuffer.numberOfChannels) ||
    audioBuffer.numberOfChannels <= 0 ||
    audioBuffer.numberOfChannels > 32
  ) {
    throw new Error('Audio buffer metadata is invalid.');
  }

  const channelData = Array.from(
    { length: audioBuffer.numberOfChannels },
    (_, channel) => {
      const data = audioBuffer.getChannelData(channel);
      if (data.length < audioBuffer.length) {
        throw new Error('Audio buffer channel length is invalid.');
      }
      return data;
    },
  );
  const header = wavHeader(
    audioBuffer.length,
    audioBuffer.sampleRate,
    audioBuffer.numberOfChannels,
  );
  const buffer = new ArrayBuffer(
    WAV_HEADER_BYTES + audioBuffer.length * audioBuffer.numberOfChannels * 2,
  );
  new Uint8Array(buffer).set(header);
  writePcm(buffer, WAV_HEADER_BYTES, channelData, audioBuffer.length);
  return new Uint8Array(buffer);
};

export function encodeStereoPcm(left: Float32Array, right: Float32Array) {
  const buffer = new ArrayBuffer(left.length * 4);
  writePcm(buffer, 0, [left, right], left.length);
  return new Uint8Array(buffer);
}

function writePcm(
  buffer: ArrayBuffer,
  offset: number,
  channelData: readonly Float32Array[],
  length: number,
) {
  const view = new DataView(buffer);

  for (let frame = 0; frame < length; frame += 1) {
    for (const channel of channelData) {
      const sample = clampSample(channel[frame] ?? 0);
      const pcm =
        sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
      view.setInt16(offset, pcm, true);
      offset += Int16Array.BYTES_PER_ELEMENT;
    }
  }
}
