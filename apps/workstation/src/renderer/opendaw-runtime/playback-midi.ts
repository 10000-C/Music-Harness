import { BasicMIDI } from 'spessasynth_core';

export function parsePlaybackMidi(
  bytes: Uint8Array,
  totalTicks?: number,
): BasicMIDI {
  const midi = BasicMIDI.fromArrayBuffer(
    Uint8Array.from(bytes).buffer,
    'playback.mid',
  );
  // The exported MIDI carries the project length in its End of Track events.
  const end =
    totalTicks ??
    Math.max(...midi.tracks.map((track) => track.events.at(-1)?.ticks ?? 0));
  // SpessaSynth ignores trailing rests and rejects zero-duration songs without answering getMIDI.
  if (midi.lastVoiceEventTick < end) {
    midi.lastVoiceEventTick = end;
    midi.duration = midi.midiTicksToSeconds(end);
    midi.loop.end = end;
  }
  if (!Number.isFinite(midi.firstNoteOn)) {
    midi.firstNoteOn = 0;
    midi.loop.start = 0;
  }
  return midi;
}
