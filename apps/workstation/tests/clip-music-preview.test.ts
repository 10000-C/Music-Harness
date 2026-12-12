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

const sampleClip: RendererTimelineClip = {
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

describe('ClipMusicPreview MIDI pitch projection and rendering', () => {
  it('projects MIDI notes with higher pitches placed higher in the SVG', () => {
    const projected = projectClipMusic(sampleClip);
    expect(projected.mode).toBe('midi');
    expect(projected.notes).toHaveLength(3);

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

  it('projects drum clips as MIDI pitch notes as well without waveform envelopes', () => {
    const drumClip: RendererTimelineClip = {
      startTick: 0 as Tick,
      endTick: 3840 as Tick,
      label: 'Groove',
      density: 0.8,
      noteMarkers: [
        {
          startTick: 0 as Tick,
          endTick: 240 as Tick,
          pitch: 36,
          velocity: 110,
        },
        {
          startTick: 960 as Tick,
          endTick: 1200 as Tick,
          pitch: 42,
          velocity: 80,
        },
      ],
    };
    const projected = projectClipMusic(drumClip);
    expect(projected.mode).toBe('midi');
    expect(projected.notes).toHaveLength(2);
    const [kick, hat] = projected.notes;
    expect(kick).toBeDefined();
    expect(hat).toBeDefined();
    if (kick && hat) {
      expect(hat.y).toBeLessThan(kick.y);
    }
  });

  it('handles clips without note markers gracefully', () => {
    const emptyClip: RendererTimelineClip = {
      startTick: 0 as Tick,
      endTick: 1920 as Tick,
      label: 'Empty',
      density: 0,
      noteMarkers: [],
    };
    const projected = projectClipMusic(emptyClip);
    expect(projected.mode).toBe('empty');
    const html = renderToStaticMarkup(
      createElement(ClipMusicPreview, {
        clip: emptyClip,
      }),
    );
    expect(html).toContain('clip-music-preview--empty');
  });

  it('renders pure MIDI pitch rectangles with no waveform path', () => {
    const html = renderToStaticMarkup(
      createElement(ClipMusicPreview, {
        clip: sampleClip,
      }),
    );
    expect(html).toContain('data-preview-mode="midi"');
    expect(html).toContain('clip-music-preview__note');
    expect(html).not.toContain('clip-music-preview__envelope');
    expect(html).not.toContain('<path');
  });
});
