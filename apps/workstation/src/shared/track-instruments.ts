import type { TrackId } from '@agent-music/contracts';

// MIDI bytes are zero-based. Channel 9 selects the GM percussion bank, not piano.
export const trackInstruments = {
  'track.drums': { channel: 9, program: 0, label: 'Standard Kit' },
  'track.bass': { channel: 0, program: 33, label: 'Fingered Bass' },
  'track.guitar': { channel: 1, program: 27, label: 'Clean Guitar' },
  'track.keys': { channel: 2, program: 0, label: 'Grand Piano' },
  'track.strings': { channel: 3, program: 48, label: 'String Ensemble' },
  'track.winds': { channel: 4, program: 73, label: 'Flute' },
} as const satisfies Record<
  TrackId,
  { channel: number; program: number; label: string }
>;
