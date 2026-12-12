import { useState, type ReactNode } from 'react';
import {
  EFFECTS,
  FACTORY_CHAINS,
  FILTER_MODES,
  MAX_TRACK_EFFECTS,
  isEffectChain,
  isEffectId,
  sameEffects,
  type ChainPreset,
  type EffectChain,
  type TrackEffect,
} from '@agent-music/contracts';

const libraryKey = 'studio.effect-presets.v1';
function readLibrary(): ChainPreset[] {
  const data: unknown = JSON.parse(localStorage.getItem(libraryKey) ?? '[]');
  if (
    !Array.isArray(data) ||
    !data.every(
      (item: unknown): item is ChainPreset =>
        item !== null &&
        typeof item === 'object' &&
        'name' in item &&
        typeof item.name === 'string' &&
        'effects' in item &&
        isEffectChain(item.effects),
    )
  )
    throw new Error('Could not read saved effect presets.');
  return data;
}

interface Props {
  readonly effects: EffectChain;
  readonly disabled: boolean;
  readonly onChange: (chain: EffectChain) => void;
  readonly children: ReactNode;
}

export function EffectRack({ effects, disabled, onChange, children }: Props) {
  const [selected, setSelected] = useState(0);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [saved, setSaved] = useState(() => {
    try {
      return readLibrary();
    } catch {
      return [];
    }
  });
  const index = Math.min(selected, effects.length - 1);
  const current = effects[index];
  const presets = [...FACTORY_CHAINS, ...saved];
  const match = presets.findIndex((preset) =>
    sameEffects(preset.effects, effects),
  );
  const update = (next: TrackEffect) => {
    onChange(effects.map((effect, i) => (i === index ? next : effect)));
  };
  const move = (delta: number) => {
    if (!current) return;
    const next = [...effects];
    next.splice(index, 1);
    next.splice(index + delta, 0, current);
    setSelected(index + delta);
    onChange(next);
  };
  const store = (remove: boolean) => {
    const title = name.trim();
    if (!title) return;
    try {
      if (FACTORY_CHAINS.some((p) => p.name === title)) {
        setMessage('Choose a different name.');
        return;
      }
      const all = readLibrary();
      const remaining = all.filter((p) => p.name !== title);
      if (
        remaining.length !== all.length &&
        !window.confirm(`${remove ? 'Delete' : 'Replace'} preset “${title}”?`)
      )
        return;
      if (!remove) remaining.push({ name: title, effects });
      localStorage.setItem(libraryKey, JSON.stringify(remaining));
      setSaved(remaining);
      setSaving(false);
      setMessage('');
    } catch {
      setMessage('Local preset library unavailable.');
    }
  };
  return (
    <div
      className="tone-console__editor fx-rack"
      role="group"
      aria-label="Audio effects"
    >
      <div className="fx-rack__strip">
        <select
          aria-label="Add effect"
          value=""
          disabled={disabled || effects.length >= MAX_TRACK_EFFECTS}
          onChange={(event) => {
            const id = event.currentTarget.value;
            if (isEffectId(id)) {
              setSelected(effects.length);
              onChange([...effects, { id }]);
            }
          }}
        >
          <option value="" disabled>
            + Add effect
          </option>
          {Object.entries(EFFECTS).map(([id, definition]) => (
            <option key={id} value={id}>
              {definition.label}
            </option>
          ))}
        </select>
        <div className="fx-rack__slots">
          {effects.map((slot, i) => (
            <button
              type="button"
              key={i}
              aria-pressed={index === i}
              data-bypassed={!!slot.bypass}
              onClick={() => {
                setSelected(i);
              }}
            >
              <span>{i + 1}</span>
              {EFFECTS[slot.id].label}
              {slot.bypass ? ' · Off' : ''}
            </button>
          ))}
        </div>
      </div>
      {saving ? (
        <div className="fx-rack__buttons">
          <input
            type="text"
            maxLength={48}
            autoFocus
            placeholder="Preset name"
            aria-label="Preset name"
            value={name}
            onChange={(event) => {
              setName(event.currentTarget.value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing)
                store(false);
              if (event.key === 'Escape') setSaving(false);
            }}
          />
          <button
            type="button"
            disabled={!name.trim() || !current}
            onClick={() => {
              store(false);
            }}
          >
            Save
          </button>
          {saved.some((p) => p.name === name.trim()) && (
            <button
              type="button"
              onClick={() => {
                store(true);
              }}
            >
              Delete
            </button>
          )}
          <button
            type="button"
            aria-label="Cancel preset save"
            onClick={() => {
              setSaving(false);
              setMessage('');
            }}
          >
            ×
          </button>
        </div>
      ) : (
        <div className="fx-rack__buttons">
          <select
            aria-label="Effect preset"
            disabled={disabled}
            value={match < 0 ? '' : String(match)}
            onChange={(event) => {
              const preset = presets[Number(event.currentTarget.value)];
              if (preset) {
                setSelected(0);
                onChange(preset.effects);
              }
            }}
          >
            <option value="" disabled>
              {current ? 'Custom chain' : 'Choose a preset'}
            </option>
            <optgroup label="Studio">
              {FACTORY_CHAINS.map((p, i) => (
                <option key={p.name} value={i}>
                  {p.name}
                </option>
              ))}
            </optgroup>
            {saved.length > 0 && (
              <optgroup label="My presets">
                {saved.map((p, i) => (
                  <option key={p.name} value={i + FACTORY_CHAINS.length}>
                    {p.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          <button
            type="button"
            disabled={!current}
            title="Save this chain on this device"
            onClick={() => {
              setName(
                match >= FACTORY_CHAINS.length
                  ? (presets[match]?.name ?? '')
                  : '',
              );
              setSaving(true);
            }}
          >
            Save preset
          </button>
        </div>
      )}
      {children}
      <div className="fx-rack__device">
        {message && <span role="alert">{message}</span>}
        {current ? (
          <>
            <div className="fx-rack__buttons">
              <button
                type="button"
                disabled={disabled}
                aria-pressed={!!current.bypass}
                onClick={() => {
                  update({ ...current, bypass: !current.bypass });
                }}
              >
                Bypass
              </button>
              <button
                type="button"
                disabled={disabled || index === 0}
                aria-label="Move effect earlier"
                onClick={() => {
                  move(-1);
                }}
              >
                ←
              </button>
              <button
                type="button"
                disabled={disabled || index === effects.length - 1}
                aria-label="Move effect later"
                onClick={() => {
                  move(1);
                }}
              >
                →
              </button>
              <button
                type="button"
                disabled={disabled}
                onClick={() => {
                  update({ id: current.id });
                }}
              >
                Reset
              </button>
              <button
                type="button"
                disabled={disabled}
                onClick={() => {
                  onChange(effects.filter((_, i) => i !== index));
                }}
              >
                Remove
              </button>
            </div>
            {EFFECTS[current.id].controls.map(
              ({ key, label, initial, min, max, unit }) => {
                const value = current.params?.[key] ?? initial;
                const set = (v: number) => {
                  update({
                    ...current,
                    params: { ...current.params, [key]: v },
                  });
                };
                return (
                  <label className="fx-rack__param" key={key}>
                    <span>{label}</span>
                    {key === 'mode' ? (
                      <select
                        aria-label={label}
                        disabled={disabled}
                        value={value}
                        onChange={(event) => {
                          set(Number(event.currentTarget.value));
                        }}
                      >
                        {FILTER_MODES.map((mode, i) => (
                          <option key={mode} value={i}>
                            {mode}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <>
                        <input
                          type="range"
                          min={min}
                          max={max}
                          aria-label={label}
                          value={value}
                          disabled={disabled}
                          onChange={(event) => {
                            set(event.currentTarget.valueAsNumber);
                          }}
                        />
                        <output>
                          {key === 'rate'
                            ? `${(value / 10).toFixed(1)} Hz`
                            : `${String(value)} ${unit}`}
                        </output>
                      </>
                    )}
                  </label>
                );
              },
            )}
          </>
        ) : (
          <div className="fx-rack__empty">
            <strong>Clean signal</strong>
            <span>
              Add an effect or load a preset. Audio flows from left to right.
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
