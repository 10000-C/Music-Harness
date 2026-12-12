import {
  DEFAULT_SOUND_CONFIG,
  getSoundPreset,
  TRACK_IDS,
  type SoundConfig,
  type TrackId,
} from '@agent-music/contracts';

function instrument(id: TrackId, channel: number) {
  const { label, program } = getSoundPreset(
    DEFAULT_SOUND_CONFIG.tracks[id].presetId,
  );
  return { channel, program, label };
}

// Default assignments retain the original channel order for existing scores.
export const trackInstruments = {
  'track.drums': instrument('track.drums', 9),
  'track.bass': instrument('track.bass', 0),
  'track.guitar': instrument('track.guitar', 1),
  'track.keys': instrument('track.keys', 2),
  'track.strings': instrument('track.strings', 3),
  'track.winds': instrument('track.winds', 4),
} as const;

// Reserve GM channel 10 for the first actual kit, never for a melodic part.
export function channelForTrack(
  id: TrackId,
  config: SoundConfig = DEFAULT_SOUND_CONFIG,
): number {
  const kit = TRACK_IDS.find(
    (key) => getSoundPreset(config.tracks[key].presetId).drums,
  );
  if (kit === id) return 9;
  return id === 'track.drums' ? 5 : trackInstruments[id].channel;
}
