import {
  parseSoundConfig,
  type ProjectManifest,
  type SoundConfig,
} from '@agent-music/contracts';

import { GitAdapter } from './git-adapter.js';
import { parseProjectManifest } from './project-manifest.js';
import { ProjectError } from './project-error.js';

export interface CurrentAuthoritySnapshot {
  readonly currentRevision: string;
  readonly manifest: ProjectManifest;
  readonly compositionSource: string;
  /** Absent only when this revision predates sound-config.json. */
  readonly soundConfig?: SoundConfig;
}

function parseCurrentSound(source: string): SoundConfig {
  try {
    return parseSoundConfig(source);
  } catch {
    throw new ProjectError(
      'PROJECT_INVALID',
      'Invalid sound-config.json or unsupported sound library',
    );
  }
}

export class CurrentAuthorityReader {
  constructor(private readonly git: GitAdapter) {}

  async readCleanCurrent(
    projectPath: string,
  ): Promise<CurrentAuthoritySnapshot> {
    if ((await this.git.statusPorcelain(projectPath)) !== '') {
      throw new ProjectError(
        'CURRENT_WORKTREE_DIRTY',
        'Current worktree contains uncommitted changes',
      );
    }

    return this.readCommittedCurrent(projectPath);
  }

  async readCommittedCurrent(
    projectPath: string,
  ): Promise<CurrentAuthoritySnapshot> {
    const currentRevision = await this.git.mainRevision(projectPath);
    const [manifestSource, compositionSource, soundSource] = await Promise.all([
      this.git.readMainFile(projectPath, 'project.json', currentRevision),
      this.git.readMainFile(projectPath, 'composition.abc', currentRevision),
      this.git.readSoundConfigSource(projectPath, currentRevision),
    ]);

    return {
      currentRevision,
      manifest: parseProjectManifest(manifestSource),
      compositionSource,
      ...(soundSource === undefined
        ? {}
        : { soundConfig: parseCurrentSound(soundSource) }),
    };
  }

  async restoreCurrent(projectPath: string): Promise<void> {
    await this.git.restoreAuthorityFiles(projectPath);
  }
}
