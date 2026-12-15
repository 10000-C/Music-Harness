import { describe, expect, it, vi } from 'vitest';
import type { ProjectId } from '@agent-music/contracts';
import {
  createCurrentExportAdapter,
  type CurrentWavRenderer,
} from '../src/renderer/export/current-export-adapter.js';
import type {
  ExportFileWriteCommand,
  ExportFileWriteResult,
  ExportPreparationResult,
} from '../src/shared/export-bridge.js';

const projectId = '00000000-0000-4000-8000-000000000501' as ProjectId;

const prepared: ExportPreparationResult = {
  ok: true,
  result: {
    projectId,
    currentRevision: 'current-42',
    midiFileBytes: new Uint8Array([0x4d, 0x54, 0x68, 0x64]),
  },
};

const createWavRenderer = (): CurrentWavRenderer => ({
  render: vi.fn<CurrentWavRenderer['render']>(async (_midi, write) => {
    await write(Uint8Array.of(1, 2, 3, 4), 0);
    await write(Uint8Array.of(5, 6, 7, 8), 1);
    return 2;
  }),
});

const createAdapter = (
  options: {
    readonly preparation?: ExportPreparationResult;
    readonly write?: (
      command: ExportFileWriteCommand,
    ) => Promise<ExportFileWriteResult | undefined>;
    readonly wavRenderer?: CurrentWavRenderer;
  } = {},
) => {
  const writes: ExportFileWriteCommand[] = [];
  const adapter = createCurrentExportAdapter({
    projectId,
    preparation: {
      prepareCurrentExport: async () => options.preparation ?? prepared,
    },
    files: {
      writeCurrentExport: async (command) => {
        writes.push(command);
        return (
          (await options.write?.(command)) ?? {
            ok: true as const,
            path: command.path,
            bytesWritten: 'bytes' in command ? command.bytes.byteLength : 0,
          }
        );
      },
    },
    wavRenderer: options.wavRenderer ?? createWavRenderer(),
  });
  return { adapter, writes };
};

describe('Current export adapter', () => {
  it('delivers Current MusicXML as UTF-8 without rendering audio or writing ABC', async () => {
    const score =
      '<?xml version="1.0"?><score-partwise><work><work-title>夜曲</work-title></work></score-partwise>';
    const wavRenderer = createWavRenderer();
    const { adapter, writes } = createAdapter({
      wavRenderer,
      preparation: {
        ok: true,
        result: { ...prepared.result, musicXml: score },
      },
    });
    const bytes = new TextEncoder().encode(score);
    expect(await adapter.exportCurrent('musicxml', 'song.musicxml')).toEqual({
      ok: true,
      path: 'song.musicxml',
      format: 'musicxml',
      currentRevision: 'current-42',
      bytesWritten: bytes.byteLength,
    });
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      type: 'export.writeFile',
      format: 'musicxml',
      projectId,
      currentRevision: 'current-42',
      bytes,
    });
    expect(wavRenderer.render).not.toHaveBeenCalled();
    const missing = createAdapter();
    expect(
      await missing.adapter.exportCurrent('musicxml', 'song.musicxml'),
    ).toMatchObject({ ok: false, code: 'SCORE_UNAVAILABLE' });
    expect(
      await missing.adapter.exportCurrent('pdf', 'song.pdf'),
    ).toMatchObject({ ok: false, code: 'SCORE_UNAVAILABLE' });
    expect(missing.writes).toHaveLength(0);
  });

  it('prepares a fresh Current snapshot and writes MIDI bytes with revision identity', async () => {
    const { adapter, writes } = createAdapter();
    await expect(
      adapter.exportCurrent('midi', 'D:/exports/song.mid'),
    ).resolves.toEqual({
      ok: true,
      path: 'D:/exports/song.mid',
      bytesWritten: 4,
      format: 'midi',
      currentRevision: 'current-42',
    });
    expect(writes[0]).toMatchObject({
      format: 'midi',
      currentRevision: 'current-42',
      projectId,
    });
    expect(writes[0]?.type === 'export.writeFile' && writes[0].bytes).toEqual(
      new Uint8Array([0x4d, 0x54, 0x68, 0x64]),
    );
  });

  it('renders WAV from the exact prepared MIDI including program changes', async () => {
    const wavRenderer = createWavRenderer();
    const { adapter, writes } = createAdapter({ wavRenderer });
    await expect(
      adapter.exportCurrent('wav', 'D:/exports/song.wav'),
    ).resolves.toMatchObject({
      ok: true,
      format: 'wav',
      currentRevision: 'current-42',
    });
    expect(wavRenderer.render).toHaveBeenCalledWith(
      prepared.result.midiFileBytes,
      expect.any(Function),
      undefined,
      prepared.result.soundConfig,
    );
    expect(writes).toMatchObject([
      { type: 'export.wavChunk', offset: 0, bytes: Uint8Array.of(1, 2, 3, 4) },
      { type: 'export.wavChunk', offset: 1 },
      { type: 'export.wavFinish', frames: 2 },
    ]);
    expect(new Set(writes.map((w) => w.requestId)).size).toBe(1);
  });
  it('aborts the temporary WAV if cancelled between writes', async () => {
    const controller = new AbortController();
    const { adapter, writes } = createAdapter({
      write: () => {
        controller.abort();
        return Promise.resolve(undefined);
      },
    });
    await expect(
      adapter.exportCurrent('wav', 'song.wav', controller.signal),
    ).resolves.toMatchObject({ code: 'EXPORT_CANCELLED' });
    expect(writes.map((c) => c.type)).toEqual([
      'export.wavChunk',
      'export.wavAbort',
    ]);
  });
  it('preserves the write error and stops requesting audio if a chunk cannot be saved', async () => {
    const { adapter, writes } = createAdapter({
      write: () =>
        Promise.resolve({
          ok: false,
          code: 'EXPORT_WRITE_FAILED',
          userMessage: 'Disk full',
        }),
    });
    await expect(
      adapter.exportCurrent('wav', 'song.wav'),
    ).resolves.toMatchObject({
      code: 'EXPORT_WRITE_FAILED',
      userMessage: 'Disk full',
    });
    expect(writes.map((c) => c.type)).toEqual([
      'export.wavChunk',
      'export.wavAbort',
    ]);
  });

  it('fails closed for another project, cancellation, malformed preparation, and concurrent exports', async () => {
    const mismatch: ExportPreparationResult = {
      ok: true,
      result: {
        ...prepared.result,
        projectId: '00000000-0000-4000-8000-000000000599' as ProjectId,
      },
    };
    const { adapter } = createAdapter({ preparation: mismatch });
    await expect(
      adapter.exportCurrent('midi', 'D:/exports/song.mid'),
    ).resolves.toEqual({
      ok: false,
      code: 'PROJECT_MISMATCH',
      userMessage: 'Export data belongs to another project.',
    });

    const cancelled = createAdapter().adapter;
    const controller = new AbortController();
    controller.abort();
    await expect(
      cancelled.exportCurrent('wav', 'D:/exports/song.wav', controller.signal),
    ).resolves.toMatchObject({ ok: false, code: 'EXPORT_CANCELLED' });

    const malformed = createAdapter({
      preparation: { ok: true, result: { projectId } } as never,
    }).adapter;
    await expect(
      malformed.exportCurrent('midi', 'D:/exports/song.mid'),
    ).resolves.toMatchObject({
      ok: false,
      code: 'INVALID_EXPORT_PREPARATION',
    });

    let release!: () => void;
    const first = createAdapter({
      write: async () =>
        new Promise((resolve) => {
          release = () => {
            resolve(undefined);
          };
        }),
    });
    const pending = first.adapter.exportCurrent('midi', 'D:/exports/song.mid');
    await expect(
      first.adapter.exportCurrent('midi', 'D:/exports/other.mid'),
    ).resolves.toMatchObject({ ok: false, code: 'EXPORT_IN_PROGRESS' });
    release();
    await pending;
  });
});
