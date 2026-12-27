import type { ProjectId } from '@agent-music/contracts';
import type { PlaybackSnapshotSource } from '../../shared/playback-bridge.js';
import type { PlaybackSnapshotResult } from '../../shared/shell-contracts.js';

export interface PlaybackSnapshotReaderBridge {
  readPlaybackSnapshot(
    projectId: ProjectId,
    source: PlaybackSnapshotSource,
  ): Promise<PlaybackSnapshotResult>;
}

export interface PlaybackSnapshotCache {
  read(
    bridge: PlaybackSnapshotReaderBridge,
    projectId: ProjectId,
    source: PlaybackSnapshotSource,
  ): Promise<PlaybackSnapshotResult>;
  clear(): void;
}

const DEFAULT_MAX_ENTRIES = 12;

const cacheKey = (
  projectId: ProjectId,
  source: PlaybackSnapshotSource,
): string =>
  `${projectId}\0${source.kind}\0${source.kind === 'candidate' ? source.candidateId : ''}\0${source.revision}`;

/**
 * Single-flight renderer cache for immutable playback snapshots keyed by
 * `(projectId, source.kind, candidateId, revision)`. Coalesces concurrent
 * reads from playback, timeline, and sound review into one IPC call and
 * reuses successful results to avoid redundant Core Git/ABC compilation.
 */
export const createPlaybackSnapshotCache = (
  maxEntries = DEFAULT_MAX_ENTRIES,
): PlaybackSnapshotCache => {
  const resolved = new Map<string, PlaybackSnapshotResult>();
  const inflight = new Map<string, Promise<PlaybackSnapshotResult>>();
  let generation = 0;

  const touch = (key: string, value: PlaybackSnapshotResult): void => {
    resolved.delete(key);
    resolved.set(key, value);
    while (resolved.size > maxEntries) {
      const oldest = resolved.keys().next().value;
      if (oldest === undefined) break;
      resolved.delete(oldest);
    }
  };

  return {
    read(bridge, projectId, source) {
      const key = cacheKey(projectId, source);
      const cached = resolved.get(key);
      if (cached !== undefined) {
        touch(key, cached);
        return Promise.resolve(cached);
      }
      const pending = inflight.get(key);
      if (pending !== undefined) return pending;

      const requestGeneration = generation;
      const promise = bridge
        .readPlaybackSnapshot(projectId, source)
        .then((result) => {
          if (inflight.get(key) === promise) inflight.delete(key);
          if (requestGeneration === generation && result.ok) {
            touch(key, result);
          }
          return result;
        })
        .catch((error: unknown) => {
          if (inflight.get(key) === promise) inflight.delete(key);
          throw error;
        });
      inflight.set(key, promise);
      return promise;
    },
    clear() {
      generation += 1;
      resolved.clear();
      inflight.clear();
    },
  };
};
