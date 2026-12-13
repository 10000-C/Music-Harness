import { randomUUID } from 'node:crypto';
import {
  access,
  rename,
  rm,
  writeFile,
  open,
  type FileHandle,
} from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import {
  wavHeader,
  WAV_FRAME_BYTES,
  WAV_HEADER_BYTES,
} from '../shared/wav-format.js';
import type {
  ExportFileWriteCommand,
  ExportIdentity,
} from '../shared/export-bridge.js';
import { hasExpectedExportExtension } from '../shared/export-bridge.js';

export interface ExportFileWriter {
  write(command: ExportFileWriteCommand): Promise<{
    readonly path: string;
    readonly bytesWritten: number;
  }>;
}

const targetExists = async (path: string): Promise<boolean> => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};

/**
 * Writes user-selected export files without exposing filesystem access to the
 * Renderer. A temporary sibling plus backup/restore keeps an existing export
 * intact when the replacement fails halfway through.
 */
export class AtomicExportFileWriter implements ExportFileWriter {
  private active:
    | {
        identity: ExportIdentity;
        temp: string;
        handle: FileHandle;
        frames: number;
      }
    | undefined;
  private pending = Promise.resolve();

  // A renderer close or cancellation can race an outstanding write.
  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pending.then(operation);
    this.pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  public cancel() {
    return this.serialize(() => this.cleanup());
  }
  private async cleanup() {
    const stream = this.active;
    if (!stream) return;
    this.active = undefined;
    try {
      await stream.handle.close();
    } finally {
      await rm(stream.temp, { force: true });
    }
  }

  public write(command: ExportFileWriteCommand) {
    return this.serialize(() => this.writeNext(command));
  }
  private async writeNext(
    command: ExportFileWriteCommand,
  ): Promise<{ readonly path: string; readonly bytesWritten: number }> {
    const targetPath = resolve(command.path);
    if (!hasExpectedExportExtension(targetPath, command.format)) {
      throw new Error(
        'Export path extension does not match the requested format.',
      );
    }

    if (
      command.format === 'abc' &&
      basename(targetPath).toLowerCase() === 'composition.abc' &&
      (await targetExists(join(dirname(targetPath), 'project.json')))
    ) {
      throw new Error(
        'Choose a separate file instead of overwriting the project score.',
      );
    }

    if (command.type !== 'export.writeFile') {
      if (
        command.type === 'export.wavChunk' &&
        command.offset === 0 &&
        !this.active
      ) {
        const temp = `${targetPath}.${randomUUID()}.tmp`;
        const handle = await open(temp, 'wx');
        const { requestId, projectId, currentRevision, path } = command;
        this.active = {
          identity: { requestId, projectId, currentRevision, path },
          temp,
          handle,
          frames: 0,
        };
      }
      const stream = this.active;
      if (
        stream?.identity.requestId !== command.requestId ||
        stream.identity.path !== command.path ||
        stream.identity.projectId !== command.projectId ||
        stream.identity.currentRevision !== command.currentRevision
      )
        throw new Error('Unknown WAV export.');
      try {
        if (command.type === 'export.wavAbort') {
          await this.cleanup();
          return { path: targetPath, bytesWritten: 0 };
        }
        if (command.type === 'export.wavChunk') {
          if (command.offset !== stream.frames)
            throw new Error('Unexpected WAV offset.');
          if (stream.frames === 0) await stream.handle.writeFile(wavHeader(0));
          await stream.handle.writeFile(command.bytes);
          stream.frames += command.bytes.length / WAV_FRAME_BYTES;
          return { path: targetPath, bytesWritten: command.bytes.length };
        }
        if (command.frames > stream.frames)
          throw new Error('Incomplete WAV export.');
        const bytesWritten =
          WAV_HEADER_BYTES + command.frames * WAV_FRAME_BYTES;
        await stream.handle.truncate(bytesWritten);
        const header = wavHeader(command.frames);
        const result = await stream.handle.write(header, 0, header.length, 0);
        if (result.bytesWritten !== header.length)
          throw new Error('Incomplete WAV header.');
        await stream.handle.close();
        await rename(stream.temp, targetPath);
        this.active = undefined;
        return { path: targetPath, bytesWritten };
      } catch (error) {
        await this.cleanup();
        throw error;
      }
    }

    const temporaryPath = `${targetPath}.${randomUUID()}.tmp`;
    const backupPath = `${targetPath}.${randomUUID()}.bak`;
    let movedExisting = false;

    try {
      await writeFile(temporaryPath, command.bytes, { flag: 'wx' });
      if (await targetExists(targetPath)) {
        await rename(targetPath, backupPath);
        movedExisting = true;
      }
      try {
        await rename(temporaryPath, targetPath);
      } catch (error) {
        if (movedExisting) {
          await rename(backupPath, targetPath).catch(() => undefined);
          movedExisting = false;
        }
        throw error;
      }
      if (movedExisting) {
        await rm(backupPath, { force: true });
      }
      return { path: targetPath, bytesWritten: command.bytes.byteLength };
    } finally {
      await rm(temporaryPath, { force: true });
      if (movedExisting) {
        await rm(backupPath, { force: true });
      }
    }
  }
}
