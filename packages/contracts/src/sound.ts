import { isEffectChain, sameEffects, type EffectChain } from './effects.js';
import { TRACK_IDS, type TrackId } from './domain.js';

export interface SoundPreset {
  readonly id: string;
  readonly label: string;
  readonly group: TrackId;
  readonly program: number;
  readonly drums: boolean;
}

function group(
  track: TrackId,
  entries: readonly (readonly [string, string, number])[],
): SoundPreset[] {
  return entries.map(([id, label, program]) => ({
    id,
    label,
    program,
    group: track,
    drums: track === 'track.drums',
  }));
}

export const SOUND_PRESETS: readonly SoundPreset[] = [
  ...group('track.drums', [
    ['standard-kit', 'Standard Kit', 0],
    ['room-kit', 'Room Kit', 8],
    ['power-kit', 'Power Kit', 16],
    ['jazz-kit', 'Jazz Kit', 32],
    ['brush-kit', 'Brush Kit', 40],
    ['orchestra-kit', 'Orchestra Kit', 48],
  ]),
  ...group('track.bass', [
    ['acoustic-bass', 'Acoustic Bass', 32],
    ['fingered-bass', 'Fingered Bass', 33],
    ['picked-bass', 'Picked Bass', 34],
    ['fretless-bass', 'Fretless Bass', 35],
    ['contrabass', 'Contrabass', 43],
  ]),
  ...group('track.guitar', [
    ['nylon-guitar', 'Nylon Guitar', 24],
    ['steel-guitar', 'Steel Guitar', 25],
    ['jazz-guitar', 'Jazz Guitar', 26],
    ['clean-guitar', 'Clean Guitar', 27],
    ['muted-guitar', 'Palm Muted Guitar', 28],
  ]),
  ...group('track.keys', [
    ['grand-piano', 'Grand Piano', 0],
    ['bright-piano', 'Bright Grand Piano', 1],
    ['honky-tonk', 'Honky Tonk', 3],
    ['rhodes', 'Rhodes EP', 4],
    ['harpsichord', 'Harpsichord', 6],
    ['celesta', 'Celesta', 8],
    ['vibraphone', 'Vibraphone', 11],
    ['marimba', 'Marimba', 12],
  ]),
  ...group('track.strings', [
    ['violin', 'Violin', 40],
    ['viola', 'Viola', 41],
    ['cello', 'Cello', 42],
    ['tremolo-strings', 'Tremolo Strings', 44],
    ['pizzicato', 'Pizzicato Strings', 45],
    ['harp', 'Harp', 46],
    ['string-ensemble', 'String Ensemble', 48],
    ['slow-strings', 'Slow Strings', 49],
  ]),
  ...group('track.winds', [
    ['flute', 'Flute', 73],
    ['piccolo', 'Piccolo', 72],
    ['clarinet', 'Clarinet', 71],
    ['oboe', 'Oboe', 68],
    ['bassoon', 'Bassoon', 70],
    ['alto-sax', 'Alto Sax', 65],
    ['tenor-sax', 'Tenor Sax', 66],
    ['trumpet', 'Trumpet', 56],
    ['trombone', 'Trombone', 57],
    ['french-horn', 'French Horn', 60],
  ]),
];

const presets = new Map(SOUND_PRESETS.map((preset) => [preset.id, preset]));
export function getSoundPreset(id: string): SoundPreset {
  const preset = presets.get(id);
  if (!preset) throw new Error('Unknown instrument preset');
  return preset;
}

export interface TrackSound {
  readonly presetId: string;
  readonly volume: number;
  readonly brightness: number;
  readonly pan: number;
  readonly effects?: EffectChain;
}
export type TrackSoundPatch = Partial<TrackSound>;
export interface SoundConfig {
  readonly formatVersion: 1;
  readonly libraryVersion: 'fluidr3-gm@1';
  readonly tracks: Readonly<Record<TrackId, TrackSound>>;
}

const initial = (presetId: string): TrackSound =>
  Object.freeze({ presetId, volume: 100, brightness: 64, pan: 64 });
export const DEFAULT_SOUND_CONFIG: SoundConfig = Object.freeze({
  formatVersion: 1,
  libraryVersion: 'fluidr3-gm@1',
  tracks: Object.freeze({
    'track.drums': initial('standard-kit'),
    'track.bass': initial('fingered-bass'),
    'track.guitar': initial('clean-guitar'),
    'track.keys': initial('grand-piano'),
    'track.strings': initial('string-ensemble'),
    'track.winds': initial('flute'),
  }),
});

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isControl = (value: unknown) =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= 0 &&
  value <= 127;
export function isTrackSoundPatch(
  trackId: TrackId,
  value: unknown,
): value is TrackSoundPatch {
  if (!record(value)) return false;
  const fields = Object.entries(value);
  return (
    fields.length > 0 &&
    fields.every(([key, v]) => {
      if (key === 'effects') return isEffectChain(v);
      if (key === 'presetId')
        return (
          typeof v === 'string' &&
          presets.get(v)?.drums === (trackId === 'track.drums')
        );
      return (
        (key === 'volume' || key === 'pan' || key === 'brightness') &&
        isControl(v)
      );
    })
  );
}
export function isTrackSound(
  trackId: TrackId,
  value: unknown,
): value is TrackSound {
  return (
    isTrackSoundPatch(trackId, value) &&
    ['presetId', 'volume', 'brightness', 'pan'].every((key) =>
      Object.hasOwn(value, key),
    )
  );
}
export function isSoundConfig(value: unknown): value is SoundConfig {
  if (
    !record(value) ||
    Object.keys(value).length !== 3 ||
    value.formatVersion !== 1 ||
    value.libraryVersion !== DEFAULT_SOUND_CONFIG.libraryVersion
  )
    return false;
  const tracks = value.tracks;
  return (
    record(tracks) &&
    Object.keys(tracks).length === TRACK_IDS.length &&
    TRACK_IDS.every((id) => isTrackSound(id, tracks[id]))
  );
}
export const sameTrackSound = (a: TrackSound, b: TrackSound): boolean =>
  a.presetId === b.presetId &&
  a.volume === b.volume &&
  a.brightness === b.brightness &&
  a.pan === b.pan &&
  sameEffects(a.effects, b.effects);
export function patchTrackSound(
  config: SoundConfig,
  trackId: TrackId,
  patch: TrackSoundPatch,
): SoundConfig {
  if (!isTrackSoundPatch(trackId, patch))
    throw new Error('Invalid instrument or controller value for this track');
  const next = { ...config.tracks[trackId], ...patch };
  return sameTrackSound(next, config.tracks[trackId])
    ? config
    : { ...config, tracks: { ...config.tracks, [trackId]: next } };
}
export function parseSoundConfig(source: string): SoundConfig {
  const parsed: unknown = JSON.parse(source);
  if (!isSoundConfig(parsed))
    throw new Error('Invalid sound-config.json or unsupported sound library');
  return parsed;
}
export const serializeSoundConfig = (config: SoundConfig): string =>
  `${JSON.stringify(config, null, 2)}\n`;
