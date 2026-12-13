import { useArrangementViewport } from './timeline/use-arrangement-viewport.js';
import {
  getSoundPreset,
  slotNumber,
  type SoundConfig,
} from '@agent-music/contracts';
import { memo, useCallback, useRef, useState } from 'react';
import type {
  RendererTimelineViewModel,
  TimelineTrackViewModel,
  Tick,
  TrackId,
} from '../b-contracts/index.js';
import {
  createBarBoundaryLabels,
  ticksPerBar,
  timelineBarCount,
} from './timeline/timeline-labels.js';
import { visibleClips } from './timeline/visible-clips.js';
import { ClipMusicPreview } from './timeline/clip-music-preview.js';
import { trackPresentation } from './timeline/track-palette.js';

interface ArrangementMapProps {
  readonly sounds?: SoundConfig;
  readonly timeline: RendererTimelineViewModel | null;
  readonly playbackTick: Tick;
  readonly focusedTrackId: TrackId;
  readonly mutedTrackIds: ReadonlySet<TrackId>;
  readonly soloTrackIds: ReadonlySet<TrackId>;
  readonly highlightedTrackIds?: ReadonlySet<TrackId> | undefined;
  readonly liveDraftMode?: boolean;
  readonly reviewMode?: boolean;
  readonly onFocusTrack: (trackId: TrackId) => void;
  readonly onToggleMute: (trackId: TrackId) => void;
  readonly onToggleSolo: (trackId: TrackId) => void;
  readonly onSeek?: ((tick: Tick) => void) | undefined;
}

const SEEK_THROTTLE_MS = 50;

const percent = (value: number): string => `${String(value)}%`;

/** Converts a pointer X coordinate inside the timeline plot into a clamped musical tick. */
export const tickFromTimelinePointer = (
  clientX: number,
  rectLeft: number,
  rectWidth: number,
  totalTicks: Tick,
  startTick = 0,
): Tick => {
  if (rectWidth <= 0 || totalTicks <= startTick) return startTick as Tick;
  const ratio = Math.min(1, Math.max(0, (clientX - rectLeft) / rectWidth));
  return Math.round(startTick + ratio * (totalTicks - startTick)) as Tick;
};

/** Formats a tick position as a musical "Bar X · Beat Y" readout. */
export const barBeatLabelAtTick = (
  timeline: RendererTimelineViewModel,
  tick: Tick,
): string => {
  const perBar = ticksPerBar(timeline);
  const meter = timeline.meterMap[0];
  const beatTicks =
    meter === undefined
      ? timeline.ticksPerQuarter
      : timeline.ticksPerQuarter * (4 / meter.denominator);
  const clamped = Math.min(timeline.totalTicks, Math.max(0, tick));
  const barIndex = Math.floor(clamped / perBar);
  const offsetInBar = clamped - barIndex * perBar;
  const beatIndex = Math.floor(offsetInBar / Math.max(1, beatTicks));
  return `Bar ${String(barIndex + 1)} · ${String(beatIndex + 1)}`;
};

const timelineLeftExpression = (ratio: number): string =>
  ratio === 0
    ? 'var(--arrangement-header-width, 192px)'
    : `calc(var(--arrangement-header-width, 192px) + (100% - var(--arrangement-header-width, 192px) - var(--arrangement-right-pad, 16px)) * ${String(ratio)})`;

const TrackClips = memo(function TrackClips({
  track,
  startTick,
  endTick,
  reviewMode,
  instrument,
  presetLabel,
}: {
  track: TimelineTrackViewModel;
  startTick: Tick;
  endTick: Tick;
  reviewMode: boolean;
  instrument: string | undefined;
  presetLabel: string | undefined;
}) {
  const span = endTick - startTick;
  const presentation = trackPresentation[track.trackId];
  const name = instrument ?? presentation.label;
  const number = slotNumber(track.trackId);
  const identity = `Track ${number} · ${name}`;
  const hasPreset = presetLabel !== undefined;
  return visibleClips(track.clips, { startTick, endTick }).map(
    (clip, index) => {
      const isCandidate =
        reviewMode && clip.label.toLowerCase().includes('candidate');
      return (
        <span
          className="arrangement-map__clip"
          data-density={clip.density > 0.66 ? 'high' : undefined}
          data-candidate={isCandidate ? 'true' : undefined}
          key={`${track.trackId}-${String(index)}-${String(clip.startTick)}`}
          style={
            {
              '--track-color': presentation.color,
              left: percent(((clip.startTick - startTick) / span) * 100),
              width: percent(((clip.endTick - clip.startTick) / span) * 100),
            } as React.CSSProperties
          }
          title={
            hasPreset
              ? `${identity} · ${presetLabel}`
              : `${name}: ${clip.label}`
          }
        >
          {(clip.endTick - clip.startTick) / span >= 0.09 && (
            <span className="arrangement-map__clip-header">
              <span className="arrangement-map__clip-label">
                {hasPreset ? `${number} · ${name}` : clip.label}
              </span>
              {clip.noteMarkers.length > 0 && (
                <span className="arrangement-map__clip-count">
                  {clip.noteMarkers.length}
                </span>
              )}
            </span>
          )}
          <ClipMusicPreview clip={clip} />
        </span>
      );
    },
  );
});

export const ArrangementMap = ({
  sounds,
  timeline,
  playbackTick,
  focusedTrackId,
  mutedTrackIds,
  soloTrackIds,
  highlightedTrackIds,
  liveDraftMode = false,
  reviewMode = false,
  onFocusTrack,
  onToggleMute,
  onToggleSolo,
  onSeek,
}: ArrangementMapProps) => {
  const barTicks = timeline ? ticksPerBar(timeline) : 1;
  const {
    root,
    ruler,
    range: { startTick, endTick },
    span,
    controls,
    scroll,
  } = useArrangementViewport(
    timeline && timeline.totalTicks > 0 ? timeline.totalTicks : (1 as Tick),
    barTicks,
    playbackTick,
  );
  const scrubbingRef = useRef(false);
  const lastSeekTimeRef = useRef(0);
  const lastSentTickRef = useRef<Tick | null>(null);
  const [scrubTick, setScrubTick] = useState<Tick | null>(null);
  const [hoverTick, setHoverTick] = useState<Tick | null>(null);

  const canSeek =
    onSeek !== undefined && timeline !== null && timeline.totalTicks > 0;

  const resolveTickFromClientX = useCallback(
    (clientX: number): Tick | null => {
      if (timeline === null || timeline.totalTicks <= 0) return null;
      const rect = ruler.current?.getBoundingClientRect();
      if (rect === undefined || rect.width <= 0) return null;
      return tickFromTimelinePointer(
        clientX,
        rect.left,
        rect.width,
        endTick,
        startTick,
      );
    },
    [timeline, ruler, startTick, endTick],
  );

  const emitSeek = useCallback(
    (tick: Tick, force: boolean) => {
      if (onSeek === undefined) return;
      const now = performance.now();
      if (
        !force &&
        (now - lastSeekTimeRef.current < SEEK_THROTTLE_MS ||
          lastSentTickRef.current === tick)
      ) {
        return;
      }
      lastSeekTimeRef.current = now;
      lastSentTickRef.current = tick;
      onSeek(tick);
    },
    [onSeek],
  );

  const handleScrubStart = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (!canSeek || event.button !== 0) return;
      const tick = resolveTickFromClientX(event.clientX);
      if (tick === null) return;
      event.preventDefault();
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic pointer events in tests may not register an active pointer.
      }
      scrubbingRef.current = true;
      setScrubTick(tick);
      setHoverTick(null);
      emitSeek(tick, true);
    },
    [canSeek, emitSeek, resolveTickFromClientX],
  );

  const handleScrubMove = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (!canSeek) return;
      const tick = resolveTickFromClientX(event.clientX);
      if (tick === null) return;
      if (scrubbingRef.current) {
        setScrubTick(tick);
        emitSeek(tick, false);
      } else {
        setHoverTick(tick);
      }
    },
    [canSeek, emitSeek, resolveTickFromClientX],
  );

  const finishScrub = useCallback(
    (
      event: React.PointerEvent<HTMLElement>,
      commitPointerPosition: boolean,
    ) => {
      if (!scrubbingRef.current) return;
      scrubbingRef.current = false;
      if (commitPointerPosition) {
        const tick = resolveTickFromClientX(event.clientX);
        if (tick !== null && tick !== lastSentTickRef.current) {
          emitSeek(tick, true);
        }
      }
      try {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      } catch {
        // Ignore if capture was already released.
      }
      setScrubTick(null);
    },
    [emitSeek, resolveTickFromClientX],
  );

  const handlePointerLeave = useCallback(() => {
    if (!scrubbingRef.current) {
      setHoverTick(null);
    }
  }, []);

  const handleRulerKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (timeline === null || onSeek === undefined || timeline.totalTicks <= 0)
        return;
      const current = scrubTick ?? playbackTick;
      const step = event.shiftKey
        ? ticksPerBar(timeline)
        : timeline.ticksPerQuarter;
      let nextTick: number | null = null;
      if (event.key === 'ArrowRight') nextTick = current + step;
      else if (event.key === 'ArrowLeft') nextTick = current - step;
      else if (event.key === 'Home') nextTick = 0;
      else if (event.key === 'End') nextTick = timeline.totalTicks;
      if (nextTick === null) return;
      event.preventDefault();
      const clamped = Math.min(
        timeline.totalTicks,
        Math.max(0, Math.round(nextTick)),
      ) as Tick;
      emitSeek(clamped, true);
    },
    [emitSeek, onSeek, playbackTick, scrubTick, timeline],
  );

  if (timeline === null) return null;

  const bars = createBarBoundaryLabels(
    timeline,
    { startTick, endTick },
    9,
  ).filter((mark) => mark.tick >= startTick && mark.tick < endTick);
  const totalBars = timelineBarCount(timeline);
  const displayTick = scrubTick ?? playbackTick;
  const isScrubbing = scrubTick !== null;
  const ratio = (tick: Tick) => (tick - startTick) / span;
  const playheadRatio = ratio(displayTick);
  const hoverRatio =
    hoverTick !== null && hoverTick >= startTick && hoverTick <= endTick
      ? ratio(hoverTick)
      : null;
  const playheadStyleLeft = timelineLeftExpression(playheadRatio);
  const activePositionLabel = barBeatLabelAtTick(
    timeline,
    hoverTick ?? displayTick,
  );

  return (
    <section
      ref={root}
      className="arrangement-map"
      data-review-mode={reviewMode || undefined}
      data-live-draft={liveDraftMode || undefined}
      data-scrubbing={isScrubbing || undefined}
      data-seekable={canSeek || undefined}
      aria-labelledby="arrangement-map-title"
    >
      <header
        className="arrangement-map__header"
        style={
          reviewMode ? { padding: 0, height: 0, overflow: 'hidden' } : undefined
        }
      >
        <h2
          id="arrangement-map-title"
          className={reviewMode ? 'candidate-stage__sr-only' : undefined}
        >
          {reviewMode ? 'Candidate review' : 'Arrangement'}
        </h2>
        {!reviewMode && (
          <div className="arrangement-map__meta">
            {liveDraftMode && (
              <span className="arrangement-map__live-pill">
                <span
                  className="arrangement-map__live-dot"
                  aria-hidden="true"
                />
                Live Draft
              </span>
            )}
            <span
              className="arrangement-map__position"
              data-active={isScrubbing || hoverTick !== null || undefined}
            >
              {activePositionLabel}
            </span>
            <span className="arrangement-map__length">
              {totalBars} {totalBars === 1 ? 'bar' : 'bars'}
            </span>
          </div>
        )}
      </header>
      <div className="arrangement-map__ruler">
        {controls}
        <div
          ref={ruler}
          className="arrangement-map__ruler-track"
          role={canSeek ? 'slider' : undefined}
          tabIndex={canSeek ? 0 : undefined}
          aria-label={canSeek ? 'Playback position' : undefined}
          aria-valuemin={canSeek ? 0 : undefined}
          aria-valuemax={canSeek ? timeline.totalTicks : undefined}
          aria-valuenow={canSeek ? displayTick : undefined}
          aria-valuetext={
            canSeek ? barBeatLabelAtTick(timeline, displayTick) : undefined
          }
          onPointerDown={handleScrubStart}
          onPointerMove={handleScrubMove}
          onPointerUp={(event) => {
            finishScrub(event, true);
          }}
          onPointerCancel={(event) => {
            finishScrub(event, false);
          }}
          onLostPointerCapture={(event) => {
            finishScrub(event, false);
          }}
          onPointerLeave={handlePointerLeave}
          onKeyDown={handleRulerKeyDown}
        >
          {bars.map(({ bar, tick }) => (
            <small key={tick} style={{ left: percent(ratio(tick) * 100) }}>
              {bar}
            </small>
          ))}
        </div>
      </div>
      <div className="arrangement-map__tracks">
        {bars.map(({ tick }) => (
          <div
            key={tick}
            className="arrangement-map__grid-line"
            style={{ left: timelineLeftExpression(ratio(tick)) }}
            aria-hidden="true"
          />
        ))}
        {hoverRatio !== null && !isScrubbing && (
          <div
            className="arrangement-map__hover-line"
            style={{ left: timelineLeftExpression(hoverRatio) }}
            aria-hidden="true"
          />
        )}
        <div
          className="arrangement-map__playhead"
          style={{
            left: playheadStyleLeft,
            display:
              playheadRatio < 0 || playheadRatio > 1 ? 'none' : undefined,
          }}
          aria-hidden="true"
        >
          {canSeek && (
            <span
              className="arrangement-map__playhead-handle"
              onPointerDown={handleScrubStart}
              onPointerMove={handleScrubMove}
              onPointerUp={(event) => {
                finishScrub(event, true);
              }}
              onPointerCancel={(event) => {
                finishScrub(event, false);
              }}
              onLostPointerCapture={(event) => {
                finishScrub(event, false);
              }}
            />
          )}
        </div>
        {timeline.tracks.map((track) => {
          const presentation = trackPresentation[track.trackId];
          const preset = sounds
            ? getSoundPreset(sounds.tracks[track.trackId].presetId)
            : undefined;
          const name = preset?.instrument ?? presentation.label;
          const number = slotNumber(track.trackId);
          const identity = `Track ${number} · ${name}`;
          const muted = mutedTrackIds.has(track.trackId);
          const soloed = soloTrackIds.has(track.trackId);
          const liveUpdated = highlightedTrackIds?.has(track.trackId) ?? false;
          return (
            <article
              className={`arrangement-map__track${liveUpdated ? ' is-live-updated' : ''}`}
              data-focused={focusedTrackId === track.trackId || undefined}
              data-muted={muted || undefined}
              data-live-updated={liveUpdated || undefined}
              key={track.trackId}
            >
              <button
                className="arrangement-map__identity"
                type="button"
                aria-pressed={focusedTrackId === track.trackId}
                aria-label={`Show ${name} sound · Track ${number}`}
                title={preset ? `${identity} · ${preset.label}` : identity}
                onClick={() => {
                  onFocusTrack(track.trackId);
                }}
              >
                <span
                  style={
                    {
                      '--track-color': presentation.color,
                    } as React.CSSProperties
                  }
                >
                  {number}
                </span>
                <strong>
                  {name}
                  {preset && preset.label !== name && (
                    <small>{preset.label}</small>
                  )}
                </strong>
              </button>
              <div className="arrangement-map__mix">
                <button
                  type="button"
                  aria-label={`${muted ? 'Unmute' : 'Mute'} ${identity}`}
                  aria-pressed={muted}
                  onClick={() => {
                    onToggleMute(track.trackId);
                  }}
                >
                  M
                </button>
                <button
                  type="button"
                  aria-label={`${soloed ? 'Unsolo' : 'Solo'} ${identity}`}
                  aria-pressed={soloed}
                  onClick={() => {
                    onToggleSolo(track.trackId);
                  }}
                >
                  S
                </button>
              </div>
              <div
                className="arrangement-map__clips"
                onPointerDown={handleScrubStart}
                onPointerMove={handleScrubMove}
                onPointerUp={(event) => {
                  finishScrub(event, true);
                }}
                onPointerCancel={(event) => {
                  finishScrub(event, false);
                }}
                onLostPointerCapture={(event) => {
                  finishScrub(event, false);
                }}
                onPointerLeave={handlePointerLeave}
              >
                <TrackClips
                  track={track}
                  startTick={startTick}
                  endTick={endTick}
                  reviewMode={reviewMode}
                  instrument={preset?.instrument}
                  presetLabel={preset?.label}
                />
              </div>
            </article>
          );
        })}
      </div>
      {scroll}
    </section>
  );
};
