import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ProjectId } from '@agent-music/contracts';
import { AtomicExportFileWriter } from './export-file-writer.js';
import {
  isExportFileWriteCommand,
  type DesktopExportFormat,
  type ExportFileWriteCommand,
} from '../shared/export-bridge.js';

const projectId = '00000000-0000-4000-8000-000000000601' as ProjectId;

const command = (
  path: string,
  format: Exclude<DesktopExportFormat, 'pdf'>,
  bytes = new Uint8Array([1, 2, 3]),
): ExportFileWriteCommand => ({
  type: 'export.writeFile',
  requestId: 'export-test',
  projectId,
  currentRevision: 'current-1',
  format,
  path,
  bytes,
});

describe('AtomicExportFileWriter', () => {
  it('writes a new export and atomically replaces an existing one', async () => {
    const root = await mkdtemp(join(tmpdir(), 'music-export-'));
    const path = join(root, 'song.mid');
    const writer = new AtomicExportFileWriter();

    await expect(writer.write(command(path, 'midi'))).resolves.toEqual({
      path,
      bytesWritten: 3,
    });
    await expect(readFile(path)).resolves.toEqual(Buffer.from([1, 2, 3]));

    await writer.write(command(path, 'midi', new Uint8Array([9, 8])));
    await expect(readFile(path)).resolves.toEqual(Buffer.from([9, 8]));
  });

  it('writes MusicXML and refuses ABC file paths and formats', async () => {
    const root = await mkdtemp(join(tmpdir(), 'music-xml-'));
    try {
      const writer = new AtomicExportFileWriter();
      const path = join(root, '终曲.musicxml');
      const score = '<score-partwise version="4.0"/>';
      const request = command(
        path,
        'musicxml',
        new TextEncoder().encode(score),
      );
      expect(isExportFileWriteCommand(request)).toBe(true);
      expect(isExportFileWriteCommand({ ...request, format: 'abc' })).toBe(
        false,
      );
      await writer.write(request);
      expect(await readFile(path, 'utf8')).toBe(score);
      const source = join(root, 'composition.abc');
      await writeFile(source, 'original');
      await expect(writer.write(command(source, 'musicxml'))).rejects.toThrow(
        'extension',
      );
      expect(await readFile(source, 'utf8')).toBe('original');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('prints only PDF requests and never accepts renderer-supplied PDF bytes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'music-pdf-'));
    try {
      const path = join(root, 'score.pdf');
      const request = {
        type: 'export.printScore',
        format: 'pdf',
        requestId: 'print',
        projectId,
        currentRevision: 'current-1',
        path,
      } as const;
      expect(isExportFileWriteCommand(request)).toBe(true);
      expect(
        isExportFileWriteCommand({
          ...request,
          type: 'export.writeFile',
          bytes: Uint8Array.of(1),
        }),
      ).toBe(false);
      const writer = new AtomicExportFileWriter(() =>
        Promise.resolve(Buffer.from('%PDF-1.7')),
      );
      await writer.write(request);
      expect(await readFile(path, 'utf8')).toBe('%PDF-1.7');
      await expect(
        new AtomicExportFileWriter(() =>
          Promise.reject(new Error('print failed')),
        ).write(request),
      ).rejects.toThrow('print failed');
      expect(await readFile(path, 'utf8')).toBe('%PDF-1.7');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('rejects a mismatched extension before touching the filesystem', async () => {
    const root = await mkdtemp(join(tmpdir(), 'music-export-'));
    const path = join(root, 'song.txt');
    const writer = new AtomicExportFileWriter();

    await expect(writer.write(command(path, 'wav'))).rejects.toThrow(
      'extension does not match',
    );
    await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

it('streams PCM in order, trims only the final tail and leaves old files intact until completion', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wave-stream-'));
  const path = join(root, 'song.wav');
  const writer = new AtomicExportFileWriter();
  const id = {
    path,
    requestId: 'wav',
    projectId,
    currentRevision: 'rev',
    format: 'wav',
  } as const;
  const first = {
    ...id,
    type: 'export.wavChunk',
    offset: 0,
    bytes: Uint8Array.of(1, 2, 3, 4),
  } as const;
  try {
    await writeFile(path, 'previous');
    for (const patch of [
      { offset: -1 },
      { offset: 0.3 },
      { bytes: new Uint8Array(5) },
      { bytes: new Uint8Array(1024 * 1024) },
      { format: 'midi' },
    ])
      expect(isExportFileWriteCommand({ ...first, ...patch })).toBe(false);
    await writer.write(first);
    expect(await readFile(path, 'utf8')).toBe('previous');
    await expect(
      writer.write({
        ...id,
        type: 'export.wavFinish',
        frames: 1,
        requestId: 'other',
      }),
    ).rejects.toThrow('Unknown WAV');
    await writer.write({
      ...first,
      offset: 1,
      bytes: Uint8Array.of(5, 6, 7, 8, 0, 0, 0, 0),
    });
    await expect(
      writer.write({ ...id, type: 'export.wavFinish', frames: 2 }),
    ).resolves.toEqual({ path, bytesWritten: 52 });
    const wav = await readFile(path);
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.readUInt32LE(4)).toBe(44);
    expect(wav.readUInt32LE(40)).toBe(8);
    expect([...wav.subarray(44)]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    await writer.write(first);
    await writer.write({ ...id, type: 'export.wavAbort' });
    await writer.write(first);
    await expect(writer.write({ ...first, offset: 2 })).rejects.toThrow(
      'offset',
    );
    await Promise.all([writer.write(first), writer.cancel()]);
    expect(await readdir(root)).toEqual(['song.wav']);
    expect(await readFile(path)).toEqual(wav);
  } finally {
    await writer.cancel();
    await rm(root, { recursive: true, force: true });
  }
});
