import type { PreparedCurrentExport } from '@agent-music/contracts';

import { musicXml } from './musicxml.js';
import { CompositionPipeline } from '../composition/index.js';
import type { ProjectAuthorityAccess } from '../project/project-authority-access.js';

export class ExportPreparation {
  public constructor(
    private readonly project: ProjectAuthorityAccess,
    private readonly composition = new CompositionPipeline(),
  ) {}

  public async prepareCurrentExport(
    includeScore = false,
  ): Promise<PreparedCurrentExport> {
    const snapshot = await this.project.runSerializedWrite(() =>
      this.project.readCleanCurrent(),
    );
    const compilation = this.composition.compileFinalCanonical(
      snapshot.compositionSource,
      snapshot.soundConfig,
    );

    return {
      projectId: snapshot.manifest.projectId,
      currentRevision: snapshot.currentRevision,
      ...(includeScore ? { musicXml: musicXml(compilation) } : {}),
      ...(snapshot.soundConfig ? { soundConfig: snapshot.soundConfig } : {}),
      midiFileBytes: new Uint8Array(
        compilation.playback.midiDocument.fileBytes,
      ),
    };
  }
}
