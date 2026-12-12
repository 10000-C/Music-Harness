import React, { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToneConsole } from './tone-console.js';

function render(props: Partial<ComponentProps<typeof ToneConsole>> = {}) {
  return renderToStaticMarkup(
    createElement(ToneConsole, {
      trackId: 'track.guitar',
      muted: false,
      soloed: false,
      onToggleMute: vi.fn(),
      onToggleSolo: vi.fn(),
      onChange: vi.fn(),
      onAudition: vi.fn(),
      onResetDraft: vi.fn(),
      onSave: vi.fn(),
      ...props,
    }),
  );
}

describe('ToneConsole', () => {
  beforeEach(() => {
    vi.stubGlobal('React', React);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ['track.drums', 'Standard Kit'],
    ['track.bass', 'Fingered Bass'],
    ['track.guitar', 'Clean Guitar'],
    ['track.keys', 'Grand Piano'],
    ['track.strings', 'String Ensemble'],
    ['track.winds', 'Flute'],
  ] as const)(
    'shows the original %s preset without a saved sound',
    (trackId, label) => {
      const html = render({ trackId });
      expect(
        html.split('class="tone-console__profile"')[1]?.split('</div>')[0],
      ).toContain(`<strong>${label}</strong>`);
    },
  );

  it('shows the default mix and offers preview before any edit', () => {
    const html = render();
    expect(html).toContain('<output for="tone-volume">100</output>');
    expect(html).toContain('<output for="tone-brightness">64</output>');
    expect(html).toContain('<output for="tone-pan">Center 64</output>');
    expect(html).toMatch(
      /<button type="button" title="Play example notes">.*?Preview<\/button>/,
    );
    expect(html).toContain('disabled="">Save as candidate</button>');
    expect(html).toContain('disabled="">Undo draft</button>');
  });

  it('displays the candidate draft rather than the track defaults', () => {
    const html = render({
      sound: { presetId: 'cello', volume: 80, brightness: 0, pan: 127 },
      dirty: true,
      editingCandidate: true,
    });
    expect(html).toContain('Editing Candidate · Draft');
    expect(html).toContain('<strong>Cello</strong>');
    expect(html).toContain('<output for="tone-volume">80</output>');
    expect(html).toContain('<output for="tone-brightness">0</output>');
    expect(html).toContain('<output for="tone-pan">Right 127</output>');
    expect(html).toContain('type="button">Update candidate</button>');
    expect(html).toContain('type="button">Undo draft</button>');
  });

  it('allows only a local undo when another writer superseded the draft', () => {
    const html = render({ disabled: true, stale: true, dirty: true });
    expect(html).toContain('type="button">Undo draft</button>');
    expect(html).toContain('disabled="">Save as candidate</button>');
  });

  it.each([{ disabled: true }, { saving: true }])(
    'locks edits, not monitoring, when %o',
    (state) => {
      const html = render({ ...state, dirty: true, muted: true });
      expect(html).toContain(
        'aria-label="Unmute track" aria-pressed="true">Mute</button>',
      );
      expect(html).toContain('aria-label="Next preset" disabled=""');
      expect(
        html.match(/<input [^>]*type="range"[^>]*disabled=""/g),
      ).toHaveLength(3);
      expect(html).toContain('disabled="">Undo draft</button>');
      expect(html).toContain(
        state.saving
          ? 'disabled="">Saving…</button>'
          : 'disabled="">Save as candidate</button>',
      );
    },
  );
});
