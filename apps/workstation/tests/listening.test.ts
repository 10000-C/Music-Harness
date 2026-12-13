import { expect, it, vi } from 'vitest';
import {
  type CandidateId,
  type ProjectId,
  DEFAULT_SOUND_CONFIG,
  patchTrackSound,
} from '@agent-music/contracts';
import {
  canonicalizeExternalAbc,
  compileComposition,
  createInitialCanonicalAbc,
} from '../src/core/composition/index.js';
import {
  projectClip,
  projectWindow,
} from '../src/renderer/core-client/listening.js';
import { streamMix } from '../src/renderer/export/render-effect-mix.js';
import { WAV_RATE } from '../src/shared/wav-format.js';
import type { DesktopBridge } from '../src/shared/desktop-bridge.js';
import type { CurrentWavRenderer } from '../src/renderer/export/index.js';

const projectId = '00000000-0000-4000-8000-000000000201' as ProjectId;
const candidateId = '00000000-0000-4000-8000-000000000202' as CandidateId;
const sound = patchTrackSound(DEFAULT_SOUND_CONFIG, 'track.keys', {
  volume: 73,
});
const compiled = compileComposition(
  canonicalizeExternalAbc(
    createInitialCanonicalAbc().replace(
      '[V:track.keys] z4',
      '[V:track.keys] C D E F',
    ),
  ),
  sound,
);
function fixture() {
  let revision = 'ready-1';
  const bridge: Pick<
    DesktopBridge,
    'readCandidateState' | 'readPlaybackSnapshot'
  > = {
    readCandidateState: async () => ({
      ok: true,
      state: {
        projectId,
        sequence: 1,
        task: null,
        candidate: {
          projectId,
          candidateId,
          baseRevision: 'current',
          state: 'ready',
        },
        candidatePlaybackSnapshot: { candidateId, revision },
      },
    }),
    readPlaybackSnapshot: async (_project, source) => ({
      ok: true,
      snapshot: {
        type: 'playback.snapshot',
        protocolVersion: 1,
        requestId: 'listen',
        projectId,
        revision,
        source,
        compilation: compiled.playback,
        timeline: compiled.timelineViewModel,
      },
    }),
  };
  return {
    bridge,
    update() {
      revision = 'ready-2';
    },
  };
}

it('uses only the ready Candidate revision, including its sound config, and drops stale renders', async () => {
  const { bridge, update } = fixture();
  const render = vi.fn<CurrentWavRenderer['render']>(
    async (midi, _write, _signal, config, limit) => {
      expect(midi).toEqual(compiled.playback.midiDocument.fileBytes);
      expect(config?.tracks['track.keys'].volume).toBe(73);
      expect(limit).toEqual({
        maxFrames: 62 * WAV_RATE + 1,
        trackIds: ['track.keys'],
        includeEffects: false,
      });
      update();
      return WAV_RATE * 3;
    },
  );
  const result = await projectClip(
    bridge,
    projectId,
    {
      source: 'candidate',
      startSeconds: 2,
      trackIds: ['track.keys'],
      includeEffects: false,
    },
    'current',
    new AbortController().signal,
    { render },
  );
  expect(render).toHaveBeenCalledTimes(1);
  expect(result).toEqual({
    ok: false,
    message: 'Candidate changed while rendering. Request the latest mix again.',
  });
});

it('does not render Current as a substitute for an unavailable Candidate', async () => {
  const { bridge } = fixture();
  const render = vi.fn<CurrentWavRenderer['render']>();
  const result = await projectClip(
    {
      ...bridge,
      readCandidateState: async () => ({
        ok: true,
        state: {
          projectId,
          sequence: 2,
          task: null,
          candidate: null,
          candidatePlaybackSnapshot: null,
        },
      }),
    },
    projectId,
    { source: 'candidate' },
    'current',
    new AbortController().signal,
    { render },
  );
  expect(result.ok).toBe(false);
  expect(render).not.toHaveBeenCalled();
});

it('stops synthesizing at the requested clip boundary without pulling the rest of the score', async () => {
  async function* blocks() {
    yield {
      scoreFrames: 10000,
      offset: 0,
      stems: [
        {
          left: new Float32Array(1024),
          right: new Float32Array(1024),
          effects: [],
        },
      ],
    };
    throw new Error('read past clip');
  }
  const frames = await streamMix(
    blocks(),
    () => Promise.resolve(),
    undefined,
    undefined,
    800,
  );
  expect(frames).toBe(800);
});

it('cuts inclusive measure ranges using the actual meter and tempo changes', () => {
  const abc = createInitialCanonicalAbc()
    .replace('M:4/4', 'M:3/4')
    .replaceAll('z4 |', 'z3 | [Q:1/4=60] z3 | z3 |');
  const music = compileComposition(canonicalizeExternalAbc(abc)).playback;
  expect(
    projectWindow(music, {
      source: 'candidate',
      startMeasure: 2,
      endMeasure: 3,
    }),
  ).toEqual({ start: 1.5 * WAV_RATE, end: 7.5 * WAV_RATE });
  expect(
    projectWindow(music, {
      source: 'candidate',
      startMeasure: 3,
      endMeasure: 4,
    }),
  ).toBe('Candidate has only 3 measures.');
  expect(
    projectWindow(music, {
      source: 'candidate',
      startSeconds: 0.5,
      durationSeconds: 2,
    }),
  ).toEqual({ start: 0.5 * WAV_RATE, end: 2.5 * WAV_RATE });
});

it('requests Current directly, even without a Candidate, and never renders a mismatched revision', async () => {
  const { bridge } = fixture();
  const candidate = vi.spyOn(bridge, 'readCandidateState');
  const playback = vi.spyOn(bridge, 'readPlaybackSnapshot');
  const render = vi.fn<CurrentWavRenderer['render']>(() => Promise.resolve(0));
  const result = await projectClip(
    bridge,
    projectId,
    { source: 'current' },
    'wrong-revision',
    new AbortController().signal,
    { render },
  );
  expect(result.ok).toBe(false);
  expect(candidate).not.toHaveBeenCalled();
  expect(playback).toHaveBeenCalledWith(projectId, {
    kind: 'current',
    revision: 'wrong-revision',
  });
  expect(render).not.toHaveBeenCalled();
});
