import type { RendererTimelineClip, TrackId } from '../../b-contracts/index.js';

export interface ProjectedMidiNote {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly opacity: number;
}

export interface ProjectedDrumHit {
  readonly x: number;
  readonly y1: number;
  readonly y2: number;
  readonly opacity: number;
  readonly band: 'low' | 'mid' | 'high';
}

export interface ClipPreviewProjection {
  readonly mode: 'drums' | 'melodic' | 'empty';
  readonly notes: readonly ProjectedMidiNote[];
  readonly drumHits: readonly ProjectedDrumHit[];
  readonly waveformPath: string;
}

const VIEWBOX_WIDTH = 1000;
const VIEWBOX_HEIGHT = 100;
const MAX_RENDERED_NOTES = 220;
const ENVELOPE_BINS = 32;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

const downsample = <T,>(items: readonly T[], limit: number): readonly T[] => {
  if (items.length <= limit) return items;
  const step = items.length / limit;
  const result: T[] = [];
  for (let index = 0; index < limit; index += 1) {
    const item = items[Math.floor(index * step)];
    if (item !== undefined) result.push(item);
  }
  return result;
};

const buildEnergyWaveformPath = (
  clip: RendererTimelineClip,
  clipDuration: number,
): string => {
  if (clip.noteMarkers.length === 0 || clipDuration <= 0) return '';

  const bins = new Array<number>(ENVELOPE_BINS).fill(0);
  for (const note of clip.noteMarkers) {
    const startRatio = clamp(
      (note.startTick - clip.startTick) / clipDuration,
      0,
      1,
    );
    const endRatio = clamp(
      (note.endTick - clip.startTick) / clipDuration,
      startRatio,
      1,
    );
    const startBin = Math.min(
      ENVELOPE_BINS - 1,
      Math.floor(startRatio * ENVELOPE_BINS),
    );
    const endBin = Math.min(
      ENVELOPE_BINS - 1,
      Math.max(startBin, Math.floor(endRatio * ENVELOPE_BINS)),
    );
    const energy = clamp(note.velocity / 127, 0.2, 1);
    for (let b = startBin; b <= endBin; b += 1) {
      bins[b] = Math.min(1.35, (bins[b] ?? 0) + energy * 0.55);
    }
  }

  const maxBin = Math.max(0.5, ...bins);
  const centerY = VIEWBOX_HEIGHT * 0.54;
  const maxAmp = VIEWBOX_HEIGHT * 0.34;
  const stepX = VIEWBOX_WIDTH / (ENVELOPE_BINS - 1);

  const topPoints: string[] = [];
  const bottomPoints: string[] = [];
  for (let i = 0; i < ENVELOPE_BINS; i += 1) {
    const x = Math.round(i * stepX * 10) / 10;
    const amp = Math.round(((bins[i] ?? 0) / maxBin) * maxAmp * 10) / 10;
    const topY = Math.round((centerY - amp) * 10) / 10;
    const bottomY = Math.round((centerY + amp) * 10) / 10;
    topPoints.push(`${String(x)},${String(topY)}`);
    bottomPoints.unshift(`${String(x)},${String(bottomY)}`);
  }

  return `M ${topPoints.join(' L ')} L ${bottomPoints.join(' L ')} Z`;
};

/**
 * Projects a clip's authoritative noteMarkers into normalized SVG coordinates
 * (1000×100 viewBox) for either rhythmic drum hits or melodic MIDI note bars.
 */
export const projectClipMusic = (
  clip: RendererTimelineClip,
  trackId: TrackId,
): ClipPreviewProjection => {
  const clipDuration = clip.endTick - clip.startTick;
  if (clip.noteMarkers.length === 0 || clipDuration <= 0) {
    return {
      mode: 'empty',
      notes: [],
      drumHits: [],
      waveformPath: '',
    };
  }

  const sampled = downsample(clip.noteMarkers, MAX_RENDERED_NOTES);
  const waveformPath = buildEnergyWaveformPath(clip, clipDuration);

  if (trackId === 'track.drums') {
    const drumHits: ProjectedDrumHit[] = sampled.map((note) => {
      const ratio = clamp(
        (note.startTick - clip.startTick) / clipDuration,
        0,
        1,
      );
      const x =
        Math.round(clamp(ratio * VIEWBOX_WIDTH, 4, VIEWBOX_WIDTH - 4) * 10) /
        10;
      const vel = clamp(note.velocity / 127, 0.25, 1);
      const band: ProjectedDrumHit['band'] =
        note.pitch <= 37 ? 'low' : note.pitch <= 41 ? 'mid' : 'high';
      const center = band === 'low' ? 62 : band === 'mid' ? 52 : 34;
      const halfSpan =
        (band === 'low' ? 28 : band === 'mid' ? 24 : 14) * (0.45 + vel * 0.55);
      return {
        x,
        y1: Math.round(clamp(center - halfSpan, 12, 88) * 10) / 10,
        y2: Math.round(clamp(center + halfSpan, 12, 88) * 10) / 10,
        opacity: Math.round((0.52 + vel * 0.46) * 100) / 100,
        band,
      };
    });

    return {
      mode: 'drums',
      notes: [],
      drumHits,
      waveformPath,
    };
  }

  let minPitch = 127;
  let maxPitch = 0;
  for (const note of sampled) {
    if (note.pitch < minPitch) minPitch = note.pitch;
    if (note.pitch > maxPitch) maxPitch = note.pitch;
  }

  const rawSpan = maxPitch - minPitch;
  const minSpan = 12;
  const effectiveMin =
    rawSpan < minSpan ? minPitch - (minSpan - rawSpan) / 2 : minPitch;
  const effectiveSpan = Math.max(minSpan, rawSpan);

  const topPad = 18;
  const usableHeight = VIEWBOX_HEIGHT - topPad - 12;
  const noteHeight = clamp(
    Math.round((usableHeight / effectiveSpan) * 0.85),
    5,
    11,
  );

  const notes: ProjectedMidiNote[] = sampled.map((note) => {
    const startRatio = clamp(
      (note.startTick - clip.startTick) / clipDuration,
      0,
      1,
    );
    const endRatio = clamp(
      (note.endTick - clip.startTick) / clipDuration,
      startRatio,
      1,
    );
    const x = Math.round(startRatio * VIEWBOX_WIDTH * 10) / 10;
    const width =
      Math.round(
        Math.max(8, (endRatio - startRatio) * VIEWBOX_WIDTH - 2) * 10,
      ) / 10;
    const normalizedPitch = clamp(
      (note.pitch - effectiveMin) / effectiveSpan,
      0,
      1,
    );
    const y =
      Math.round(
        (topPad + (1 - normalizedPitch) * (usableHeight - noteHeight)) * 10,
      ) / 10;
    const vel = clamp(note.velocity / 127, 0.25, 1);

    return {
      x,
      y,
      width: Math.min(VIEWBOX_WIDTH - x, width),
      height: noteHeight,
      opacity: Math.round((0.52 + vel * 0.46) * 100) / 100,
    };
  });

  return {
    mode: 'melodic',
    notes,
    drumHits: [],
    waveformPath,
  };
};

interface ClipMusicPreviewProps {
  readonly clip: RendererTimelineClip;
  readonly trackId: TrackId;
}

export const ClipMusicPreview = ({ clip, trackId }: ClipMusicPreviewProps) => {
  const projection = projectClipMusic(clip, trackId);

  if (projection.mode === 'empty') {
    return (
      <span
        className="clip-music-preview clip-music-preview--empty"
        aria-hidden="true"
      >
        <span className="clip-music-preview__baseline" />
      </span>
    );
  }

  return (
    <span
      className="clip-music-preview"
      data-preview-mode={projection.mode}
      aria-hidden="true"
    >
      <svg
        className="clip-music-preview__svg"
        viewBox={`0 0 ${String(VIEWBOX_WIDTH)} ${String(VIEWBOX_HEIGHT)}`}
        preserveAspectRatio="none"
      >
        {projection.waveformPath.length > 0 && (
          <path
            className="clip-music-preview__envelope"
            d={projection.waveformPath}
          />
        )}
        {projection.mode === 'drums'
          ? projection.drumHits.map((hit, index) => (
              <line
                key={`${String(index)}-${String(hit.x)}`}
                className={`clip-music-preview__hit clip-music-preview__hit--${hit.band}`}
                x1={hit.x}
                y1={hit.y1}
                x2={hit.x}
                y2={hit.y2}
                opacity={hit.opacity}
                vectorEffect="non-scaling-stroke"
              />
            ))
          : projection.notes.map((note, index) => (
              <rect
                key={`${String(index)}-${String(note.x)}-${String(note.y)}`}
                className="clip-music-preview__note"
                x={note.x}
                y={note.y}
                width={note.width}
                height={note.height}
                opacity={note.opacity}
              />
            ))}
      </svg>
    </span>
  );
};
