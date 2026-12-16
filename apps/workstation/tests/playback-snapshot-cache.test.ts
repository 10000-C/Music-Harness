import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SOUND_CONFIG,
  patchTrackSound,
  type CandidateId,
  type ProjectId,
} from '@agent-music/contracts';
import { createPlaybackSnapshotCache } from '../src/renderer/core-client/playback-snapshot-cache.js';
import { CurrentPlaybackReader } from '../src/core/project/current-playback-reader.js';
import type { CurrentAuthoritySnapshot } from '../src/core/project/current-authority.js';
import type { ProjectAuthorityAccess } from '../src/core/project/project-authority-access.js';
import { CandidatePlaybackReader } from '../src/core/candidate/candidate-playback-reader.js';
import { createInitialComposition } from '../src/core/project/initial-composition.js';
import { compileComposition } from '../src/core/composition/index.js';
import {
  createPlaybackRuntime,
  type PlaybackRuntimeEnginePort,
} from '../src/renderer/opendaw-runtime/playback-runtime.js';
import type { PlaybackSnapshotResult } from '../src/shared/shell-contracts.js';

const projectId = 'project.cache-test' as ProjectId;
const candidateId = 'candidate.cache-test' as CandidateId;

const okResult = (revision: string): PlaybackSnapshotResult => {
  const compiled = compileComposition(createInitialComposition());
  return {
    ok: true,
    snapshot: {
      type: 'playback.snapshot',
      protocolVersion: 1,
      requestId: `req-${revision}`,
      projectId,
      source: { kind: 'current', revision },
      revision,
      compilation: compiled.playback,
      timeline: compiled.timelineViewModel,
    },
  };
};

describe('playback snapshot caching and idle position observer', () => {
  it('coalesces concurrent reads for the same revision and skips caching failures', async () => {
    const cache = createPlaybackSnapshotCache(2);
    let resolveFirst: ((value: PlaybackSnapshotResult) => void) | undefined;
    const readPlaybackSnapshot = vi
      .fn<
        (
          id: ProjectId,
          source: { kind: 'current'; revision: string },
        ) => Promise<PlaybackSnapshotResult>
      >()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      );

    const bridge = { readPlaybackSnapshot };
    const source = { kind: 'current' as const, revision: 'rev-1' };
    const p1 = cache.read(bridge, projectId, source);
    const p2 = cache.read(bridge, projectId, source);
    const p3 = cache.read(bridge, projectId, source);
    expect(readPlaybackSnapshot).toHaveBeenCalledTimes(1);

    const expected = okResult('rev-1');
    resolveFirst?.(expected);
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(r1).toBe(expected);
    expect(r2).toBe(expected);
    expect(r3).toBe(expected);

    // Cached result is reused without firing another IPC call.
    const r4 = await cache.read(bridge, projectId, source);
    expect(r4).toBe(expected);
    expect(readPlaybackSnapshot).toHaveBeenCalledTimes(1);

    // Failed replies are not cached so subsequent reads can retry.
    const failSource = { kind: 'current' as const, revision: 'rev-fail' };
    readPlaybackSnapshot.mockResolvedValueOnce({
      ok: false,
      code: 'READ_FAILED',
      userMessage: 'failed',
    });
    const failed = await cache.read(bridge, projectId, failSource);
    expect(failed.ok).toBe(false);

    const recovered = okResult('rev-fail');
    readPlaybackSnapshot.mockResolvedValueOnce(recovered);
    expect(await cache.read(bridge, projectId, failSource)).toBe(recovered);
    expect(readPlaybackSnapshot).toHaveBeenCalledTimes(3);

    // clear() invalidates cached entries and forces a fresh read.
    cache.clear();
    readPlaybackSnapshot.mockResolvedValueOnce(expected);
    await cache.read(bridge, projectId, source);
    expect(readPlaybackSnapshot).toHaveBeenCalledTimes(4);
  });

  it('reuses compiled output in CurrentPlaybackReader until authority content changes', async () => {
    let revision = 'rev-a';
    let soundConfig = DEFAULT_SOUND_CONFIG;
    const compositionSource = createInitialComposition();
    const authority: ProjectAuthorityAccess = {
      getProjectPath: () => 'D:/tmp/cache-test',
      runSerializedWrite: async (op) => op(),
      readCleanCurrent: vi.fn(
        async () =>
          ({
            manifest: { projectId } as CurrentAuthoritySnapshot['manifest'],
            currentRevision: revision,
            compositionSource,
            soundConfig,
          }) satisfies CurrentAuthoritySnapshot,
      ),
    };
    const reader = new CurrentPlaybackReader(authority);

    const first = await reader.read();
    const second = await reader.read();
    expect(second.compilation).toBe(first.compilation);
    expect(second.timeline).toBe(first.timeline);

    revision = 'rev-b';
    soundConfig = patchTrackSound(DEFAULT_SOUND_CONFIG, 'track.guitar', {
      volume: 88,
    });
    const third = await reader.read();
    expect(third.revision).toBe('rev-b');
    expect(third.compilation).not.toBe(first.compilation);
  });

  it('reuses compiled output in CandidatePlaybackReader and clears cache when absent', async () => {
    let present = true;
    const compositionSource = createInitialComposition();
    const reader = new CandidatePlaybackReader({
      readCandidateComposition: vi.fn(async () =>
        present
          ? {
              candidateId,
              revision: 'cand-1',
              compositionSource,
              soundConfig: DEFAULT_SOUND_CONFIG,
            }
          : undefined,
      ),
    });

    const first = await reader.read();
    const second = await reader.read();
    expect(first).toBeDefined();
    expect(second).toBe(first);

    present = false;
    expect(await reader.read()).toBeUndefined();

    present = true;
    const third = await reader.read();
    expect(third).toBeDefined();
    expect(third).not.toBe(first);
  });

  it('subscribes to position updates only while playing and detaches when idle', async () => {
    let activeObservers = 0;
    let totalSubscriptions = 0;
    const engine: PlaybackRuntimeEnginePort<number> = {
      buildSnapshot: vi.fn(async () => 1),
      loadSnapshot: vi.fn(async () => undefined),
      play: vi.fn(async () => undefined),
      pause: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
      seek: vi.fn(async () => undefined),
      setLoop: vi.fn(async () => undefined),
      setMute: vi.fn(async () => undefined),
      setSolo: vi.fn(async () => undefined),
      previewSound: vi.fn(),
      auditionSound: vi.fn(async () => undefined),
      stopAudition: vi.fn(() => false),
      observePosition: vi.fn(() => {
        activeObservers += 1;
        totalSubscriptions += 1;
        return () => {
          activeObservers -= 1;
        };
      }),
      dispose: vi.fn(async () => undefined),
    };

    const runtime = createPlaybackRuntime(engine);
    const compiled = compileComposition(createInitialComposition()).playback;
    const source = { kind: 'current' as const, revision: 'rev-play' };
    await runtime.syncSource(source, compiled);
    await runtime.activateSource(source);

    // No active position observer while stopped (0 Hz idle polling).
    expect(activeObservers).toBe(0);
    expect(totalSubscriptions).toBe(0);

    await runtime.send({ type: 'play' });
    expect(activeObservers).toBe(1);
    expect(totalSubscriptions).toBe(1);

    await runtime.send({ type: 'pause' });
    expect(activeObservers).toBe(0);

    await runtime.send({ type: 'play' });
    expect(activeObservers).toBe(1);

    await runtime.send({ type: 'stop' });
    expect(activeObservers).toBe(0);

    await runtime.send({ type: 'play' });
    expect(activeObservers).toBe(1);

    await runtime.dispose();
    expect(activeObservers).toBe(0);
  });
});
