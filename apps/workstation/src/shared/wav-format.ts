export const WAV_RATE = 44_100;
export const WAV_FRAME_BYTES = 4;
export const WAV_HEADER_BYTES = 44;
export const WAV_CHUNK_FRAMES = 128 * 1024;
export const MAX_WAV_FRAMES = Math.floor((0xffffffff - 36) / WAV_FRAME_BYTES);

export function wavHeader(
  frames: number,
  rate = WAV_RATE,
  channels = 2,
): Uint8Array {
  const stride = channels * 2;
  const size = frames * stride;
  if (!Number.isSafeInteger(size) || size < 0 || size > 0xffffffff - 36)
    throw new Error('Audio exceeds the RIFF/WAV size limit.');
  const header = new Uint8Array(WAV_HEADER_BYTES);
  const view = new DataView(header.buffer);
  function text(offset: number, value: string) {
    for (let i = 0; i < value.length; i++)
      header[offset + i] = value.charCodeAt(i);
  }
  text(0, 'RIFF');
  view.setUint32(4, 36 + size, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * stride, true);
  view.setUint16(32, stride, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, size, true);
  return header;
}
