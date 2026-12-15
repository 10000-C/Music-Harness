import {
  WAV_FRAME_BYTES,
  WAV_CHUNK_FRAMES,
  MAX_WAV_FRAMES,
} from './wav-format.js';
import { isSoundConfig } from '@agent-music/contracts';
import type { PreparedCurrentExport, ProjectId } from '@agent-music/contracts';

const extensions = {
  pdf: ['.pdf'],
  musicxml: ['.musicxml'],
  midi: ['.mid', '.midi'],
  wav: ['.wav'],
} as const;
export type DesktopExportFormat = keyof typeof extensions;
export const isDesktopExportFormat = (
  value: unknown,
): value is DesktopExportFormat =>
  typeof value === 'string' && Object.hasOwn(extensions, value);

export type ExportPreparationResult =
  | Readonly<{ ok: true; result: PreparedCurrentExport }>
  | Readonly<{ ok: false; code: string; userMessage: string }>;

export interface ExportIdentity {
  readonly requestId: string;
  readonly projectId: ProjectId;
  readonly currentRevision: string;
  readonly path: string;
}
export type ExportFileWriteCommand = ExportIdentity &
  (
    | {
        readonly type: 'export.writeFile';
        readonly format: Exclude<DesktopExportFormat, 'pdf'>;
        readonly bytes: Uint8Array;
      }
    | {
        readonly type: 'export.wavChunk';
        readonly format: 'wav';
        readonly offset: number;
        readonly bytes: Uint8Array;
      }
    | {
        readonly type: 'export.wavFinish';
        readonly format: 'wav';
        readonly frames: number;
      }
    | { readonly type: 'export.printScore'; readonly format: 'pdf' }
    | { readonly type: 'export.wavAbort'; readonly format: 'wav' }
  );

export type ExportFileWriteResult =
  | Readonly<{ ok: true; path: string; bytesWritten: number }>
  | Readonly<{ ok: false; code: string; userMessage: string }>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

const isProjectId = (value: unknown): value is ProjectId =>
  typeof value === 'string' && UUID_PATTERN.test(value);

const isByteArray = (value: unknown): value is Uint8Array =>
  value instanceof Uint8Array;

export const isPreparedCurrentExport = (
  value: unknown,
): value is PreparedCurrentExport =>
  isRecord(value) &&
  isProjectId(value.projectId) &&
  isNonEmptyString(value.currentRevision) &&
  (value.musicXml === undefined || isNonEmptyString(value.musicXml)) &&
  (value.soundConfig === undefined || isSoundConfig(value.soundConfig)) &&
  isByteArray(value.midiFileBytes) &&
  value.midiFileBytes.byteLength > 0;

export const isExportPreparationResult = (
  value: unknown,
): value is ExportPreparationResult => {
  if (!isRecord(value) || typeof value.ok !== 'boolean') return false;
  if (value.ok) return isPreparedCurrentExport(value.result);
  return isNonEmptyString(value.code) && isNonEmptyString(value.userMessage);
};

export const isExportFileWriteCommand = (
  value: unknown,
): value is ExportFileWriteCommand => {
  if (
    !isRecord(value) ||
    !isNonEmptyString(value.requestId) ||
    !isProjectId(value.projectId) ||
    !isNonEmptyString(value.currentRevision) ||
    !isNonEmptyString(value.path)
  )
    return false;
  if (value.type === 'export.printScore')
    return value.format === 'pdf' && !('bytes' in value);
  if (value.type === 'export.writeFile')
    return (
      isDesktopExportFormat(value.format) &&
      value.format !== 'pdf' &&
      isByteArray(value.bytes) &&
      value.bytes.byteLength > 0
    );
  if (value.format !== 'wav') return false;
  if (value.type === 'export.wavAbort') return true;
  if (value.type === 'export.wavFinish')
    return (
      typeof value.frames === 'number' &&
      Number.isSafeInteger(value.frames) &&
      value.frames > 0 &&
      value.frames <= MAX_WAV_FRAMES
    );
  return (
    value.type === 'export.wavChunk' &&
    typeof value.offset === 'number' &&
    Number.isSafeInteger(value.offset) &&
    value.offset >= 0 &&
    isByteArray(value.bytes) &&
    value.bytes.length > 0 &&
    value.bytes.length % WAV_FRAME_BYTES === 0 &&
    value.bytes.length <= WAV_CHUNK_FRAMES * WAV_FRAME_BYTES &&
    value.offset + value.bytes.length / WAV_FRAME_BYTES <= MAX_WAV_FRAMES
  );
};

export const isExportFileWriteResult = (
  value: unknown,
): value is ExportFileWriteResult => {
  if (!isRecord(value) || typeof value.ok !== 'boolean') return false;
  if (value.ok) {
    return (
      isNonEmptyString(value.path) &&
      typeof value.bytesWritten === 'number' &&
      Number.isSafeInteger(value.bytesWritten) &&
      value.bytesWritten >= 0
    );
  }
  return isNonEmptyString(value.code) && isNonEmptyString(value.userMessage);
};

export const expectedExportExtension = (
  format: DesktopExportFormat,
): readonly string[] => extensions[format];

export const hasExpectedExportExtension = (
  path: string,
  format: DesktopExportFormat,
): boolean => {
  const normalized = path.trim().toLowerCase();
  return expectedExportExtension(format).some((extension) =>
    normalized.endsWith(extension),
  );
};
