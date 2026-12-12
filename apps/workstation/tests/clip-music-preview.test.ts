import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type {
  RendererTimelineClip,
  Tick,
} from '../src/renderer/b-contracts/index.js';
import {
  ClipMusicPreview,
  projectClipMusic,
} from '../src/renderer/workspace/timeline/clip-music-preview.js';

(globalThis as unknown as { React: typeof React }).React = React;

const melodicClip: RendererTimelineClip = {
  startTick: 0 as Tick,
  endTick: 3840 as Tick,
  label: 'Lead motif',
  density: 0.65,
  noteMarkers: [
    { startTick: 0 as Tick, endTick: 960 as Tick, pitch: 60, velocity: 72 },
    { startTick: 960 as Tick, endTick: 1920 as Tick, pitch: 67, velocity: 96 },
    {
      startTick: 1920 as Tick,
      endTick: 3840 as Tick,
      pitch: 72,
      velocity: 112,
    },
  ],
};

const drumClip: RendererTimelineClip = {
  startTick: 0 as Tick,
  endTick: 3840 as Tick,
  label: 'Groove',
  density: 0.8,
  noteMarkers: [
    { startTick: 0 as Tick, endTick: 240 as Tick, pitch: 36, velocity: 110 },
    { startTick: 960 as Tick, endTick: 1200 as Tick, pitch: 40, velocity: 95 },
    {
      startTick: 1440 as Tick,
      endTick: 1680 as Tick,
      pitch: 46,
      velocity: 70,
    },
  ],
};

describe('ClipMusicPreview projection and rendering', () => {
  it('projects melodic MIDI notes with higher pitches placed higher in the SVG', () => {
    const projected = projectClipMusic(melodicClip, 'track.guitar');
    expect(projected.mode).toBe('melodic');
    expect(projected.notes).toHaveLength(3);
    expect(projected.waveformPath).toContain('M ');

    const [low, mid, high] = projected.notes;
    expect(low).toBeDefined();
    expect(mid).toBeDefined();
    expect(high).toBeDefined();
    if (low && mid && high) {
      expect(high.y).toBeLessThan(mid.y);
      expect(mid.y).toBeLessThan(low.y);
      expect(high.opacity).toBeGreaterThan(low.opacity);
      expect(high.width).toBeGreaterThan(low.width);
    }
  });

  it('projects drum clips into rhythmic low, mid, and high transient hits', () => {
    const projected = projectClipMusic(drumClip, 'track.drums');
    expect(projected.mode).toBe('drums');
    expect(projected.drumHits).toHaveLength(3);
    expect(projected.drumHits.map((h) => h.band)).toEqual([
      'low',
      'mid',
      'high',
    ]);
  });

  it('handles clips without note markers gracefully', () => {
    const emptyClip: RendererTimelineClip = {
      startTick: 0 as Tick,
      endTick: 1920 as Tick,
      label: 'Empty',
      density: 0,
      noteMarkers: [],
    };
    const projected = projectClipMusic(emptyClip, 'track.keys');
    expect(projected.mode).toBe('empty');
    const html = renderToStaticMarkup(
      createElement(ClipMusicPreview, {
        clip: emptyClip,
        trackId: 'track.keys',
      }),
    );
    expect(html).toContain('clip-music-preview--empty');
  });

  it('renders SVG note rectangles for melodic clips and transient lines for drums', () => {
    const melodicHtml = renderToStaticMarkup(
      createElement(ClipMusicPreview, {
        clip: melodicClip,
        trackId: 'track.keys',
      }),
    );
    expect(melodicHtml).toContain('data-preview-mode="melodic"');
    expect(melodicHtml).toContain('clip-music-preview__note');
    expect(melodicHtml).toContain('clip-music-preview__envelope');

    const drumHtml = renderToStaticMarkup(
      createElement(ClipMusicPreview, {
        clip: drumClip,
        trackId: 'track.drums',
      }),
    );
    expect(drumHtml).toContain('data-preview-mode="drums"');
    expect(drumHtml).toContain('clip-music-preview__hit--low');
    expect(drumHtml).toContain('clip-music-preview__hit--mid');
    expect(drumHtml).toContain('clip-music-preview__hit--high');
  });
});
