import { describe, expect, it } from 'vitest';
import { TRACK_IDS } from './domain.js';
import {
  DEFAULT_SOUND_CONFIG as defaults,
  SOUND_PRESETS,
  getSoundPreset,
  isSoundConfig,
  isTrackSoundPatch,
  patchTrackSound,
  parseSoundConfig,
  serializeSoundConfig,
} from './sound.js';

describe('studio sounds', () => {
  it('identifies 42 GM patches and retains the six original sounds', () => {
    expect(new Set(SOUND_PRESETS.map((p) => p.id)).size).toBe(42);
    expect(
      new Set(
        SOUND_PRESETS.map((p) => `${String(p.drums)}:${String(p.program)}`),
      ).size,
    ).toBe(42);
    expect(
      TRACK_IDS.map(
        (id) => getSoundPreset(defaults.tracks[id].presetId).program,
      ),
    ).toEqual([0, 33, 27, 0, 48, 73]);
    expect(isTrackSoundPatch('track.keys', { presetId: 'cello' })).toBe(true);
    expect(isTrackSoundPatch('track.drums', { presetId: 'grand-piano' })).toBe(
      false,
    );
    expect(isTrackSoundPatch('track.guitar', { presetId: 'jazz-kit' })).toBe(
      false,
    );
  });
  it('rejects invalid controls, unknown presets and partial/corrupt project data', () => {
    for (const patch of [
      {},
      { volume: -1 },
      { pan: 128 },
      { brightness: 1.5 },
      { volume: NaN },
      { presetId: 'nope' },
      { path: 'file.sf3' },
    ])
      expect(isTrackSoundPatch('track.keys', patch)).toBe(false);
    for (const config of [
      { ...defaults, formatVersion: 2 },
      { ...defaults, libraryVersion: 'unknown' },
      { ...defaults, tracks: {} },
      { ...defaults, tracks: { ...defaults.tracks, 'track.keys': { pan: 1 } } },
    ])
      expect(isSoundConfig(config)).toBe(false);
  });
  it('applies an absolute patch once and round trips only the chosen track', () => {
    const edit = { presetId: 'nylon-guitar', volume: 80 };
    const config = patchTrackSound(defaults, 'track.guitar', edit);
    expect(config.tracks['track.guitar']).toEqual({
      ...edit,
      brightness: 64,
      pan: 64,
    });
    expect(defaults.tracks['track.guitar'].volume).toBe(100);
    expect(config.tracks['track.drums']).toBe(defaults.tracks['track.drums']);
    expect(patchTrackSound(config, 'track.guitar', edit)).toBe(config);
    expect(parseSoundConfig(serializeSoundConfig(config))).toEqual(config);
  });
});
