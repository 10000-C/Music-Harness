import { useEffect, useRef, useState } from 'react';
import type { Tick, TickRange } from '../../b-contracts/index.js';
import {
  clampTick,
  createVisibleTickRange,
  maximumTimelineStartTick,
} from './timeline-math.js';

const zero = 0 as Tick;
const fit = { zoom: 1, startTick: zero };

export function zoomAt(
  range: TickRange,
  total: Tick,
  zoom: number,
  anchor: number,
) {
  const span = range.endTick - range.startTick;
  const nextSpan = Math.ceil(total / zoom);
  const start = Math.round(
    range.startTick + (span - nextSpan) * Math.max(0, Math.min(1, anchor)),
  );
  return {
    zoom,
    startTick: clampTick(start, zero, maximumTimelineStartTick(total, zoom)),
  };
}

export function useArrangementViewport(
  total: Tick,
  barTicks: number,
  playhead: Tick,
) {
  const root = useRef<HTMLElement>(null);
  const ruler = useRef<HTMLDivElement>(null);
  const [view, setView] = useState(fit);
  const maximum = Math.max(1, Math.min(total, Math.max(4, total / barTicks)));
  const zoom = Math.min(maximum, view.zoom);
  const range = createVisibleTickRange(total, zoom, view.startTick);
  const span = range.endTick - range.startTick;
  const maxStart = maximumTimelineStartTick(total, zoom);
  const position = (playhead - range.startTick) / span;
  const anchor = position >= 0 && position <= 1 ? position : 0.5;
  const change = (scale: number) => {
    setView(
      zoomAt(
        range,
        total,
        Math.max(1, Math.min(maximum, zoom * scale)),
        anchor,
      ),
    );
  };

  useEffect(() => {
    const node = root.current;
    if (!node) return;
    const wheel = (event: WheelEvent) => {
      const rect = ruler.current?.getBoundingClientRect();
      if (
        !rect?.width ||
        event.clientX < rect.left ||
        event.clientX > rect.right
      )
        return;
      const zooming = event.ctrlKey || event.metaKey;
      if (
        !zooming &&
        !event.shiftKey &&
        Math.abs(event.deltaX) <= Math.abs(event.deltaY)
      )
        return;
      event.preventDefault();
      const unit =
        event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.width : 1;
      const delta =
        (event.shiftKey && event.deltaY ? event.deltaY : event.deltaX) * unit;
      const scale =
        2 ** Math.max(-1, Math.min(1, (-event.deltaY * unit) / 240));
      const pivot = (event.clientX - rect.left) / rect.width;
      setView((previous) => {
        const currentZoom = Math.min(maximum, previous.zoom);
        const current = createVisibleTickRange(
          total,
          currentZoom,
          previous.startTick,
        );
        if (zooming)
          return zoomAt(
            current,
            total,
            Math.max(1, Math.min(maximum, currentZoom * scale)),
            pivot,
          );
        const offset = Math.round(
          (delta * (current.endTick - current.startTick)) / rect.width,
        );
        return {
          zoom: currentZoom,
          startTick: clampTick(
            current.startTick + offset,
            zero,
            maximumTimelineStartTick(total, currentZoom),
          ),
        };
      });
    };
    node.addEventListener('wheel', wheel, { passive: false });
    return () => {
      node.removeEventListener('wheel', wheel);
    };
  }, [total, maximum]);

  return {
    root,
    ruler,
    range,
    span,
    controls: (
      <div
        className="arrangement-zoom"
        role="group"
        aria-label="Timeline zoom controls"
        title="Ctrl / ⌘ + wheel to zoom at the pointer. Shift + wheel to pan."
      >
        <button
          type="button"
          aria-label="Zoom timeline out"
          disabled={zoom === 1}
          onClick={() => {
            change(0.5);
          }}
        >
          −
        </button>
        <output aria-label="Timeline zoom">{Number(zoom.toFixed(1))}×</output>
        <button
          type="button"
          aria-label="Zoom timeline in"
          disabled={zoom >= maximum}
          onClick={() => {
            change(2);
          }}
        >
          +
        </button>
        <button
          type="button"
          aria-label="Fit whole song"
          disabled={zoom === 1}
          onClick={() => {
            setView(fit);
          }}
        >
          Fit
        </button>
      </div>
    ),
    scroll: maxStart > 0 && (
      <input
        className="arrangement-scroll"
        type="range"
        aria-label="Scroll timeline"
        aria-valuetext={`Starts at bar ${String(1 + Math.floor(range.startTick / barTicks))}`}
        min={0}
        max={maxStart}
        step={1}
        value={range.startTick}
        onChange={(event) => {
          setView({
            zoom,
            startTick: clampTick(
              event.currentTarget.valueAsNumber,
              zero,
              maxStart,
            ),
          });
        }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          const delta = Math.max(1, Math.round(Math.min(barTicks, span / 2)));
          setView({
            zoom,
            startTick: clampTick(
              range.startTick + (event.key === 'ArrowLeft' ? -delta : delta),
              zero,
              maxStart,
            ),
          });
        }}
      />
    ),
  };
}
