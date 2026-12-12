import {
  DEFAULT_SOUND_CONFIG,
  getSoundPreset,
  type TrackId,
} from '@agent-music/contracts';

function instrument(id: TrackId, channel: number) {
  const { label, program } = getSoundPreset(
    DEFAULT_SOUND_CONFIG.tracks[id].presetId,
  );
  return { channel, program, label };
}

// MIDI bytes are zero-based. Channel 9 selects the GM percussion bank, not piano.
export const trackInstruments = {
  'track.drums': instrument('track.drums', 9),
  'track.bass': instrument('track.bass', 0),
  'track.guitar': instrument('track.guitar', 1),
  'track.keys': instrument('track.keys', 2),
  'track.strings': instrument('track.strings', 3),
  'track.winds': instrument('track.winds', 4),
} as const;
