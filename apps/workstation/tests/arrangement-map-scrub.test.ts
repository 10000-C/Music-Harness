import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type {
  RendererTimelineViewModel,
  Tick,
  TrackId,
} from '../src/renderer/b-contracts/index.js';
import {
  ArrangementMap,
  barBeatLabelAtTick,
  tickFromTimelinePointer,
} from '../src/renderer/workspace/arrangement-map.js';

(globalThis as unknown as { React: typeof React }).React = React;

const sampleTimeline: RendererTimelineViewModel = {
  schemaVersion: 1,
  revision: 'rev-scrub',
  ticksPerQuarter: 480,
  totalTicks: 7680 as Tick,
  tempoMap: [{ tick: 0 as Tick, bpm: 120 }],
  meterMap: [{ tick: 0 as Tick, numerator: 4, denominator: 4 }],
  keyMap: [{ tick: 0 as Tick, tonic: 'C', mode: 'major' }],
  tracks: [
    {
      trackId: 'track.drums',
      label: 'Drums',
      clips: [
        {
          startTick: 0 as Tick,
          endTick: 3840 as Tick,
          label: 'Pulse',
          density: 0.7,
          noteMarkers: [],
        },
      ],
    },
  ],
};

describe('ArrangementMap timeline scrubbing', () => {
  it('maps pointer X coordinates to clamped musical ticks', () => {
    expect(tickFromTimelinePointer(100, 100, 400, 7680 as Tick)).toBe(0);
    expect(tickFromTimelinePointer(300, 100, 400, 7680 as Tick)).toBe(3840);
    expect(tickFromTimelinePointer(500, 100, 400, 7680 as Tick)).toBe(7680);
    expect(tickFromTimelinePointer(40, 100, 400, 7680 as Tick)).toBe(0);
    expect(tickFromTimelinePointer(700, 100, 400, 7680 as Tick)).toBe(7680);
    expect(tickFromTimelinePointer(200, 100, 0, 7680 as Tick)).toBe(0);
  });

  it('formats tick positions as musical bar and beat labels', () => {
    expect(barBeatLabelAtTick(sampleTimeline, 0 as Tick)).toBe('Bar 1 · 1');
    expect(barBeatLabelAtTick(sampleTimeline, 480 as Tick)).toBe('Bar 1 · 2');
    expect(barBeatLabelAtTick(sampleTimeline, 1920 as Tick)).toBe('Bar 2 · 1');
    expect(barBeatLabelAtTick(sampleTimeline, 2880 as Tick)).toBe('Bar 2 · 3');
  });

  it('renders an accessible seek slider and draggable playhead handle when onSeek is provided', () => {
    const html = renderToStaticMarkup(
      createElement(ArrangementMap, {
        timeline: sampleTimeline,
        playbackTick: 1920 as Tick,
        focusedTrackId: 'track.drums',
        mutedTrackIds: new Set<TrackId>(),
        soloTrackIds: new Set<TrackId>(),
        onFocusTrack: vi.fn(),
        onToggleMute: vi.fn(),
        onToggleSolo: vi.fn(),
        onSeek: vi.fn(),
      }),
    );

    expect(html).toContain('data-seekable="true"');
    expect(html).toContain('role="slider"');
    expect(html).toContain('aria-label="Playback position"');
    expect(html).toContain('aria-valuenow="1920"');
    expect(html).toContain('aria-valuetext="Bar 2 · 1"');
    expect(html).toContain('arrangement-map__playhead-handle');
    expect(html).toContain('4 bars');
  });

  it('omits interactive slider affordances when onSeek is omitted', () => {
    const html = renderToStaticMarkup(
      createElement(ArrangementMap, {
        timeline: sampleTimeline,
        playbackTick: 0 as Tick,
        focusedTrackId: 'track.drums',
        mutedTrackIds: new Set<TrackId>(),
        soloTrackIds: new Set<TrackId>(),
        onFocusTrack: vi.fn(),
        onToggleMute: vi.fn(),
        onToggleSolo: vi.fn(),
      }),
    );

    expect(html).not.toContain('data-seekable="true"');
    expect(html).not.toContain('role="slider"');
    expect(html).not.toContain('arrangement-map__playhead-handle');
  });
});
