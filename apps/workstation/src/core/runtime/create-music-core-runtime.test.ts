import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { MusicCoreRuntime } from './create-music-core-runtime.js';

const runtimeDirectories: string[] = [];

const createRuntime = async (): Promise<{
  readonly runtime: MusicCoreRuntime;
  readonly runtimeDirectory: string;
}> => {
  const runtimeDirectory = await mkdtemp(join(tmpdir(), 'core-runtime-'));
  runtimeDirectories.push(runtimeDirectory);
  const runtime = new MusicCoreRuntime({
    runtimeDirectory,
    generationPlanConfirmation: {
      request: () => Promise.resolve('approved'),
    },
    scopeExtensionConfirmation: {
      request: () => Promise.resolve('approved'),
    },
    createToken: () => 'runtime-test-token',
  });
  return { runtime, runtimeDirectory };
};

afterEach(async () => {
  await Promise.all(
    runtimeDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('MusicCoreRuntime', () => {
  it('publishes one Core-scoped descriptor that outlives Project open/close', async () => {
    const { runtime, runtimeDirectory } = await createRuntime();
    const descriptor = await runtime.start();
    expect(descriptor.endpoint).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    expect(descriptor.instanceToken).toBe('runtime-test-token');

    const projectPath = join(runtimeDirectory, 'project');
    await runtime.project.createProject(projectPath);
    expect(runtime.project.getProjectId()).toBeDefined();
    await runtime.project.closeProject();
    expect(runtime.project.getProjectId()).toBeUndefined();
    expect(descriptor.endpoint).toBe(
      await readFile(join(runtimeDirectory, 'core.json'), 'utf8').then(
        (source) => (JSON.parse(source) as { endpoint: string }).endpoint,
      ),
    );

    await runtime.close();
    await expect(
      readFile(join(runtimeDirectory, 'core.json'), 'utf8'),
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('exposes Candidate host capabilities without a Project dependency', async () => {
    const { runtime, runtimeDirectory } = await createRuntime();
    await runtime.start();
    const projectPath = join(runtimeDirectory, 'project');
    await runtime.project.createProject(projectPath);
    const projectId = runtime.project.getProjectId();
    if (projectId === undefined) {
      throw new Error('Project was not opened');
    }
    const task = await runtime.candidates.startTask({
      projectId,
      scope: {
        type: 'wholeProject',
        trackIds: [
          'track.drums',
          'track.bass',
          'track.guitar',
          'track.keys',
          'track.strings',
          'track.winds',
        ],
      },
    });
    expect(task.state).toBe('editing');
    await runtime.candidates.cancelTask({
      projectId: task.projectId,
      candidateId: task.candidateId,
      taskId: task.taskId,
    });
    expect(runtime.candidates.readState().task).toBeUndefined();
    await runtime.close();
  });
});
