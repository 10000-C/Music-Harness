import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ExportCurrentView } from './export-current.js';

(globalThis as unknown as { React: typeof React }).React = React;

describe('ExportCurrentView presentation', () => {
  it('offers a named MusicXML score beside MIDI and WAV', () => {
    const html = renderToStaticMarkup(
      createElement(ExportCurrentView, {
        projectName: 'My Project',
        currentRevision: 'rev123',
        currentReady: true,
        playbackInputReady: true,
        selectedPaths: {},
        onChoosePath: vi.fn(),
      }),
    );

    expect(html).toContain('Standard MIDI');
    expect(html).toContain('Full mix WAV');
    expect(html).toContain('MusicXML score');
    expect(html).toContain('Sheet music PDF');
    expect(html).toContain('Suggested: My Project.pdf');
    expect(html).not.toContain('.abc');
    expect(html).toContain('Suggested: My Project.musicxml');
    expect(html.match(/Choose destination/gu)).toHaveLength(4);
  });

  it('shows WAV progress and a cancel button, then the actual failure message', () => {
    const render = (status: 'exporting' | 'failed') =>
      renderToStaticMarkup(
        createElement(ExportCurrentView, {
          projectName: 'Song',
          currentRevision: 'rev123',
          currentReady: true,
          playbackInputReady: true,
          selectedPaths: { wav: 'song.wav' },
          exportStates: { wav: status },
          wavProgress: 42,
          exportErrors: { wav: 'The export file could not be written.' },
          onCancelWav: vi.fn(),
          onChoosePath: vi.fn(),
          onStartExport: vi.fn(),
        }),
      );
    expect(render('exporting')).toContain('42%');
    expect(render('exporting')).toContain('Cancel export');
    expect(render('failed')).toContain('The export file could not be written.');
    expect(render('failed')).not.toContain('Cancel export');
  });

  it('displays export statuses and disables buttons when busy', () => {
    const html = renderToStaticMarkup(
      createElement(ExportCurrentView, {
        projectName: 'My Project',
        currentRevision: 'rev123',
        currentReady: true,
        playbackInputReady: true,
        selectedPaths: { midi: '/path/to/export.mid' },
        exportStates: { midi: 'exporting' },
        onChoosePath: vi.fn(),
        onStartExport: vi.fn(),
      }),
    );

    expect(html).toContain('export-status--exporting');
    expect(html).toContain('Status: Exporting');
    expect(html).toContain('disabled=""');
  });
});
