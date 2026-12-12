export const MAX_TRACK_EFFECTS = 8;

function control(
  key: string,
  label: string,
  min: number,
  max: number,
  initial: number,
  unit = '',
) {
  return { key, label, min, max, initial, unit };
}
const mix = control('mix', 'Mix', 0, 100, 25, '%');
const drive = control('drive', 'Drive', 0, 100, 40, '%');
const tone = control('tone', 'Tone', 500, 16000, 6500, 'Hz');

export const EFFECTS = {
  'eq@1': {
    label: 'EQ',
    controls: [
      control('low', 'Low', -12, 12, 0, 'dB'),
      control('mid', 'Mid', -12, 12, 0, 'dB'),
      control('high', 'High', -12, 12, 0, 'dB'),
    ],
  },
  'compressor@1': {
    label: 'Compressor',
    controls: [
      control('threshold', 'Threshold', -60, 0, -24, 'dB'),
      control('ratio', 'Ratio', 1, 20, 4, ':1'),
      control('attack', 'Attack', 1, 200, 10, 'ms'),
      control('release', 'Release', 10, 1000, 180, 'ms'),
    ],
  },
  'reverb@1': {
    label: 'Reverb',
    controls: [
      control('room', 'Room size', 0, 90, 68, '%'),
      control('damping', 'Damping', 500, 16000, 4500, 'Hz'),
      mix,
    ],
  },
  'delay@1': {
    label: 'Delay',
    controls: [
      control('time', 'Time', 20, 1000, 320, 'ms'),
      control('feedback', 'Feedback', 0, 75, 30, '%'),
      mix,
    ],
  },
  'chorus@1': {
    label: 'Chorus',
    controls: [
      control('rate', 'Rate', 1, 80, 12, '×0.1 Hz'),
      control('depth', 'Depth', 1, 12, 4, 'ms'),
      mix,
    ],
  },
  'saturation@1': {
    label: 'Saturation',
    controls: [drive, tone, { ...mix, initial: 55 }],
  },
  'distortion@1': {
    label: 'Distortion',
    controls: [drive, tone, { ...mix, initial: 60 }],
  },
  'filter@1': {
    label: 'Filter',
    controls: [
      control('mode', 'Mode', 0, 2, 0),
      control('cutoff', 'Cutoff', 40, 18000, 2400, 'Hz'),
      control('resonance', 'Resonance', 0, 12, 2, 'dB'),
    ],
  },
};
export const FILTER_MODES = ['Low-pass', 'High-pass', 'Band-pass'] as const;
export type EffectId = keyof typeof EFFECTS;
export interface TrackEffect {
  readonly id: EffectId;
  readonly bypass?: boolean;
  readonly params?: Readonly<Record<string, number>>;
}
export type EffectChain = readonly TrackEffect[];
export interface ChainPreset {
  readonly name: string;
  readonly effects: EffectChain;
}
export const FACTORY_CHAINS: readonly ChainPreset[] = [
  {
    name: 'Acoustic room',
    effects: [
      { id: 'eq@1', params: { low: -2, high: 2 } },
      { id: 'reverb@1', params: { room: 52, mix: 16 } },
    ],
  },
  {
    name: 'City pop guitar',
    effects: [
      { id: 'compressor@1' },
      { id: 'chorus@1', params: { mix: 38 } },
      { id: 'delay@1', params: { time: 240, mix: 13 } },
    ],
  },
  {
    name: 'Warm bass',
    effects: [
      { id: 'compressor@1', params: { ratio: 5 } },
      { id: 'saturation@1', params: { drive: 26, tone: 2600 } },
    ],
  },
  {
    name: 'Tape piano',
    effects: [
      { id: 'saturation@1' },
      { id: 'filter@1', params: { cutoff: 3900 } },
      { id: 'reverb@1' },
    ],
  },
  {
    name: 'Crunch lead',
    effects: [
      { id: 'distortion@1', params: { drive: 60 } },
      { id: 'delay@1', params: { feedback: 38 } },
    ],
  },
  {
    name: 'Drum punch',
    effects: [
      { id: 'eq@1', params: { low: 3, mid: -2, high: 2 } },
      { id: 'compressor@1', params: { attack: 28, release: 90 } },
    ],
  },
];
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
export const isEffectId = (id: unknown): id is EffectId =>
  typeof id === 'string' && Object.hasOwn(EFFECTS, id);
function validEffect(v: unknown): v is TrackEffect {
  if (
    !record(v) ||
    !isEffectId(v.id) ||
    Object.keys(v).some((k) => !['id', 'bypass', 'params'].includes(k))
  )
    return false;
  if ('bypass' in v && typeof v.bypass !== 'boolean') return false;
  if (!('params' in v)) return true;
  const { controls } = EFFECTS[v.id];
  return (
    record(v.params) &&
    Object.entries(v.params).every(
      ([key, value]) =>
        typeof value === 'number' &&
        Number.isInteger(value) &&
        controls.some((c) => c.key === key && value >= c.min && value <= c.max),
    )
  );
}
export const isEffectChain = (v: unknown): v is EffectChain =>
  Array.isArray(v) &&
  v.length <= MAX_TRACK_EFFECTS &&
  Array.from(v).every(validEffect);
export function sameEffects(a: EffectChain = [], b: EffectChain = []): boolean {
  return (
    a.length === b.length &&
    a.every((item, i) => {
      const other = b[i];
      return (
        other?.id === item.id &&
        !!item.bypass === !!other.bypass &&
        EFFECTS[item.id].controls.every(
          ({ key, initial }) =>
            (item.params?.[key] ?? initial) ===
            (other.params?.[key] ?? initial),
        )
      );
    })
  );
}
