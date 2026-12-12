import {
  type CandidateId,
  DEFAULT_SOUND_CONFIG,
  patchTrackSound,
  serializeSoundConfig,
} from '@agent-music/contracts';
import { execFile } from 'node:child_process';
import { chmod, readFile, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ProjectFoundation } from '../project/project-foundation.js';
import {
  createTemporaryDirectory,
  removeTemporaryDirectory,
} from '../project/test-support.js';
import { CandidateGitRepository } from './candidate-repository.js';

const execFileAsync = promisify(execFile);
const candidateId = '00000000-0000-4000-8000-000000000031' as CandidateId;

const git = async (
  repositoryPath: string,
  ...args: string[]
): Promise<string> =>
  (
    await execFileAsync('git', ['-C', repositoryPath, ...args], {
      encoding: 'utf8',
      windowsHide: true,
    })
  ).stdout.trim();

let parent: string;
let projectPath: string;
let foundation: ProjectFoundation;
let repository: CandidateGitRepository;

beforeEach(async () => {
  parent = await createTemporaryDirectory('a3-repository-');
  projectPath = join(parent, '音乐 project');
  foundation = new ProjectFoundation();
  repository = new CandidateGitRepository();
});

afterEach(async () => {
  await foundation.closeProject();
  await removeTemporaryDirectory(parent);
});

const nylon = patchTrackSound(DEFAULT_SOUND_CONFIG, 'track.guitar', {
  presetId: 'nylon-guitar',
  volume: 80,
});

const createSoundWorkspace = async (format: 'legacy' | 'current') => {
  await foundation.createProject(projectPath);
  if (format === 'legacy') {
    await git(projectPath, 'rm', '--ignore-unmatch', '--', 'sound-config.json');
  } else {
    await writeFile(
      join(projectPath, 'sound-config.json'),
      serializeSoundConfig(DEFAULT_SOUND_CONFIG),
    );
    await git(projectPath, 'add', '--', 'sound-config.json');
  }
  await git(
    projectPath,
    'commit',
    '--allow-empty',
    '-m',
    `Prepare ${format} project`,
  );
  return repository.create(
    projectPath,
    candidateId,
    await git(projectPath, 'rev-parse', 'main'),
  );
};

const gitSuite = { concurrent: false, timeout: 30_000 };
describe('CandidateGitRepository', gitSuite, () => {
  it('keeps Candidate authority LF-canonical after reopening a repository configured with autocrlf=true', async () => {
    const current = await foundation.createProject(projectPath);
    await foundation.closeProject();
    await git(projectPath, 'config', 'core.autocrlf', 'true');

    await foundation.openProject(projectPath);
    const workspace = await repository.create(
      projectPath,
      candidateId,
      current.currentRevision,
    );
    const authority = await repository.readAuthority(workspace);

    expect(authority.compositionSource).not.toContain('\r\n');
    expect(await git(projectPath, 'config', '--get', 'core.autocrlf')).toBe(
      'false',
    );
  });
  it('creates one linked worktree from the requested Current revision', async () => {
    const current = await foundation.createProject(projectPath);
    const currentSnapshot = await foundation.readCleanCurrent();

    const workspace = await repository.create(
      projectPath,
      candidateId,
      current.currentRevision,
    );

    expect(workspace.branchName).toBe(`candidate/${candidateId}`);
    expect(workspace.worktreePath).toBe(
      join(projectPath, '.agent-music', 'worktrees', candidateId),
    );
    expect(workspace.baseRevision).toBe(current.currentRevision);
    expect(await git(projectPath, 'status', '--porcelain')).toBe('');

    const authority = await repository.readAuthority(workspace);
    expect(authority.compositionSource).toBe(currentSnapshot.compositionSource);
    expect(authority.projectManifestSource).toBe(
      await readFile(join(projectPath, 'project.json'), 'utf8'),
    );
  });

  it('inspects effective Candidate changes against the immutable base revision', async () => {
    const current = await foundation.createProject(projectPath);
    const workspace = await repository.create(
      projectPath,
      candidateId,
      current.currentRevision,
    );

    await repository.writeComposition(
      workspace,
      `${(await repository.readAuthority(workspace)).compositionSource}\n`,
    );
    expect(await repository.inspectChanges(workspace)).toEqual({
      compositionChanged: true,
      projectJsonChangedFromBase: false,
      unexpectedPaths: [],
    });

    await writeFile(
      join(workspace.worktreePath, 'project.json'),
      '{"changed":true}\n',
    );
    await git(workspace.worktreePath, 'add', '--', 'project.json');
    await git(
      workspace.worktreePath,
      'commit',
      '-m',
      'committed manifest change',
    );
    await writeFile(join(workspace.worktreePath, 'rogue.txt'), 'rogue');

    expect(await repository.inspectChanges(workspace)).toEqual({
      compositionChanged: true,
      projectJsonChangedFromBase: true,
      unexpectedPaths: ['rogue.txt'],
    });
  });

  it('creates a unique allow-empty checkpoint and resets the Candidate to it', async () => {
    const current = await foundation.createProject(projectPath);
    const initial = await foundation.readCleanCurrent();
    const workspace = await repository.create(
      projectPath,
      candidateId,
      current.currentRevision,
    );

    const firstCheckpoint = await repository.createCheckpoint(workspace, 'P1');
    const secondCheckpoint = await repository.createCheckpoint(workspace, 'P2');
    expect(firstCheckpoint).not.toBe(current.currentRevision);
    expect(secondCheckpoint).not.toBe(firstCheckpoint);

    await repository.writeComposition(
      workspace,
      'temporary candidate change\n',
    );
    await repository.resetTo(workspace, secondCheckpoint);
    expect((await repository.readAuthority(workspace)).compositionSource).toBe(
      initial.compositionSource,
    );
  });

  it('removes unauthorized untracked paths when resetting to a checkpoint', async () => {
    const current = await foundation.createProject(projectPath);
    const workspace = await repository.create(
      projectPath,
      candidateId,
      current.currentRevision,
    );
    const checkpoint = await repository.createCheckpoint(workspace, 'P1');
    await writeFile(join(workspace.worktreePath, 'rogue.txt'), 'rogue');

    await repository.resetTo(workspace, checkpoint);

    expect(await git(workspace.worktreePath, 'status', '--porcelain')).toBe('');
  });

  it('rejects a moved Candidate HEAD instead of accepting an older sound than the one reviewed', async () => {
    const workspace = await createSoundWorkspace('current');
    const first = await repository.createCheckpoint(workspace, 'arrangement');
    await repository.writeSoundConfig(workspace, nylon);
    const reviewed = await repository.createCheckpoint(workspace, 'sound');
    await git(workspace.worktreePath, 'reset', '--soft', first);
    await expect(
      repository.commitCompositionToCurrent(
        projectPath,
        workspace,
        'Accept',
        undefined,
        reviewed,
      ),
    ).rejects.toThrow();
    expect(await git(projectPath, 'rev-parse', 'main')).toBe(
      workspace.baseRevision,
    );
  }, 30000);

  it('distinguishes a legacy base from a sound checkpoint and restores either version', async () => {
    const workspace = await createSoundWorkspace('legacy');
    const original = await repository.readCheckpoint(
      workspace,
      workspace.baseRevision,
    );
    expect(original).not.toHaveProperty('soundConfig');
    expect(await repository.readAuthority(workspace)).toEqual(original);
    await repository.writeSoundConfig(workspace, nylon);
    expect(await repository.inspectChanges(workspace)).toEqual({
      compositionChanged: false,
      projectJsonChangedFromBase: false,
      unexpectedPaths: [],
    });
    const checkpoint = await repository.createCheckpoint(
      workspace,
      'Nylon only',
    );
    await repository.writeSoundConfig(workspace, DEFAULT_SOUND_CONFIG);
    await repository.writeComposition(workspace, 'uncommitted ABC');
    const expected = { ...original, soundConfig: nylon };
    expect(await repository.readCheckpoint(workspace, checkpoint)).toEqual(
      expected,
    );
    expect(
      await repository.readCheckpoint(workspace, workspace.baseRevision),
    ).toEqual(original);
    await repository.resetTo(workspace, checkpoint);
    expect(await repository.readAuthority(workspace)).toEqual(expected);
    await unlink(join(workspace.worktreePath, 'sound-config.json'));
    expect(
      (await repository.inspectChanges(workspace)).unexpectedPaths,
    ).toEqual(['sound-config.json']);
    await expect(repository.readAuthority(workspace)).rejects.toMatchObject({
      operation: 'readAuthority',
    });
    await repository.resetTo(workspace, workspace.baseRevision);
    await repository.writeSoundConfig(workspace, nylon);
    await repository.resetTo(workspace, workspace.baseRevision);
    expect(await repository.readAuthority(workspace)).toEqual(original);
    expect(await git(projectPath, 'status', '--porcelain')).toBe('');
    await expect(
      readFile(join(projectPath, 'sound-config.json')),
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('does not materialize sound in an ABC-only legacy acceptance', async () => {
    const workspace = await createSoundWorkspace('legacy');
    const abc =
      (await repository.readAuthority(workspace)).compositionSource +
      '% change\n';
    await repository.writeComposition(workspace, abc);
    await repository.createCheckpoint(workspace, 'ABC only');
    await repository.commitCompositionToCurrent(
      projectPath,
      workspace,
      'Accept ABC',
    );
    expect(await readFile(join(projectPath, 'composition.abc'), 'utf8')).toBe(
      abc,
    );
    expect(
      await git(projectPath, 'ls-tree', 'main', '--', 'sound-config.json'),
    ).toBe('');
    expect(await git(projectPath, 'status', '--porcelain')).toBe('');
  });

  it.each(['legacy', 'current'] as const)(
    'rolls back a failed mixed commit on %s main and retries from the checkpoint',
    async (format) => {
      const workspace = await createSoundWorkspace(format);
      const original = await repository.readAuthority(workspace);
      const abc = `${original.compositionSource}\n% candidate\n`;
      await repository.writeComposition(workspace, abc);
      await repository.writeSoundConfig(workspace, nylon);
      await repository.createCheckpoint(workspace, 'Mixed changes');
      const hookPath = join(projectPath, '.git', 'hooks', 'pre-commit');
      await writeFile(hookPath, '#!/bin/sh\nexit 1\n');
      await chmod(hookPath, 0o755);
      await expect(
        repository.commitCompositionToCurrent(projectPath, workspace, 'Accept'),
      ).rejects.toMatchObject({ operation: 'commitCompositionToCurrent' });
      expect(await git(projectPath, 'rev-parse', 'main')).toBe(
        workspace.baseRevision,
      );
      expect(await git(projectPath, 'status', '--porcelain')).toBe('');
      expect(await readFile(join(projectPath, 'composition.abc'), 'utf8')).toBe(
        original.compositionSource,
      );
      const soundPath = join(projectPath, 'sound-config.json');
      if (format === 'legacy') {
        await expect(readFile(soundPath)).rejects.toMatchObject({
          code: 'ENOENT',
        });
      } else {
        expect(await readFile(soundPath, 'utf8')).toBe(
          serializeSoundConfig(DEFAULT_SOUND_CONFIG),
        );
      }
      await unlink(hookPath);
      await repository.writeSoundConfig(workspace, DEFAULT_SOUND_CONFIG);
      await repository.writeComposition(workspace, 'post-checkpoint edit');
      const accepted = await repository.commitCompositionToCurrent(
        projectPath,
        workspace,
        'Retry',
      );
      expect(await git(projectPath, 'rev-parse', `${accepted}^`)).toBe(
        workspace.baseRevision,
      );
      expect(await readFile(soundPath, 'utf8')).toBe(
        serializeSoundConfig(nylon),
      );
      expect(await readFile(join(projectPath, 'composition.abc'), 'utf8')).toBe(
        abc,
      );
      expect(await git(projectPath, 'status', '--porcelain')).toBe('');
    },
  );

  it('removes an unstaged legacy sound file when the index is locked, then accepts sound alone', async () => {
    const workspace = await createSoundWorkspace('legacy');
    const original = await readFile(
      join(projectPath, 'composition.abc'),
      'utf8',
    );
    await repository.writeSoundConfig(workspace, nylon);
    await repository.createCheckpoint(workspace, 'Nylon');
    const lock = join(projectPath, '.git', 'index.lock');
    await writeFile(lock, 'busy');
    await expect(
      repository.commitCompositionToCurrent(projectPath, workspace, 'Accept'),
    ).rejects.toMatchObject({ operation: 'commitCompositionToCurrent' });
    await unlink(lock);
    await expect(
      readFile(join(projectPath, 'sound-config.json')),
    ).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await git(projectPath, 'status', '--porcelain')).toBe('');
    await repository.commitCompositionToCurrent(
      projectPath,
      workspace,
      'Retry',
    );
    expect(
      await git(
        projectPath,
        'diff',
        '--name-only',
        workspace.baseRevision,
        'main',
      ),
    ).toBe('sound-config.json');
    expect(await readFile(join(projectPath, 'composition.abc'), 'utf8')).toBe(
      original,
    );
    expect(await readFile(join(projectPath, 'sound-config.json'), 'utf8')).toBe(
      serializeSoundConfig(nylon),
    );
  });

  it('rejects invalid, missing and linked config instead of treating them as legacy', async () => {
    const workspace = await createSoundWorkspace('current');
    const path = join(workspace.worktreePath, 'sound-config.json');
    await writeFile(path, '{"formatVersion":2}');
    await expect(repository.readAuthority(workspace)).rejects.toMatchObject({
      operation: 'readAuthority',
    });
    await expect(
      repository.writeSoundConfig(workspace, nylon),
    ).rejects.toMatchObject({ operation: 'writeSoundConfig' });
    await expect(
      repository.createCheckpoint(workspace, 'Invalid'),
    ).rejects.toMatchObject({ operation: 'createCheckpoint' });
    await unlink(path);
    expect(
      (await repository.inspectChanges(workspace)).unexpectedPaths,
    ).toEqual(['sound-config.json']);
    await expect(repository.readAuthority(workspace)).rejects.toMatchObject({
      operation: 'readAuthority',
    });
    if (process.platform === 'win32') {
      await symlink(join(projectPath, '.git', 'hooks'), path, 'junction');
    } else {
      await symlink(join(projectPath, 'sound-config.json'), path);
    }
    expect(
      (await repository.inspectChanges(workspace)).unexpectedPaths,
    ).toContain('sound-config.json');
    await expect(repository.readAuthority(workspace)).rejects.toMatchObject({
      operation: 'readAuthority',
    });
    await expect(
      repository.writeSoundConfig(workspace, nylon),
    ).rejects.toMatchObject({ operation: 'writeSoundConfig' });
    expect(await readFile(join(projectPath, 'sound-config.json'), 'utf8')).toBe(
      serializeSoundConfig(DEFAULT_SOUND_CONFIG),
    );
  });

  it('does not commit Current when Accept authorization is already aborted', async () => {
    const current = await foundation.createProject(projectPath);
    const initial = await foundation.readCleanCurrent();
    const workspace = await repository.create(
      projectPath,
      candidateId,
      current.currentRevision,
    );
    await repository.writeComposition(
      workspace,
      `${initial.compositionSource}\n% candidate\n`,
    );
    const controller = new AbortController();
    controller.abort();

    await expect(
      repository.commitCompositionToCurrent(
        projectPath,
        workspace,
        'Accept',
        controller.signal,
      ),
    ).rejects.toMatchObject({ operation: 'commitCompositionToCurrent' });
    expect(await git(projectPath, 'rev-parse', 'main')).toBe(
      current.currentRevision,
    );
    expect(await readFile(join(projectPath, 'composition.abc'), 'utf8')).toBe(
      initial.compositionSource,
    );
    expect(await git(projectPath, 'status', '--porcelain')).toBe('');
  });

  it('rolls Current back before the main-commit linearization point and can retry', async () => {
    const current = await foundation.createProject(projectPath);
    const initial = await foundation.readCleanCurrent();
    const workspace = await repository.create(
      projectPath,
      candidateId,
      current.currentRevision,
    );
    await repository.writeComposition(
      workspace,
      `${initial.compositionSource}\n% candidate\n`,
    );

    const hookPath = join(projectPath, '.git', 'hooks', 'pre-commit');
    await writeFile(hookPath, '#!/bin/sh\nexit 1\n');
    await chmod(hookPath, 0o755);

    await expect(
      repository.commitCompositionToCurrent(projectPath, workspace, 'Accept'),
    ).rejects.toMatchObject({ operation: 'commitCompositionToCurrent' });
    expect(await git(projectPath, 'rev-parse', 'main')).toBe(
      current.currentRevision,
    );
    expect(await git(projectPath, 'status', '--porcelain')).toBe('');
    expect(await readFile(join(projectPath, 'composition.abc'), 'utf8')).toBe(
      initial.compositionSource,
    );
    expect(
      await git(projectPath, 'branch', '--list', workspace.branchName),
    ).not.toBe('');

    await unlink(hookPath);
    const acceptedRevision = await repository.commitCompositionToCurrent(
      projectPath,
      workspace,
      'Accept retry',
    );
    expect(acceptedRevision).not.toBe(current.currentRevision);
    expect(await git(projectPath, 'status', '--porcelain')).toBe('');
  });

  it('refuses to report Accept success when the Current worktree is not on main', async () => {
    const current = await foundation.createProject(projectPath);
    const initial = await foundation.readCleanCurrent();
    const workspace = await repository.create(
      projectPath,
      candidateId,
      current.currentRevision,
    );
    await repository.writeComposition(
      workspace,
      `${initial.compositionSource}\n% candidate\n`,
    );
    await git(projectPath, 'switch', '-c', 'other');

    await expect(
      repository.commitCompositionToCurrent(projectPath, workspace, 'Accept'),
    ).rejects.toMatchObject({ operation: 'commitCompositionToCurrent' });
    expect(await git(projectPath, 'rev-parse', 'main')).toBe(
      current.currentRevision,
    );
    expect(await git(projectPath, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(
      'other',
    );
    expect(await readFile(join(projectPath, 'composition.abc'), 'utf8')).toBe(
      initial.compositionSource,
    );
    expect(await git(projectPath, 'status', '--porcelain')).toBe('');
  });
});
