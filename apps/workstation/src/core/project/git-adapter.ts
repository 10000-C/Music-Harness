import { execFile } from 'node:child_process';
import {
  mkdtemp,
  rm,
  rmdir,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { ProjectError } from './project-error.js';

const execFileAsync = promisify(execFile);
const REQUIRED_FILES = ['project.json', 'composition.abc'] as const;
const SOUND_FILE = 'sound-config.json';
export const AUTHORITY_FILES = [...REQUIRED_FILES, SOUND_FILE] as const;
export type AuthorityFile = (typeof AUTHORITY_FILES)[number];

export class GitAdapter {
  async init(repositoryPath: string): Promise<void> {
    await this.run(repositoryPath, ['init', '-b', 'main']);
    await writeFile(
      join(repositoryPath, '.git', 'info', 'exclude'),
      '.agent-music/\nexports/\n',
      'utf8',
    );
    await this.run(repositoryPath, [
      'config',
      'user.name',
      'Agent Music Workstation',
    ]);
    await this.run(repositoryPath, [
      'config',
      'user.email',
      'agent-music@localhost',
    ]);
    await this.run(repositoryPath, ['config', 'core.longpaths', 'true']);
    await this.configureRepository(repositoryPath);
  }

  async configureRepository(repositoryPath: string): Promise<void> {
    await this.run(repositoryPath, ['config', 'core.autocrlf', 'false']);
    await this.run(repositoryPath, ['config', 'core.eol', 'lf']);
  }

  async commitAuthorityFiles(
    repositoryPath: string,
    message: string,
  ): Promise<void> {
    const sound = await this.run(repositoryPath, [
      'ls-files',
      '--cached',
      '--others',
      '--',
      SOUND_FILE,
    ]);
    const files =
      sound.trim() === SOUND_FILE ? AUTHORITY_FILES : REQUIRED_FILES;
    await this.run(repositoryPath, ['add', '--', ...files]);
    await this.run(repositoryPath, ['commit', '-m', message]);
  }

  async statusPorcelain(repositoryPath: string): Promise<string> {
    return (await this.run(repositoryPath, ['status', '--porcelain'])).trim();
  }

  async mainRevision(repositoryPath: string): Promise<string> {
    return (await this.run(repositoryPath, ['rev-parse', 'main'])).trim();
  }

  async readMainFile(
    repositoryPath: string,
    relativePath: AuthorityFile,
    revision = 'main',
  ): Promise<string> {
    return this.run(repositoryPath, ['show', `${revision}:${relativePath}`]);
  }

  async readSoundConfigSource(
    repositoryPath: string,
    revision: string,
  ): Promise<string | undefined> {
    if (!(await this.hasSoundConfig(repositoryPath, revision)))
      return undefined;
    return this.readMainFile(repositoryPath, SOUND_FILE, revision);
  }

  private async hasSoundConfig(
    repositoryPath: string,
    revision: string,
  ): Promise<boolean> {
    const entry = await this.run(repositoryPath, [
      'ls-tree',
      '--name-only',
      revision,
      '--',
      SOUND_FILE,
    ]);
    return entry !== '';
  }

  async restoreAuthorityFiles(repositoryPath: string): Promise<void> {
    const revision = await this.mainRevision(repositoryPath);
    const hasSound = await this.hasSoundConfig(repositoryPath, revision);
    const files = hasSound ? AUTHORITY_FILES : REQUIRED_FILES;
    await this.run(repositoryPath, [
      'restore',
      '--source',
      revision,
      '--staged',
      '--worktree',
      '--',
      ...files,
    ]);
    if (!hasSound) {
      // A failed first sound edit can leave a staged or untracked file on legacy main.
      await this.run(repositoryPath, [
        'reset',
        '--quiet',
        revision,
        '--',
        SOUND_FILE,
      ]);
      await rm(join(repositoryPath, SOUND_FILE), { force: true });
    }
  }

  async revisionCount(repositoryPath: string): Promise<number> {
    const output = await this.run(repositoryPath, [
      'rev-list',
      '--count',
      'main',
    ]);
    return Number.parseInt(output.trim(), 10);
  }

  private async run(
    repositoryPath: string,
    arguments_: readonly string[],
  ): Promise<string> {
    const execute = async (directory: string) => {
      const result = await execFileAsync(
        'git',
        ['-C', directory, ...arguments_],
        { encoding: 'utf8', windowsHide: true },
      );
      return result.stdout;
    };
    try {
      if (process.platform !== 'win32' || repositoryPath.length < 240)
        return await execute(repositoryPath);
      // Git for Windows changes directory before it can read the repository's core.longpaths setting.
      const temporary = await mkdtemp(join(tmpdir(), 'lie-git-'));
      const alias = join(temporary, 'project');
      try {
        await symlink(repositoryPath, alias, 'junction');
        try {
          return await execute(alias);
        } finally {
          await unlink(alias);
        }
      } finally {
        await rmdir(temporary);
      }
    } catch {
      throw new ProjectError(
        'GIT_OPERATION_FAILED',
        `Git operation failed: git ${arguments_.join(' ')}`,
      );
    }
  }
}
