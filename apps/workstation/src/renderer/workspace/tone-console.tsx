import { EffectRack } from './effect-rack.js';
import {
  DEFAULT_SOUND_CONFIG,
  INSTRUMENT_NAMES,
  slotNumber,
  getSoundPreset,
  sameTrackSound,
  SOUND_PRESETS,
  type TrackId,
  type TrackSound,
  type TrackSoundPatch,
} from '@agent-music/contracts';
import { ArrowCounterClockwiseIcon } from '@phosphor-icons/react/ArrowCounterClockwise';
import { CaretLeftIcon } from '@phosphor-icons/react/CaretLeft';
import { CaretRightIcon } from '@phosphor-icons/react/CaretRight';
import { MagnifyingGlassIcon } from '@phosphor-icons/react/MagnifyingGlass';
import { PlayIcon } from '@phosphor-icons/react/Play';
import { SlidersHorizontalIcon } from '@phosphor-icons/react/SlidersHorizontal';
import { XIcon } from '@phosphor-icons/react/X';
import { useRef, useState } from 'react';
import { trackPresentation } from './timeline/track-palette.js';

interface ToneConsoleProps {
  readonly trackId: TrackId;
  readonly muted: boolean;
  readonly soloed: boolean;
  readonly onToggleMute: (trackId: TrackId) => void;
  readonly onToggleSolo: (trackId: TrackId) => void;
  readonly sound?: TrackSound;
  readonly disabled?: boolean;
  readonly dirty?: boolean;
  readonly stale?: boolean;
  readonly notice?: string | undefined;
  readonly saving?: boolean;
  readonly editingCandidate?: boolean;
  readonly onChange?: (patch: TrackSoundPatch) => void;
  readonly onAudition?: () => void;
  readonly onResetDraft?: () => void;
  readonly onSave?: () => void;
}

const controls = [
  ['volume', 'Volume'],
  ['brightness', 'Brightness'],
  ['pan', 'Pan'],
] as const;

// Switching tracks always reopens the inspector and clears the previous search.
export const ToneConsole = (props: ToneConsoleProps) => (
  <TrackInspector key={props.trackId} {...props} />
);

function TrackInspector({
  trackId,
  muted,
  soloed,
  onToggleMute,
  onToggleSolo,
  sound = DEFAULT_SOUND_CONFIG.tracks[trackId],
  disabled = false,
  dirty = false,
  stale = false,
  notice,
  saving = false,
  editingCandidate = false,
  onChange,
  onAudition,
  onResetDraft,
  onSave,
}: ToneConsoleProps) {
  const [showEffects, setShowEffects] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const track = trackPresentation[trackId];
  const instrument = getSoundPreset(sound.presetId).instrument;
  const number = slotNumber(trackId);

  if (collapsed) {
    return (
      <aside className="tone-console-dock" aria-label="Sound character docked">
        <button
          type="button"
          className="tone-console-dock__pill"
          onClick={() => {
            setCollapsed(false);
          }}
          title="Expand sound character inspector"
        >
          <span className="tone-console-dock__icon">
            <SlidersHorizontalIcon weight="bold" />
          </span>
          <span className="tone-console-dock__title">
            Track {number} · <strong>{instrument}</strong>
            {dirty && ' · Draft'}
          </span>
          <span className="tone-console-dock__badge">Show</span>
        </button>
      </aside>
    );
  }

  const locked = disabled || saving;
  const defaults = {
    ...DEFAULT_SOUND_CONFIG.tracks[trackId],
    presetId: sound.presetId,
  };
  const pan = sound.pan === 64 ? 'Center' : sound.pan < 64 ? 'Left' : 'Right';

  const actions = (
    <>
      <div className="tone-console__row">
        <button
          type="button"
          disabled={locked || !onAudition}
          onClick={() => onAudition?.()}
          title="Play example notes"
        >
          <PlayIcon weight="fill" /> Preview
        </button>
        <button
          type="button"
          disabled={
            locked ||
            !onChange ||
            (showEffects
              ? !sound.effects?.length
              : sameTrackSound({ ...sound, effects: [] }, defaults))
          }
          onClick={() => onChange?.(showEffects ? { effects: [] } : defaults)}
        >
          {showEffects ? 'Clear chain' : 'Reset controls'}
        </button>
      </div>
      <div className="tone-console__row">
        <button
          type="button"
          disabled={saving || (disabled && !stale) || !dirty || !onResetDraft}
          onClick={() => onResetDraft?.()}
        >
          Undo draft
        </button>
        <button
          className="tone-console__save"
          type="button"
          disabled={locked || !dirty || !onSave}
          onClick={() => onSave?.()}
        >
          {saving
            ? 'Saving…'
            : editingCandidate
              ? 'Update candidate'
              : 'Save as candidate'}
        </button>
      </div>
    </>
  );
  return (
    <section className="tone-console" aria-labelledby="tone-console-title">
      <header className="tone-console__header">
        <h2 id="tone-console-title">
          <i style={{ backgroundColor: track.color }} />
          Track {number}
        </h2>
        <select
          className="tone-console__instrument"
          aria-label="Instrument"
          value={instrument}
          disabled={locked || !onChange}
          onChange={(event) => {
            const first = SOUND_PRESETS.find(
              (p) => p.instrument === event.currentTarget.value,
            );
            if (first) onChange?.({ presetId: first.id });
          }}
        >
          {INSTRUMENT_NAMES.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <span className="tone-console__status" role="status">
          {notice ?? (editingCandidate ? 'Editing Candidate' : 'Current')}
          {dirty && ' · Draft'}
        </span>
        <div
          className="tone-console__actions"
          aria-label={`Track ${number} controls`}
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
            className="fx-toggle"
            aria-label="Track effects"
            aria-pressed={showEffects}
            onClick={() => {
              setShowEffects(!showEffects);
            }}
          >
            {showEffects
              ? 'Instrument'
              : `Effects${sound.effects?.length ? ` · ${String(sound.effects.length)}` : ''}`}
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
      {showEffects ? (
        <EffectRack
          effects={sound.effects ?? []}
          disabled={locked || !onChange}
          onChange={(effects) => onChange?.({ effects })}
        >
          {actions}
        </EffectRack>
      ) : (
        <PresetChooser
          key={instrument}
          presetId={sound.presetId}
          disabled={locked || !onChange}
          onSelect={(presetId) => onChange?.({ presetId })}
        >
          {actions}
          <div className="tone-console__mix">
            {controls.map(([field, label]) => {
              const value = sound[field];
              const reset = field === 'pan' ? 'Center pan' : `Reset ${field}`;
              return (
                <div key={field} className="tone-console__control">
                  <label htmlFor={`tone-${field}`}>{label}</label>
                  <input
                    id={`tone-${field}`}
                    type="range"
                    min={0}
                    max={127}
                    value={value}
                    aria-valuetext={
                      field === 'pan' ? `${pan} ${String(value)}` : undefined
                    }
                    disabled={locked || !onChange}
                    onChange={(event) =>
                      onChange?.({ [field]: event.currentTarget.valueAsNumber })
                    }
                  />
                  <output htmlFor={`tone-${field}`}>
                    {field === 'pan' && `${pan} `}
                    {value}
                  </output>
                  <button
                    type="button"
                    aria-label={reset}
                    title={`${reset} (${String(defaults[field])})`}
                    disabled={locked || !onChange || value === defaults[field]}
                    onClick={() => onChange?.({ [field]: defaults[field] })}
                  >
                    <ArrowCounterClockwiseIcon weight="bold" />
                  </button>
                </div>
              );
            })}
          </div>
        </PresetChooser>
      )}
    </section>
  );
}

function PresetChooser({
  presetId,
  disabled,
  onSelect,
  children,
}: {
  presetId: string;
  disabled: boolean;
  onSelect: (id: string) => void;
  children: React.ReactNode;
}) {
  const [query, setQuery] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const current = getSoundPreset(presetId);
  const presets = SOUND_PRESETS.filter(
    (p) => p.instrument === current.instrument,
  );
  const index = presets.findIndex((p) => p.id === presetId);
  const browsing = query !== null && !disabled;
  const matches = (query ?? '').trim().toLowerCase();
  const filtered = presets.filter((p) =>
    p.label.toLowerCase().includes(matches),
  );

  function step(direction: 1 | -1) {
    setQuery(null);
    const next = presets[(index + direction + presets.length) % presets.length];
    if (next) onSelect(next.id);
  }

  function close() {
    setQuery(null);
    trigger.current?.focus();
  }

  function choose(id: string) {
    close();
    if (id !== presetId) onSelect(id);
  }

  return (
    <div
      className="tone-console__editor"
      onKeyDown={(event) => {
        if (browsing && event.key === 'Escape') {
          event.preventDefault();
          close();
        }
      }}
    >
      <div className="tone-console__profile">
        <button
          type="button"
          aria-label="Previous preset"
          disabled={disabled || presets.length < 2}
          onClick={() => {
            step(-1);
          }}
        >
          <CaretLeftIcon weight="bold" />
        </button>
        <button
          type="button"
          ref={trigger}
          aria-expanded={browsing}
          aria-label={`Choose preset: ${current.label}`}
          title={current.label}
          disabled={disabled}
          onClick={() => {
            setQuery(browsing ? null : '');
          }}
        >
          <strong>{current.label}</strong>
          <MagnifyingGlassIcon />
        </button>
        <button
          type="button"
          aria-label="Next preset"
          disabled={disabled || presets.length < 2}
          onClick={() => {
            step(1);
          }}
        >
          <CaretRightIcon weight="bold" />
        </button>
      </div>
      {browsing ? (
        <>
          <input
            type="search"
            autoFocus
            aria-label="Search presets"
            placeholder="Search presets"
            value={query}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
            }}
            onKeyDown={(event) => {
              const first = filtered[0];
              if (
                event.key === 'Enter' &&
                first &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                choose(first.id);
              }
            }}
          />
          <button type="button" onClick={close}>
            Close presets
          </button>
          <div key={matches} className="tone-console__results">
            {filtered.length === 0 && <p role="status">No matching presets</p>}
            <div role="group" aria-label={`${current.instrument} presets`}>
              <h3>{current.instrument} presets</h3>
              {filtered.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={preset.id === presetId}
                  onClick={() => {
                    choose(preset.id);
                  }}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>
        </>
      ) : (
        children
      )}
    </div>
  );
}
