import {
  DEFAULT_SOUND_CONFIG,
  patchTrackSound,
  serializeSoundConfig,
} from '@agent-music/contracts';
import { execFile } from 'node:child_process';
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { GitAdapter } from './git-adapter.js';
import { ProjectFoundation } from './project-foundation.js';
import {
  createTemporaryDirectory,
  removeTemporaryDirectory,
} from './test-support.js';

let parent: string;
let projectPath: string;
let git: GitAdapter;
let foundation: ProjectFoundation;

beforeEach(async () => {
  parent = await createTemporaryDirectory('a1-foundation-');
  projectPath = join(parent, 'project');
  git = new GitAdapter();
  foundation = new ProjectFoundation(git);
});

afterEach(async () => {
  await foundation.closeProject();
  await removeTemporaryDirectory(parent);
});

describe('ProjectFoundation lifecycle', () => {
  it('creates a clean Initial Current and returns a ready project', async () => {
    const opened = await foundation.createProject(projectPath);

    expect(opened.state).toBe('ready');
    expect(await git.revisionCount(projectPath)).toBe(1);
    expect(await git.statusPorcelain(projectPath)).toBe('');
    expect(await readFile(join(projectPath, 'project.json'), 'utf8')).toContain(
      opened.projectId,
    );
    await expect(
      access(join(projectPath, 'composition.abc')),
    ).resolves.toBeUndefined();
    expect(await git.readMainFile(projectPath, 'sound-config.json')).toBe(
      serializeSoundConfig(DEFAULT_SOUND_CONFIG),
    );
    expect((await foundation.readCleanCurrent()).soundConfig).toEqual(
      DEFAULT_SOUND_CONFIG,
    );
  });

  it('rejects a non-empty target directory', async () => {
    await mkdir(projectPath);
    await writeFile(join(projectPath, 'occupied.txt'), 'occupied');

    await expect(foundation.createProject(projectPath)).rejects.toMatchObject({
      code: 'PROJECT_DIRECTORY_NOT_EMPTY',
    });
  });

  it('rejects opening another project while one is active', async () => {
    await foundation.createProject(projectPath);

    await expect(foundation.openProject(projectPath)).rejects.toMatchObject({
      code: 'PROJECT_ALREADY_OPEN',
    });
  });

  it('opens dirty Current as recoveryRequired without changing files and restores only explicitly', async () => {
    const created = await foundation.createProject(projectPath);
    await foundation.closeProject();
    await writeFile(join(projectPath, 'composition.abc'), 'external change');

    const reopened = await foundation.openProject(projectPath);
    expect(reopened).toMatchObject({
      projectId: created.projectId,
      state: 'recoveryRequired',
    });
    expect(await readFile(join(projectPath, 'composition.abc'), 'utf8')).toBe(
      'external change',
    );

    const recovered = await foundation.recoverCurrent();
    expect(recovered.state).toBe('ready');
    expect(await git.statusPorcelain(projectPath)).toBe('');
  });

  it('releases the write lock on close', async () => {
    await foundation.createProject(projectPath);
    const otherFoundation = new ProjectFoundation();

    await expect(
      otherFoundation.openProject(projectPath),
    ).rejects.toMatchObject({
      code: 'PROJECT_WRITE_LOCKED',
    });

    await foundation.closeProject();
    await expect(
      otherFoundation.openProject(projectPath),
    ).resolves.toMatchObject({
      state: 'ready',
    });
    await otherFoundation.closeProject();
  });

  it('rejects invalid project directories and operations without an active project', async () => {
    await mkdir(projectPath);

    await expect(foundation.openProject(projectPath)).rejects.toMatchObject({
      code: 'PROJECT_INVALID',
    });
    await expect(foundation.recoverCurrent()).rejects.toMatchObject({
      code: 'PROJECT_NOT_OPEN',
    });
    await expect(foundation.readCleanCurrent()).rejects.toMatchObject({
      code: 'PROJECT_NOT_OPEN',
    });
  });

  it('exposes the active canonical project path to Core modules', async () => {
    await foundation.createProject(projectPath);

    expect(foundation.getProjectPath()).toBe(resolve(projectPath));
  });

  it('does not expose a project path when no project is open', () => {
    expect(() => foundation.getProjectPath()).toThrow(
      expect.objectContaining({ code: 'PROJECT_NOT_OPEN' }),
    );
  });

  it('exposes the active Project ID and clears it after close', async () => {
    expect(foundation.getProjectId()).toBeUndefined();

    const opened = await foundation.createProject(projectPath);
    expect(foundation.getProjectId()).toBe(opened.projectId);

    await foundation.closeProject();
    expect(foundation.getProjectId()).toBeUndefined();
  });

  it('resolves the reopened Project ID from the manifest', async () => {
    const opened = await foundation.createProject(projectPath);
    await foundation.closeProject();

    const reopened = await foundation.openProject(projectPath);
    expect(reopened.projectId).toBe(opened.projectId);
    expect(foundation.getProjectId()).toBe(opened.projectId);
  });
});

describe('ProjectFoundation sound authority', () => {
  const accepted = patchTrackSound(DEFAULT_SOUND_CONFIG, 'track.guitar', {
    presetId: 'nylon-guitar',
    volume: 80,
    brightness: 46,
    pan: 51,
  });

  async function createLegacyCurrent(): Promise<string> {
    await foundation.createProject(projectPath);
    await foundation.closeProject();
    await rm(join(projectPath, 'sound-config.json'));
    await git.commitAuthorityFiles(
      projectPath,
      'Legacy Current without sound settings',
    );
    return git.mainRevision(projectPath);
  }

  it('opens legacy Current without writing defaults and creates a separate copy with defaults', async () => {
    const revision = await createLegacyCurrent();
    expect(await foundation.openProject(projectPath)).toMatchObject({
      state: 'ready',
      currentRevision: revision,
    });
    expect((await foundation.readCleanCurrent()).soundConfig).toBeUndefined();
    expect(await git.statusPorcelain(projectPath)).toBe('');

    const target = join(parent, 'copy');
    await foundation.saveProjectAs(target);
    expect(await git.readMainFile(target, 'sound-config.json')).toBe(
      serializeSoundConfig(DEFAULT_SOUND_CONFIG),
    );
    expect(await git.mainRevision(projectPath)).toBe(revision);
    await expect(
      access(join(projectPath, 'sound-config.json')),
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each(['staged', 'untracked'])(
    'removes a %s first sound edit only on explicit legacy recovery',
    async (state) => {
      const revision = await createLegacyCurrent();
      const path = join(projectPath, 'sound-config.json');
      await writeFile(path, serializeSoundConfig(accepted));
      if (state === 'staged') {
        await promisify(execFile)('git', [
          '-C',
          projectPath,
          'add',
          '--',
          'sound-config.json',
        ]);
      }
      expect((await foundation.openProject(projectPath)).state).toBe(
        'recoveryRequired',
      );
      expect(await readFile(path, 'utf8')).toBe(serializeSoundConfig(accepted));
      expect(await foundation.recoverCurrent()).toMatchObject({
        state: 'ready',
        currentRevision: revision,
      });
      expect(await git.statusPorcelain(projectPath)).toBe('');
      await expect(access(path)).rejects.toMatchObject({ code: 'ENOENT' });
      expect((await foundation.readCleanCurrent()).soundConfig).toBeUndefined();
    },
  );

  it('restores the accepted sound and carries only Current across Save As and reopen', async () => {
    await foundation.createProject(projectPath);
    const path = join(projectPath, 'sound-config.json');
    const composition = (await foundation.readCleanCurrent()).compositionSource;
    await writeFile(path, serializeSoundConfig(accepted));
    await git.commitAuthorityFiles(projectPath, 'Accept guitar sound');
    await foundation.closeProject();

    const draft = join(projectPath, '.agent-music', 'worktrees', 'candidate');
    await mkdir(draft, { recursive: true });
    await writeFile(
      join(draft, 'sound-config.json'),
      serializeSoundConfig(DEFAULT_SOUND_CONFIG),
    );
    await writeFile(path, 'broken');
    expect((await foundation.openProject(projectPath)).state).toBe(
      'recoveryRequired',
    );
    expect(await readFile(path, 'utf8')).toBe('broken');
    await foundation.recoverCurrent();
    expect(await readFile(path, 'utf8')).toBe(serializeSoundConfig(accepted));

    const target = join(parent, 'copy');
    await foundation.saveProjectAs(target);
    await foundation.closeProject();
    await foundation.openProject(target);
    expect(await foundation.readCleanCurrent()).toMatchObject({
      soundConfig: accepted,
      compositionSource: composition,
    });
    expect(await git.revisionCount(target)).toBe(1);
    await expect(
      access(join(target, '.agent-music', 'worktrees')),
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });

  const invalidGuitar = (patch: { presetId: string } | { volume: number }) =>
    JSON.stringify({
      ...accepted,
      tracks: {
        ...accepted.tracks,
        'track.guitar': { ...accepted.tracks['track.guitar'], ...patch },
      },
    });
  it.each([
    ['empty', ''],
    ['malformed', '{'],
    [
      'unsupported version',
      JSON.stringify({ ...DEFAULT_SOUND_CONFIG, formatVersion: 2 }),
    ],
    ['unknown instrument', invalidGuitar({ presetId: 'unknown-instrument' })],
    ['volume out of range', invalidGuitar({ volume: 128 })],
  ])(
    'rejects invalid committed sound config (%s) without rewriting it',
    async (_, source) => {
      await foundation.createProject(projectPath);
      await foundation.closeProject();
      const path = join(projectPath, 'sound-config.json');
      await writeFile(path, source);
      await git.commitAuthorityFiles(projectPath, 'Damaged sound');
      await expect(foundation.openProject(projectPath)).rejects.toMatchObject({
        code: 'PROJECT_INVALID',
        message: 'Invalid sound-config.json or unsupported sound library',
      });
      expect(await readFile(path, 'utf8')).toBe(source);
      expect(await git.statusPorcelain(projectPath)).toBe('');
    },
  );
});

describe('ProjectFoundation Save As', () => {
  it('copies only Current authority into one new Initial Current', async () => {
    const source = await foundation.createProject(projectPath);
    await writeFile(join(projectPath, 'exports', 'old.wav'), 'not copied');
    const targetPath = join(parent, 'copy');

    const target = await foundation.saveProjectAs(targetPath);

    expect(target.projectId).not.toBe(source.projectId);
    expect(await git.revisionCount(targetPath)).toBe(1);
    expect(await git.statusPorcelain(targetPath)).toBe('');
    await expect(
      access(join(targetPath, 'exports', 'old.wav')),
    ).rejects.toThrow();
  });

  it('keeps the source active when target creation fails', async () => {
    const source = await foundation.createProject(projectPath);
    const targetPath = join(parent, 'occupied');
    await mkdir(targetPath);
    await writeFile(join(targetPath, 'occupied.txt'), 'occupied');

    await expect(foundation.saveProjectAs(targetPath)).rejects.toMatchObject({
      code: 'PROJECT_DIRECTORY_NOT_EMPTY',
    });
    await expect(foundation.readCleanCurrent()).resolves.toMatchObject({
      manifest: { projectId: source.projectId },
    });
  });

  it('switches the active lock to the successful target', async () => {
    await foundation.createProject(projectPath);
    const targetPath = join(parent, 'copy');
    await foundation.saveProjectAs(targetPath);

    const sourceProbe = new ProjectFoundation();
    await expect(sourceProbe.openProject(projectPath)).resolves.toBeDefined();
    await sourceProbe.closeProject();

    const targetProbe = new ProjectFoundation();
    await expect(targetProbe.openProject(targetPath)).rejects.toMatchObject({
      code: 'PROJECT_WRITE_LOCKED',
    });
  });
});
