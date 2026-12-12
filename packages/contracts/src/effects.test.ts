import { expect, it } from 'vitest';
import {
  EFFECTS,
  FACTORY_CHAINS,
  isEffectChain,
  sameEffects,
} from './effects.js';
import {
  DEFAULT_SOUND_CONFIG,
  patchTrackSound,
  parseSoundConfig,
  serializeSoundConfig,
  isTrackSound,
} from './sound.js';

it('preserves old six-track projects and round trips a reusable ordered chain', () => {
  const id = 'track.guitar';
  const legacy = parseSoundConfig(serializeSoundConfig(DEFAULT_SOUND_CONFIG));
  expect(legacy.tracks[id]).not.toHaveProperty('effects');
  expect(Object.keys(EFFECTS)).toHaveLength(8);
  for (const { effects } of FACTORY_CHAINS) {
    const edited = patchTrackSound(legacy, id, { effects });
    expect(
      parseSoundConfig(serializeSoundConfig(edited)).tracks[id].effects,
    ).toEqual(effects);
    expect(patchTrackSound(edited, id, { effects })).toBe(edited);
    expect(sameEffects(effects, [...effects].reverse())).toBe(false);
    expect(
      sameEffects(
        effects,
        effects.map((e) => ({ ...e, bypass: true })),
      ),
    ).toBe(false);
    expect(patchTrackSound(edited, id, { effects: [] })).not.toBe(edited);
  }
  expect(
    sameEffects(
      [{ id: 'delay@1' }],
      [{ id: 'delay@1', bypass: false, params: { mix: 25 } }],
    ),
  ).toBe(true);
});
it('rejects unknown versions, unsafe feedback, extraneous fields and malformed chains', () => {
  for (const item of [
    { id: 'eq@2' },
    { id: 'delay@1', params: { feedback: 100 } },
    { id: 'eq@1', params: { low: NaN } },
    { id: 'filter@1', params: { mode: 3 } },
    { id: 'reverb@1', params: { path: 'external' } },
    { id: 'chorus@1', bypass: 1 },
    { id: 'eq@1', code: 'external' },
  ])
    expect(isEffectChain([item])).toBe(false);
  expect(isEffectChain(Array(9).fill({ id: 'eq@1' }))).toBe(false);
  expect(
    isTrackSound('track.guitar', {
      presetId: 'clean-guitar',
      pan: 64,
      volume: 100,
      effects: [],
    }),
  ).toBe(false);
});
