import type { RendererTimelineClip } from '../../b-contracts/index.js';

export interface ProjectedMidiNote {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly opacity: number;
}

export interface ClipPreviewProjection {
  readonly mode: 'midi' | 'empty';
  readonly notes: readonly ProjectedMidiNote[];
}

const VIEWBOX_WIDTH = 1000;
const VIEWBOX_HEIGHT = 100;
const MAX_RENDERED_NOTES = 220;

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

/**
 * Projects a clip's authoritative noteMarkers into normalized SVG MIDI pitch
 * rectangles (1000×100 viewBox).
 */
export const projectClipMusic = (
  clip: RendererTimelineClip,
): ClipPreviewProjection => {
  const clipDuration = clip.endTick - clip.startTick;
  if (clip.noteMarkers.length === 0 || clipDuration <= 0) {
    return {
      mode: 'empty',
      notes: [],
    };
  }

  const sampled = downsample(clip.noteMarkers, MAX_RENDERED_NOTES);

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

  const topPad = 14;
  const bottomPad = 12;
  const usableHeight = VIEWBOX_HEIGHT - topPad - bottomPad;
  const noteHeight = clamp(
    Math.round((usableHeight / effectiveSpan) * 0.9),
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
        Math.max(10, (endRatio - startRatio) * VIEWBOX_WIDTH - 2) * 10,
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
      opacity: Math.round((0.58 + vel * 0.4) * 100) / 100,
    };
  });

  return {
    mode: 'midi',
    notes,
  };
};

interface ClipMusicPreviewProps {
  readonly clip: RendererTimelineClip;
}

export const ClipMusicPreview = ({ clip }: ClipMusicPreviewProps) => {
  const projection = projectClipMusic(clip);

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
        {projection.notes.map((note, index) => (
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
