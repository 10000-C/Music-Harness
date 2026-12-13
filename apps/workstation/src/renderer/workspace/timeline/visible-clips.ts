import type {
  RendererTimelineClip,
  TickRange,
  TimelineNoteMarker,
} from '../../b-contracts/index.js';

// Group tiny adjacent fragments only in the overview. Leave rests in their original tick positions.
const maxFragments = 32;
export function visibleClips(
  clips: readonly RendererTimelineClip[],
  window: TickRange,
): readonly RendererTimelineClip[] {
  const visible: RendererTimelineClip[] = [];
  for (const clip of clips) {
    if (clip.endTick <= window.startTick || clip.startTick >= window.endTick)
      continue;
    if (clip.startTick >= window.startTick && clip.endTick <= window.endTick) {
      visible.push(clip);
      continue;
    }
    const startTick =
      clip.startTick < window.startTick ? window.startTick : clip.startTick;
    const endTick =
      clip.endTick > window.endTick ? window.endTick : clip.endTick;
    visible.push({
      ...clip,
      startTick,
      endTick,
      noteMarkers: clip.noteMarkers.filter(
        (note) => note.endTick > startTick && note.startTick < endTick,
      ),
    });
  }
  if (visible.length <= maxFragments) return visible;
  const gap = (window.endTick - window.startTick) / maxFragments;
  const groups: RendererTimelineClip[] = [];
  let notes: TimelineNoteMarker[] = [];
  for (const clip of visible) {
    const previous = groups.at(-1);
    if (
      !previous ||
      clip.startTick - previous.endTick >= gap ||
      previous.label !== clip.label
    ) {
      notes = [...clip.noteMarkers];
      groups.push({ ...clip, noteMarkers: notes });
    } else {
      for (const note of clip.noteMarkers) notes.push(note);
      groups[groups.length - 1] = {
        ...previous,
        endTick: clip.endTick,
        density: Math.max(previous.density, clip.density),
      };
    }
  }
  return groups;
}
