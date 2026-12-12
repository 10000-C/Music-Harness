import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { parseMidi } from 'midi-file';
import {
  DEFAULT_SOUND_CONFIG,
  type SaveSoundCommand,
} from '@agent-music/contracts';
import { ProjectFoundation } from '../project/project-foundation.js';
import {
  createTemporaryDirectory,
  removeTemporaryDirectory,
} from '../project/test-support.js';
import { CompositionPipeline } from '../composition/index.js';
import { ExportPreparation } from '../export/export-preparation.js';
import {
  CandidateCleanupManager,
  CandidateGitRepository,
  CandidateIpcHandler,
  CandidatePlaybackReader,
  CandidateTransaction,
} from './index.js';

it('edits sound on top of a ready arrangement, rejects stale edits, and keeps the accepted revision across reopen and Save As', async () => {
  const root = await createTemporaryDirectory('sound-review-');
  const current = join(root, 'project');
  const project = new ProjectFoundation();
  const repository = new CandidateGitRepository();
  const tx = new CandidateTransaction({
    project,
    composition: new CompositionPipeline(),
    repository,
    cleanup: new CandidateCleanupManager(repository),
    createId: randomUUID,
    now: () => new Date().toISOString(),
  });
  let seq = 0;
  const ipc = new CandidateIpcHandler(tx, () => ++seq);
  try {
    const created = await project.createProject(current);
    const { projectId } = created;
    const task = await tx.startTask({
      projectId,
      scope: { type: 'wholeProject', trackIds: ['track.guitar'] },
    });
    const envelope = {
      projectId,
      taskId: task.taskId,
      candidateId: task.candidateId,
      expectedScopeRevision: 0,
      baseRevision: task.baseRevision,
    };
    await tx.applyScopedMusicChange({
      envelope,
      replacements: [{ trackId: 'track.guitar', abc: 'C E G c' }],
    });
    await tx.finishTask(envelope);
    const music = await tx.readCandidateComposition();
    if (!music) throw new Error('Expected a musical candidate');
    const command: SaveSoundCommand = {
      type: 'candidate.saveSound',
      requestId: randomUUID(),
      projectId,
      expected: { revision: music.revision, candidateId: task.candidateId },
      edits: [
        {
          trackId: 'track.guitar',
          patch: {
            presetId: 'nylon-guitar',
            volume: 80,
            brightness: 42,
            pan: 50,
            effects: [
              { id: 'delay@1', params: { time: 480 } },
              { id: 'filter@1', bypass: true },
            ],
          },
        },
      ],
    };
    expect(await ipc.handle(command)).toMatchObject([
      {
        type: 'candidate.changed',
        candidate: { state: 'ready', candidateId: task.candidateId },
      },
    ]);
    const edited = await tx.readCandidateComposition();
    expect(edited?.revision).not.toEqual(music.revision);
    expect(edited?.compositionSource).toBe(music.compositionSource);
    expect(edited?.soundConfig.tracks['track.guitar']).toEqual(
      command.edits[0]?.patch,
    );
    expect((await project.readCleanCurrent()).soundConfig).toEqual(
      DEFAULT_SOUND_CONFIG,
    );
    expect(await ipc.handle(command)).toMatchObject([
      { type: 'candidate.failed', code: 'CANDIDATE_BASELINE_CHANGED' },
    ]);
    const audition = await new CandidatePlaybackReader(tx).read();
    expect(audition?.compilation.midiDocument.tracks[2]?.notes).toHaveLength(4);
    const output = new ExportPreparation(project);
    expect((await output.prepareCurrentExport()).midiFileBytes).not.toEqual(
      audition?.compilation.midiDocument.fileBytes,
    );
    const next = await tx.startTask({
      projectId,
      scope: task.scope,
      soundOnly: true,
    });
    await tx.updateTrackSound({
      envelope: { ...envelope, taskId: next.taskId },
      trackId: 'track.guitar',
      patch: { volume: 5 },
    });
    await tx.cancelTask({
      projectId,
      candidateId: next.candidateId,
      taskId: next.taskId,
    });
    expect(await tx.readCandidateComposition()).toEqual(edited);
    await tx.acceptCandidate({ projectId, candidateId: task.candidateId });
    await project.closeProject();
    await project.openProject(current);
    const saved = await output.prepareCurrentExport();
    expect(saved.soundConfig?.tracks['track.guitar'].effects).toEqual(
      command.edits[0]?.patch.effects,
    );
    expect(saved.midiFileBytes).toEqual(
      audition?.compilation.midiDocument.fileBytes,
    );
    expect(parseMidi(saved.midiFileBytes).tracks[3]?.slice(3, 7)).toMatchObject(
      [
        { programNumber: 24 },
        { controllerType: 7, value: 80 },
        { controllerType: 74, value: 42 },
        { controllerType: 10, value: 50 },
      ],
    );
    const copy = join(root, 'copy');
    await project.saveProjectAs(copy);
    expect((await output.prepareCurrentExport()).midiFileBytes).toEqual(
      saved.midiFileBytes,
    );
    expect(await readFile(join(copy, 'composition.abc'), 'utf8')).toEqual(
      music.compositionSource,
    );
    expect((await project.readCleanCurrent()).soundConfig).toEqual(
      edited?.soundConfig,
    );
  } finally {
    await project.closeProject();
    await removeTemporaryDirectory(root);
  }
}, 60000);
