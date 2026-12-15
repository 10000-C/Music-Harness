import { printScore } from './print-score.js';
import { streamMix, type WritePcm } from './render-effect-mix.js';
import type { StudioBlock, RenderOptions } from './render-studio-wav.js';
import { loadStudioSoundFont } from '../opendaw-runtime/builtin-soundfont.js';
import type { PreparedCurrentExport, ProjectId } from '@agent-music/contracts';
import {
  isExportFileWriteResult,
  isExportPreparationResult,
  type DesktopExportFormat,
  type ExportFileWriteCommand,
  type ExportFileWriteResult,
  type ExportPreparationResult,
} from '../../shared/export-bridge.js';

export interface CurrentExportPreparationBridge {
  prepareCurrentExport(
    includeScore?: boolean,
  ): Promise<ExportPreparationResult>;
}

export interface CurrentExportFileBridge {
  writeCurrentExport(
    command: ExportFileWriteCommand,
  ): Promise<ExportFileWriteResult>;
}

export interface CurrentWavRenderer {
  render(
    midi: Uint8Array,
    write: WritePcm,
    signal?: AbortSignal,
    config?: PreparedCurrentExport['soundConfig'],
    options?: RenderOptions,
  ): Promise<number>;
}

export type CurrentExportOutcome =
  | Readonly<{
      ok: true;
      path: string;
      bytesWritten: number;
      format: DesktopExportFormat;
      currentRevision: string;
    }>
  | Readonly<{ ok: false; code: string; userMessage: string }>;

export interface CurrentExportAdapter {
  exportCurrent(
    format: DesktopExportFormat,
    path: string,
    signal?: AbortSignal,
  ): Promise<CurrentExportOutcome>;
}

const unavailable = (
  code: string,
  userMessage: string,
): CurrentExportOutcome => ({ ok: false, code, userMessage });

const asWriteOutcome = (
  result: ExportFileWriteResult,
  format: DesktopExportFormat,
  currentRevision: string,
): CurrentExportOutcome =>
  result.ok
    ? {
        ok: true,
        path: result.path,
        bytesWritten: result.bytesWritten,
        format,
        currentRevision,
      }
    : unavailable(result.code, result.userMessage);

const isPreparedForProject = (
  prepared: PreparedCurrentExport,
  projectId: ProjectId,
): boolean => prepared.projectId === projectId;

export const createCurrentExportAdapter = ({
  projectId,
  preparation,
  files,
  wavRenderer,
}: {
  readonly projectId: ProjectId;
  readonly preparation: CurrentExportPreparationBridge;
  readonly files: CurrentExportFileBridge;
  readonly wavRenderer: CurrentWavRenderer;
}): CurrentExportAdapter => {
  let inFlight: Promise<CurrentExportOutcome> | null = null;

  const exportCurrent = (
    format: DesktopExportFormat,
    path: string,
    signal?: AbortSignal,
  ): Promise<CurrentExportOutcome> => {
    if (inFlight !== null) {
      return Promise.resolve(
        unavailable(
          'EXPORT_IN_PROGRESS',
          'Another Current export is already in progress.',
        ),
      );
    }
    const operation = runExport(format, path, signal);
    inFlight = operation;
    return operation.finally(() => {
      if (inFlight === operation) inFlight = null;
    });
  };

  const runExport = async (
    format: DesktopExportFormat,
    path: string,
    signal?: AbortSignal,
  ): Promise<CurrentExportOutcome> => {
    if (signal?.aborted) {
      return unavailable('EXPORT_CANCELLED', 'Export was cancelled.');
    }
    let preparedResult: ExportPreparationResult;
    try {
      preparedResult = await preparation.prepareCurrentExport(
        format === 'musicxml' || format === 'pdf',
      );
    } catch {
      return unavailable(
        'EXPORT_PREPARATION_FAILED',
        'Current export preparation failed.',
      );
    }
    if (!isExportPreparationResult(preparedResult)) {
      return unavailable(
        'INVALID_EXPORT_PREPARATION',
        'Current export preparation returned invalid data.',
      );
    }
    if (!preparedResult.ok) {
      return unavailable(preparedResult.code, preparedResult.userMessage);
    }
    const prepared = preparedResult.result;
    if (!isPreparedForProject(prepared, projectId)) {
      return unavailable(
        'PROJECT_MISMATCH',
        'Export data belongs to another project.',
      );
    }
    if (signal?.aborted) {
      return unavailable('EXPORT_CANCELLED', 'Export was cancelled.');
    }

    const identity = {
      requestId: `export-${crypto.randomUUID()}`,
      projectId,
      currentRevision: prepared.currentRevision,
      path,
    };
    async function deliver(
      command: ExportFileWriteCommand,
    ): Promise<ExportFileWriteResult> {
      try {
        const result = await files.writeCurrentExport(command);
        if (isExportFileWriteResult(result)) return result;
        return {
          ok: false,
          code: 'INVALID_EXPORT_WRITE_RESULT',
          userMessage: 'The desktop export writer returned invalid data.',
        };
      } catch {
        return {
          ok: false,
          code: 'EXPORT_WRITE_FAILED',
          userMessage: 'The export file could not be written.',
        };
      }
    }
    if (format === 'midi') {
      const result = await deliver({
        ...identity,
        type: 'export.writeFile',
        format,
        bytes: prepared.midiFileBytes,
      });
      return asWriteOutcome(result, format, prepared.currentRevision);
    }
    if (format === 'pdf' || format === 'musicxml') {
      const xml = prepared.musicXml;
      if (!xml)
        return unavailable(
          'SCORE_UNAVAILABLE',
          'Current score is unavailable.',
        );
      try {
        const result =
          format === 'pdf'
            ? await printScore(
                xml,
                () =>
                  deliver({ ...identity, format, type: 'export.printScore' }),
                signal,
              )
            : await deliver({
                ...identity,
                type: 'export.writeFile',
                format,
                bytes: new TextEncoder().encode(xml),
              });
        return asWriteOutcome(result, format, prepared.currentRevision);
      } catch {
        if (signal?.aborted)
          return unavailable('EXPORT_CANCELLED', 'Export was cancelled.');
        return unavailable(
          'SCORE_LAYOUT_FAILED',
          'Could not lay out the score.',
        );
      }
    }
    const stream = { started: false, committed: false };
    let writeFailure: Extract<ExportFileWriteResult, { ok: false }> | undefined;
    const write: WritePcm = async (bytes, offset) => {
      signal?.throwIfAborted();
      stream.started = true;
      const result = await deliver({
        ...identity,
        format,
        type: 'export.wavChunk',
        offset,
        bytes,
      });
      if (!result.ok) {
        writeFailure = result;
        throw new Error(result.userMessage);
      }
    };
    try {
      const frames = await wavRenderer.render(
        prepared.midiFileBytes,
        write,
        signal,
        prepared.soundConfig,
      );
      signal?.throwIfAborted();
      const result = await deliver({
        ...identity,
        format,
        type: 'export.wavFinish',
        frames,
      });
      stream.committed = result.ok;
      return asWriteOutcome(result, format, prepared.currentRevision);
    } catch (error) {
      if (
        signal?.aborted ||
        (error instanceof DOMException && error.name === 'AbortError')
      )
        return unavailable('EXPORT_CANCELLED', 'Export was cancelled.');
      return (
        writeFailure ??
        unavailable(
          'WAV_RENDER_FAILED',
          'WAV rendering failed. The destination was left unchanged.',
        )
      );
    } finally {
      if (stream.started && !stream.committed)
        await deliver({ ...identity, format, type: 'export.wavAbort' });
    }
  };

  return { exportCurrent };
};

export const createStudioWavRenderer = (
  onProgress?: (percent: number) => void,
): CurrentWavRenderer => ({
  async render(midi, write, signal, config, options) {
    signal?.throwIfAborted();
    const soundFont = await loadStudioSoundFont();
    signal?.throwIfAborted();
    const worker = new Worker(
      new URL('./studio-wav.worker.ts', import.meta.url),
      { type: 'module' },
    );
    async function* blocks() {
      let first = true;
      for (;;) {
        signal?.throwIfAborted();
        const listeners = new AbortController();
        try {
          const block = await new Promise<StudioBlock | 'done'>(
            (resolve, reject) => {
              const fail = () => {
                reject(new Error('Studio synthesis failed'));
              };
              worker.onerror = fail;
              worker.onmessageerror = fail;
              worker.onmessage = ({
                data,
              }: MessageEvent<StudioBlock | 'done' | null>) => {
                if (data) resolve(data);
                else fail();
              };
              signal?.addEventListener(
                'abort',
                () => {
                  reject(new DOMException('Export cancelled', 'AbortError'));
                },
                { once: true, signal: listeners.signal },
              );
              worker.postMessage(
                first ? { midi, soundFont, config, options } : 'next',
              );
            },
          );
          first = false;
          if (block === 'done') return;
          yield block;
        } finally {
          listeners.abort();
        }
      }
    }
    try {
      return await streamMix(
        blocks(),
        write,
        signal,
        onProgress,
        options?.maxFrames,
      );
    } finally {
      worker.terminate();
    }
  },
});
