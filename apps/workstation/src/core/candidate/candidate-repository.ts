import {
  type CandidateId,
  type SoundConfig,
  parseSoundConfig,
  serializeSoundConfig,
} from '@agent-music/contracts';
import { execFile } from 'node:child_process';
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  stat,
  unlink,
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import { randomUUID } from 'node:crypto';

const execFileAsync = promisify(execFile);
const SOUND_FILE = 'sound-config.json';
const authorityPaths = ['project.json', 'composition.abc', SOUND_FILE];
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface CandidateWorkspace {
  readonly candidateId: CandidateId;
  readonly branchName: string;
  readonly worktreePath: string;
  readonly baseRevision: string;
}

export interface CandidateAuthoritySnapshot {
  readonly projectManifestSource: string;
  readonly compositionSource: string;
  /** Absent only for legacy projects that have never saved a sound change. */
  readonly soundConfig?: SoundConfig;
}

export interface CandidateChangeSet {
  readonly compositionChanged: boolean;
  readonly projectJsonChangedFromBase: boolean;
  readonly unexpectedPaths: readonly string[];
}

export interface CandidateRepository {
  create(
    projectPath: string,
    candidateId: CandidateId,
    baseRevision: string,
  ): Promise<CandidateWorkspace>;
  readAuthority(
    workspace: CandidateWorkspace,
  ): Promise<CandidateAuthoritySnapshot>;
  readCheckpoint(
    workspace: CandidateWorkspace,
    revision: string,
  ): Promise<CandidateAuthoritySnapshot>;
  writeComposition(
    workspace: CandidateWorkspace,
    compositionSource: string,
  ): Promise<void>;
  writeSoundConfig(
    workspace: CandidateWorkspace,
    config: SoundConfig,
  ): Promise<void>;
  inspectChanges(workspace: CandidateWorkspace): Promise<CandidateChangeSet>;
  createCheckpoint(
    workspace: CandidateWorkspace,
    message: string,
  ): Promise<string>;
  resetTo(workspace: CandidateWorkspace, revision: string): Promise<void>;
  commitCompositionToCurrent(
    projectPath: string,
    workspace: CandidateWorkspace,
    message: string,
    signal?: AbortSignal,
    reviewedRevision?: string,
  ): Promise<string>;
  remove(workspace: CandidateWorkspace): Promise<void>;
  listCandidateResourceIds(
    projectPath: string,
  ): Promise<readonly CandidateId[]>;
}

export class CandidateRepositoryError extends Error {
  public constructor(readonly operation: string) {
    super(`Candidate repository operation failed: ${operation}`);
    this.name = 'CandidateRepositoryError';
  }
}

const projectPathFromWorkspace = (workspace: CandidateWorkspace): string =>
  dirname(dirname(dirname(workspace.worktreePath)));

const isMissing = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && error.code === 'ENOENT';

const exists = async (path: string): Promise<boolean> => {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (isMissing(error)) {
      return false;
    }
    throw error;
  }
};

const fileState = async (
  path: string,
): Promise<'file' | 'missing' | 'unsafe'> => {
  try {
    return (await lstat(path)).isFile() ? 'file' : 'unsafe';
  } catch (error) {
    if (isMissing(error)) return 'missing';
    throw error;
  }
};

const readRegularFile = async (path: string): Promise<string> => {
  if ((await fileState(path)) !== 'file')
    throw new Error('Expected a regular file');
  return readFile(path, 'utf8');
};

const assertNotAborted = (signal: AbortSignal | undefined): void => {
  if (signal?.aborted === true) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new Error('Candidate repository operation aborted');
  }
};

const atomicWrite = async (path: string, source: string): Promise<void> => {
  const temporaryPath = join(
    dirname(path),
    `.${basename(path)}.${randomUUID()}.tmp`,
  );
  const handle = await open(temporaryPath, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(source, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporaryPath, path);
  } catch (error) {
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
};

export class CandidateGitRepository implements CandidateRepository {
  public async create(
    projectPath: string,
    candidateId: CandidateId,
    baseRevision: string,
  ): Promise<CandidateWorkspace> {
    const branchName = `candidate/${candidateId}`;
    const worktreePath = join(
      projectPath,
      '.agent-music',
      'worktrees',
      candidateId,
    );

    try {
      await mkdir(dirname(worktreePath), { recursive: true });
      await this.runGit(projectPath, [
        'worktree',
        'add',
        '-b',
        branchName,
        worktreePath,
        baseRevision,
      ]);
      return { candidateId, branchName, worktreePath, baseRevision };
    } catch {
      throw new CandidateRepositoryError('create');
    }
  }

  public async readAuthority(
    workspace: CandidateWorkspace,
  ): Promise<CandidateAuthoritySnapshot> {
    try {
      const [projectManifestSource, compositionSource, soundConfig] =
        await Promise.all([
          readRegularFile(join(workspace.worktreePath, 'project.json')),
          readRegularFile(join(workspace.worktreePath, 'composition.abc')),
          this.readWorkspaceSound(workspace),
        ]);
      return {
        projectManifestSource,
        compositionSource,
        ...(soundConfig && { soundConfig }),
      };
    } catch {
      throw new CandidateRepositoryError('readAuthority');
    }
  }

  public async readCheckpoint(
    workspace: CandidateWorkspace,
    revision: string,
  ): Promise<CandidateAuthoritySnapshot> {
    try {
      const { worktreePath } = workspace;
      const blobs = await this.authorityBlobs(worktreePath, revision);
      const show = async (file: string) => {
        const id = blobs.get(file);
        if (!id) throw new Error(`Missing ${file} in checkpoint`);
        return this.runGit(worktreePath, ['show', id]);
      };
      const [projectManifestSource, compositionSource, config] =
        await Promise.all([
          show('project.json'),
          show('composition.abc'),
          blobs.has(SOUND_FILE) ? show(SOUND_FILE) : undefined,
        ]);
      return {
        projectManifestSource,
        compositionSource,
        ...(config !== undefined && { soundConfig: parseSoundConfig(config) }),
      };
    } catch {
      throw new CandidateRepositoryError('readCheckpoint');
    }
  }

  public async writeSoundConfig(
    workspace: CandidateWorkspace,
    config: SoundConfig,
  ): Promise<void> {
    try {
      const source = serializeSoundConfig(config);
      parseSoundConfig(source);
      await this.readWorkspaceSound(workspace);
      await atomicWrite(join(workspace.worktreePath, SOUND_FILE), source);
    } catch {
      throw new CandidateRepositoryError('writeSoundConfig');
    }
  }

  public async writeComposition(
    workspace: CandidateWorkspace,
    compositionSource: string,
  ): Promise<void> {
    try {
      await atomicWrite(
        join(workspace.worktreePath, 'composition.abc'),
        compositionSource,
      );
    } catch {
      throw new CandidateRepositoryError('writeComposition');
    }
  }

  public async inspectChanges(
    workspace: CandidateWorkspace,
  ): Promise<CandidateChangeSet> {
    try {
      const [trackedOutput, untrackedOutput, soundState] = await Promise.all([
        this.runGit(workspace.worktreePath, [
          'diff',
          '--name-only',
          '-z',
          '--no-renames',
          workspace.baseRevision,
          '--',
        ]),
        this.runGit(workspace.worktreePath, [
          'ls-files',
          '--others',
          '--exclude-standard',
          '-z',
        ]),
        this.workspaceSoundState(workspace),
      ]);
      const tracked = this.parseNullPaths(trackedOutput);
      const untracked = this.parseNullPaths(untrackedOutput);
      const changed = new Set([...tracked, ...untracked]);
      const unexpectedPaths = [...changed].filter(
        (path) => !authorityPaths.includes(path),
      );
      if (soundState === 'unsafe') unexpectedPaths.push(SOUND_FILE);
      unexpectedPaths.sort();

      return {
        compositionChanged: changed.has('composition.abc'),
        projectJsonChangedFromBase: changed.has('project.json'),
        unexpectedPaths,
      };
    } catch {
      throw new CandidateRepositoryError('inspectChanges');
    }
  }

  public async createCheckpoint(
    workspace: CandidateWorkspace,
    message: string,
  ): Promise<string> {
    try {
      const { soundConfig } = await this.readAuthority(workspace);
      const files = ['composition.abc', ...(soundConfig ? [SOUND_FILE] : [])];
      await this.runGit(workspace.worktreePath, [
        'add',
        '--force',
        '--',
        ...files,
      ]);
      await this.runGit(workspace.worktreePath, [
        'commit',
        '--allow-empty',
        '--only',
        '-m',
        message,
        '--',
        ...files,
      ]);
      return (
        await this.runGit(workspace.worktreePath, ['rev-parse', 'HEAD'])
      ).trim();
    } catch {
      throw new CandidateRepositoryError('createCheckpoint');
    }
  }

  public async resetTo(
    workspace: CandidateWorkspace,
    revision: string,
  ): Promise<void> {
    try {
      await this.runGit(workspace.worktreePath, ['reset', '--hard', revision]);
      await this.runGit(workspace.worktreePath, ['clean', '-fd']);
      await this.runGit(workspace.worktreePath, [
        'clean',
        '-fdx',
        '--',
        SOUND_FILE,
      ]);
    } catch {
      throw new CandidateRepositoryError('resetTo');
    }
  }

  public async commitCompositionToCurrent(
    projectPath: string,
    workspace: CandidateWorkspace,
    message: string,
    signal?: AbortSignal,
    reviewedRevision?: string,
  ): Promise<string> {
    try {
      assertNotAborted(signal);
      const currentBranch = (
        await this.runGit(
          projectPath,
          ['symbolic-ref', '--quiet', '--short', 'HEAD'],
          signal,
        )
      ).trim();
      if (currentBranch !== 'main') {
        throw new CandidateRepositoryError('commitCompositionToCurrent');
      }
    } catch {
      throw new CandidateRepositoryError('commitCompositionToCurrent');
    }

    const soundPath = join(projectPath, SOUND_FILE);
    const compositionPath = join(projectPath, 'composition.abc');
    let originalComposition: string | undefined;
    let originalSound: string | undefined;
    let wroteSound = false;
    let staged = false;
    try {
      const originalMainRevision = (
        await this.runGit(projectPath, ['rev-parse', 'main'])
      ).trim();
      if (originalMainRevision !== workspace.baseRevision) {
        throw new CandidateRepositoryError('commitCompositionToCurrent');
      }
      const [checkpoint, mainBlobs, working] = await Promise.all([
        this.runGit(workspace.worktreePath, ['rev-parse', 'HEAD']),
        this.authorityBlobs(projectPath, originalMainRevision),
        this.readAuthority(workspace),
      ]);
      if (
        reviewedRevision !== undefined &&
        checkpoint.trim() !== reviewedRevision
      )
        throw new CandidateRepositoryError('commitCompositionToCurrent');
      // Ready candidates use one immutable checkpoint for both files. Direct
      // repository callers can still accept before the first checkpoint.
      const source =
        checkpoint.trim() === workspace.baseRevision
          ? working
          : await this.readCheckpoint(workspace, checkpoint.trim());
      let previousSound: SoundConfig | undefined;
      if (mainBlobs.has(SOUND_FILE)) {
        if (!source.soundConfig)
          throw new Error('Missing candidate sound config');
        originalSound = await readRegularFile(soundPath);
        previousSound = parseSoundConfig(originalSound);
      } else if ((await fileState(soundPath)) !== 'missing') {
        throw new Error('Untracked Current sound config');
      }
      const files = [
        'composition.abc',
        ...(source.soundConfig ? [SOUND_FILE] : []),
      ];
      const previous = await readRegularFile(compositionPath);
      assertNotAborted(signal);
      if (previous !== source.compositionSource) {
        await atomicWrite(compositionPath, source.compositionSource);
        originalComposition = previous;
        assertNotAborted(signal);
      }
      if (
        source.soundConfig &&
        !isDeepStrictEqual(previousSound, source.soundConfig)
      ) {
        await atomicWrite(soundPath, serializeSoundConfig(source.soundConfig));
        wroteSound = true;
        assertNotAborted(signal);
      }
      await this.runGit(projectPath, ['add', '--force', '--', ...files]);
      staged = true;
      assertNotAborted(signal);

      try {
        await this.runGit(
          projectPath,
          ['commit', '--allow-empty', '--only', '-m', message, '--', ...files],
          signal,
        );
      } catch (error) {
        const currentRevision = (
          await this.runGit(projectPath, ['rev-parse', 'main'])
        ).trim();
        if (currentRevision !== originalMainRevision) {
          return currentRevision;
        }
        throw error;
      }

      const currentRevision = (
        await this.runGit(projectPath, ['rev-parse', 'main'])
      ).trim();
      if (currentRevision === originalMainRevision) {
        throw new CandidateRepositoryError('commitCompositionToCurrent');
      }
      return currentRevision;
    } catch {
      // An index lock can prevent even staging the new config. Restore the
      // worktree independently, including absence on a legacy main.
      const rollback: Promise<unknown>[] = [];
      if (staged) {
        rollback.push(
          this.runGit(projectPath, [
            'reset',
            '--quiet',
            workspace.baseRevision,
            '--',
            'composition.abc',
            SOUND_FILE,
          ]),
        );
      }
      if (originalComposition !== undefined) {
        rollback.push(atomicWrite(compositionPath, originalComposition));
      }
      if (wroteSound) {
        rollback.push(
          originalSound === undefined
            ? unlink(soundPath)
            : atomicWrite(soundPath, originalSound),
        );
      }
      await Promise.allSettled(rollback);
      throw new CandidateRepositoryError('commitCompositionToCurrent');
    }
  }

  public async remove(workspace: CandidateWorkspace): Promise<void> {
    const projectPath = projectPathFromWorkspace(workspace);
    try {
      if (await exists(workspace.worktreePath)) {
        await this.runGit(projectPath, [
          'worktree',
          'remove',
          '--force',
          workspace.worktreePath,
        ]);
      } else {
        await this.runGit(projectPath, ['worktree', 'prune']);
      }

      const branchExists = (
        await this.runGit(projectPath, [
          'branch',
          '--list',
          '--format=%(refname:short)',
          workspace.branchName,
        ])
      ).trim();
      if (branchExists !== '') {
        await this.runGit(projectPath, ['branch', '-D', workspace.branchName]);
      }
    } catch {
      throw new CandidateRepositoryError('remove');
    }
  }

  public async listCandidateResourceIds(
    projectPath: string,
  ): Promise<readonly CandidateId[]> {
    try {
      const branchOutput = await this.runGit(projectPath, [
        'for-each-ref',
        '--format=%(refname:short)',
        'refs/heads/candidate/',
      ]);
      const ids = new Set<string>();
      for (const line of branchOutput.split(/\r?\n/u)) {
        if (line.startsWith('candidate/')) {
          const id = line.slice('candidate/'.length);
          if (UUID_PATTERN.test(id)) {
            ids.add(id);
          }
        }
      }

      const worktreeRoot = join(projectPath, '.agent-music', 'worktrees');
      try {
        const entries = await readdir(worktreeRoot, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isDirectory() && UUID_PATTERN.test(entry.name)) {
            ids.add(entry.name);
          }
        }
      } catch (error) {
        if (!isMissing(error)) {
          throw error;
        }
      }

      return [...ids].sort() as CandidateId[];
    } catch {
      throw new CandidateRepositoryError('listCandidateResourceIds');
    }
  }

  private async authorityBlobs(
    repositoryPath: string,
    revision: string,
  ): Promise<Map<string, string>> {
    if (revision.startsWith('-'))
      throw new Error('Invalid checkpoint revision');
    const tree = await this.runGit(repositoryPath, [
      'ls-tree',
      '-z',
      revision,
      '--',
      ...authorityPaths,
    ]);
    const blobs = new Map<string, string>();
    for (const entry of this.parseNullPaths(tree)) {
      // Only regular files: never interpret a symlink target as file contents.
      const match = /^100(?:644|755) blob ([0-9a-f]+)\t(.+)$/u.exec(entry);
      if (!match?.[1] || !match[2])
        throw new Error('Invalid authority file mode');
      blobs.set(match[2], match[1]);
    }
    return blobs;
  }

  private async workspaceSoundState(
    workspace: CandidateWorkspace,
  ): Promise<'file' | 'missing' | 'unsafe'> {
    const { worktreePath, baseRevision } = workspace;
    const state = await fileState(join(worktreePath, SOUND_FILE));
    if (state !== 'missing') return state;
    // A legacy base can gain sound at an earlier checkpoint of this candidate.
    const [base, head] = await Promise.all([
      this.authorityBlobs(worktreePath, baseRevision),
      this.authorityBlobs(worktreePath, 'HEAD'),
    ]);
    return base.has(SOUND_FILE) || head.has(SOUND_FILE) ? 'unsafe' : 'missing';
  }

  private async readWorkspaceSound(
    workspace: CandidateWorkspace,
  ): Promise<SoundConfig | undefined> {
    const state = await this.workspaceSoundState(workspace);
    if (state === 'missing') return undefined;
    if (state === 'unsafe') throw new Error('Unsafe or deleted sound config');
    return parseSoundConfig(
      await readFile(join(workspace.worktreePath, SOUND_FILE), 'utf8'),
    );
  }

  private async runGit(
    repositoryPath: string,
    args: readonly string[],
    signal?: AbortSignal,
  ): Promise<string> {
    const result = await execFileAsync('git', ['-C', repositoryPath, ...args], {
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 2 * 1024 * 1024,
      ...(signal === undefined ? {} : { signal }),
    });
    return result.stdout;
  }

  private parseNullPaths(output: string): string[] {
    return output.split('\0').filter((path) => path.length > 0);
  }
}
