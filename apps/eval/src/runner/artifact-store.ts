import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { TrialArtifact } from '../domain/index.js';

const writeAtomic = async (path: string, content: string): Promise<void> => {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  await writeFile(temporary, content, { encoding: 'utf8', mode: 0o600 });
  await rename(temporary, path);
};

/**
 * Persists trial evidence under a private run directory. The manifest is
 * written last and atomically, so a crash leaves an obviously incomplete run
 * instead of a half-trusted record.
 */
export class ArtifactStore {
  public constructor(private readonly trialDirectory: string) {}

  public async writeTrace(
    events: readonly unknown[],
  ): Promise<{ readonly relativePath: string; readonly jsonl: string }> {
    const jsonl = events.map((event) => JSON.stringify(event)).join('\n');
    await writeAtomic(join(this.trialDirectory, 'trace.jsonl'), `${jsonl}\n`);
    return { relativePath: 'trace.jsonl', jsonl };
  }

  public async writeText(name: string, content: string): Promise<void> {
    await writeAtomic(join(this.trialDirectory, name), content);
  }

  public async writeBytes(name: string, bytes: Uint8Array): Promise<void> {
    const path = join(this.trialDirectory, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes, { mode: 0o600 });
  }

  public async writeManifest(artifact: TrialArtifact): Promise<string> {
    const path = join(this.trialDirectory, 'manifest.json');
    await writeAtomic(path, `${JSON.stringify(artifact, null, 2)}\n`);
    return path;
  }
}
