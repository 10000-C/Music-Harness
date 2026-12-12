import { trackInstruments } from '../../shared/track-instruments.js';
import { useState, useEffect, useRef } from 'react';
import { SlidersHorizontalIcon } from '@phosphor-icons/react/SlidersHorizontal';
import { XIcon } from '@phosphor-icons/react/X';
import type { TrackId } from '../b-contracts/index.js';
import { trackPresentation } from './timeline/track-palette.js';

interface ToneConsoleProps {
  readonly trackId: TrackId;
  readonly muted: boolean;
  readonly soloed: boolean;
  readonly onToggleMute: (trackId: TrackId) => void;
  readonly onToggleSolo: (trackId: TrackId) => void;
}

export const ToneConsole = ({
  trackId,
  muted,
  soloed,
  onToggleMute,
  onToggleSolo,
}: ToneConsoleProps) => {
  const [collapsed, setCollapsed] = useState(false);
  const lastTrackIdRef = useRef(trackId);

  // Automatically reopen when user focuses a different track
  useEffect(() => {
    if (lastTrackIdRef.current !== trackId) {
      lastTrackIdRef.current = trackId;
      setCollapsed(false);
    }
  }, [trackId]);

  const track = trackPresentation[trackId];
  const instrument = trackInstruments[trackId];
  const details = [
    ['Instrument', instrument.label],
    ['SoundFont', 'FluidR3 GM'],
    ['MIDI channel', String(instrument.channel + 1)],
    ['Program (0–127)', String(instrument.program)],
  ] as const;

  if (collapsed) {
    return (
      <aside className="tone-console-dock" aria-label="Sound character docked">
        <button
          type="button"
          className="tone-console-dock__pill"
          style={{ '--track-color': track.color } as React.CSSProperties}
          onClick={() => {
            setCollapsed(false);
          }}
          title="Expand sound character inspector"
        >
          <span className="tone-console-dock__dot" aria-hidden="true" />
          <span className="tone-console-dock__icon">
            <SlidersHorizontalIcon size={13} weight="bold" />
          </span>
          <span className="tone-console-dock__title">
            Sound character · <strong>{track.label}</strong>
          </span>
          <span className="tone-console-dock__badge">Show</span>
        </button>
      </aside>
    );
  }

  return (
    <section
      className="tone-console"
      style={{ '--track-color': track.color } as React.CSSProperties}
      aria-labelledby="tone-console-title"
    >
      <header className="tone-console__header">
        <span className="tone-console__heading">
          <span className="tone-console__swatch" aria-hidden="true" />
          <div>
            <h2 id="tone-console-title">Sound character · {track.label}</h2>
            <p>General MIDI · default track preset</p>
          </div>
        </span>
        <div
          className="tone-console__actions"
          aria-label={`${track.label} controls`}
        >
          <button
            type="button"
            aria-label={muted ? 'Unmute track' : 'Mute track'}
            aria-pressed={muted}
            onClick={() => {
              onToggleMute(trackId);
            }}
          >
            Mute
          </button>
          <button
            type="button"
            aria-label={soloed ? 'Soloed' : 'Solo track'}
            aria-pressed={soloed}
            onClick={() => {
              onToggleSolo(trackId);
            }}
          >
            Solo
          </button>
          <button
            type="button"
            className="tone-console__close-btn"
            onClick={() => {
              setCollapsed(true);
            }}
            aria-label="Close sound character inspector"
            title="Close inspector"
          >
            <XIcon weight="bold" />
          </button>
        </div>
      </header>
      <div className="tone-console__profile">
        {details.map(([label, value]) => (
          <article key={label}>
            <span>{label}</span>
            <strong title={value}>{value}</strong>
          </article>
        ))}
      </div>
    </section>
  );
};
