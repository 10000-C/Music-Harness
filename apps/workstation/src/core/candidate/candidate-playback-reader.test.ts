import { CompositionPipeline } from '../composition/index.js';
import type { CandidateId } from '@agent-music/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  CandidatePlaybackReader,
  type CandidateCompositionSourcePort,
} from './candidate-playback-reader.js';

const candidateId = '00000000-0000-4000-8000-0000000000a1' as CandidateId;
const compositionSource = new CompositionPipeline().createInitialComposition();

describe('CandidatePlaybackReader', () => {
  it('compiles the Ready Candidate composition into a playback snapshot', async () => {
    const readCandidateComposition = vi.fn(() =>
      Promise.resolve({ candidateId, revision: 'ckpt-1', compositionSource }),
    );
    const reader = new CandidatePlaybackReader({
      readCandidateComposition,
    } satisfies CandidateCompositionSourcePort);

    const snapshot = await reader.read();

    expect(readCandidateComposition).toHaveBeenCalledOnce();
    expect(snapshot?.candidateId).toBe(candidateId);
    expect(snapshot?.revision).toBe('ckpt-1');
    expect(snapshot?.compilation).toBeDefined();
    expect(snapshot?.timeline).toBeDefined();
  });

  it('returns undefined when there is no Ready Candidate', async () => {
    const reader = new CandidatePlaybackReader({
      readCandidateComposition: () => Promise.resolve(undefined),
    });

    await expect(reader.read()).resolves.toBeUndefined();
  });
});
