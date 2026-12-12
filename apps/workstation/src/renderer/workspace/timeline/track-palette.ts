import type { TrackId } from '../../b-contracts/index.js';

export interface TrackPresentation {
  readonly label: string;
  readonly shortLabel: string;
  readonly color: string;
  readonly softColor: string;
}

export const trackPresentation: Readonly<Record<TrackId, TrackPresentation>> = {
  'track.drums': {
    label: 'Drums',
    shortLabel: 'DR',
    color: '#d97583',
    softColor: 'rgba(217, 117, 131, 0.28)',
  },
  'track.bass': {
    label: 'Bass',
    shortLabel: 'BS',
    color: '#54b8a6',
    softColor: 'rgba(84, 184, 166, 0.28)',
  },
  'track.guitar': {
    label: 'Guitar',
    shortLabel: 'GT',
    color: '#d69d5c',
    softColor: 'rgba(214, 157, 92, 0.28)',
  },
  'track.keys': {
    label: 'Piano',
    shortLabel: 'PN',
    color: '#7c8ef2',
    softColor: 'rgba(124, 142, 242, 0.28)',
  },
  'track.strings': {
    label: 'Strings',
    shortLabel: 'ST',
    color: '#c482c9',
    softColor: 'rgba(196, 130, 201, 0.28)',
  },
  'track.winds': {
    label: 'Winds',
    shortLabel: 'WD',
    color: '#86b87a',
    softColor: 'rgba(134, 184, 122, 0.28)',
  },
};
