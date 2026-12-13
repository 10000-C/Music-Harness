/* global AudioWorkletProcessor, registerProcessor */
// OfflineAudioContext exposes its destination only at completion. Tap the stereo bus
// before the silent mono destination so the writer can drain each suspended block.
class WavCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.frames = options.processorOptions.frames;
    this.offset = 0;
    this.left = new Float32Array(this.frames);
    this.right = new Float32Array(this.frames);
  }

  process([input], [output]) {
    if (input.length) {
      this.left.set(input[0], this.offset);
      this.right.set(input[1] ?? input[0], this.offset);
    }
    this.offset += output[0].length;
    if (this.offset === this.frames) {
      const { left, right } = this;
      this.port.postMessage({ left, right }, [left.buffer, right.buffer]);
      this.offset = 0;
      this.left = new Float32Array(this.frames);
      this.right = new Float32Array(this.frames);
    }
    return true;
  }
}
registerProcessor('studio-wav-capture', WavCapture);
