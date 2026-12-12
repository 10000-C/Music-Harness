import { renderEffectMix } from './render-effect-mix.js';
import type { StudioMix } from './render-studio-wav.js';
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
  prepareCurrentExport(): Promise<ExportPreparationResult>;
}

export interface CurrentExportFileBridge {
  writeCurrentExport(
    command: ExportFileWriteCommand,
  ): Promise<ExportFileWriteResult>;
}

export interface CurrentWavRenderer {
  render(
    midi: Uint8Array,
    signal?: AbortSignal,
    config?: PreparedCurrentExport['soundConfig'],
  ): Promise<Uint8Array>;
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
      preparedResult = await preparation.prepareCurrentExport();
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

    let bytes: Uint8Array;
    try {
      if (format === 'midi') {
        bytes = new Uint8Array(prepared.midiFileBytes);
      } else {
        bytes = await wavRenderer.render(
          prepared.midiFileBytes,
          signal,
          prepared.soundConfig,
        );
        if (signal?.aborted) {
          return unavailable('EXPORT_CANCELLED', 'Export was cancelled.');
        }
      }
    } catch (error: unknown) {
      if (
        signal?.aborted ||
        (error instanceof DOMException && error.name === 'AbortError')
      ) {
        return unavailable('EXPORT_CANCELLED', 'Export was cancelled.');
      }
      return unavailable(
        'WAV_RENDER_FAILED',
        format === 'wav'
          ? 'WAV rendering failed. The destination was left unchanged.'
          : 'MIDI export data could not be prepared.',
      );
    }

    const command: ExportFileWriteCommand = {
      type: 'export.writeFile',
      requestId: `export-${crypto.randomUUID()}`,
      projectId,
      currentRevision: prepared.currentRevision,
      format,
      path,
      bytes,
    };
    let result: ExportFileWriteResult;
    try {
      result = await files.writeCurrentExport(command);
    } catch {
      return unavailable(
        'EXPORT_WRITE_FAILED',
        'The export file could not be written.',
      );
    }
    if (!isExportFileWriteResult(result)) {
      return unavailable(
        'INVALID_EXPORT_WRITE_RESULT',
        'The desktop export writer returned invalid data.',
      );
    }
    if (!result.ok) return unavailable(result.code, result.userMessage);
    return asWriteOutcome(result, format, prepared.currentRevision);
  };

  return { exportCurrent };
};

export const createStudioWavRenderer = (): CurrentWavRenderer => ({
  async render(midi, signal, config) {
    signal?.throwIfAborted();
    const soundFont = await loadStudioSoundFont();
    signal?.throwIfAborted();
    const worker = new Worker(
      new URL('./studio-wav.worker.ts', import.meta.url),
      { type: 'module' },
    );
    const listeners = new AbortController();
    try {
      return await new Promise<Uint8Array>((resolve, reject) => {
        const fail = () => {
          reject(new Error('Studio WAV rendering failed'));
        };
        worker.onerror = fail;
        worker.onmessageerror = fail;
        worker.onmessage = ({
          data,
        }: MessageEvent<StudioMix | Uint8Array | null>) => {
          if (data instanceof Uint8Array) resolve(data);
          else if (data) {
            void renderEffectMix(data)
              .then(([left, right]) => {
                if (!signal?.aborted)
                  worker.postMessage({ frames: data.frames, left, right }, [
                    left.buffer,
                    right.buffer,
                  ]);
              })
              .catch(fail);
          } else fail();
        };
        signal?.addEventListener(
          'abort',
          () => {
            reject(new DOMException('Export cancelled', 'AbortError'));
          },
          { once: true, signal: listeners.signal },
        );
        worker.postMessage({ midi, soundFont, config });
      });
    } finally {
      listeners.abort();
      worker.terminate();
    }
  },
});
