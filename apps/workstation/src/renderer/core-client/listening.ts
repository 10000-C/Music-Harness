import type {
  AgentEvent,
  ListeningClip,
  ListeningSource,
  ProjectId,
} from '@agent-music/contracts';
import type { DesktopBridge } from '../../shared/desktop-bridge.js';
import {
  WAV_FRAME_BYTES,
  WAV_RATE,
  wavHeader,
} from '../../shared/wav-format.js';
import {
  createStudioWavRenderer,
  encodeAudioBufferToWav,
  type CurrentWavRenderer,
} from '../export/index.js';
import { sourceMatches } from '../opendaw-runtime/source-aware-playback-adapter.js';

export interface AudioDraft {
  reference?: File;
  candidate: boolean;
}
type Request = Extract<AgentEvent, { type: 'agent.audio.request' }>;
const secondsPerClip = 60;
const unavailable = (message: string): ListeningClip => ({
  ok: false,
  message,
});

async function clip(
  wav: Blob,
  seconds: number,
  more: boolean,
): Promise<ListeningClip> {
  if (seconds < 0.025)
    return unavailable(
      'No audio at this position. Try an earlier startSeconds.',
    );
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string') {
        reject(new Error('Missing audio bytes.'));
        return;
      }
      resolve({
        ok: true,
        wav: result.slice(result.indexOf(',') + 1),
        seconds,
        more,
      });
    };
    reader.onerror = () => {
      reject(new Error('Cannot encode audio.'));
    };
    reader.readAsDataURL(wav);
  });
}

async function referenceClip(audio: AudioBuffer, startSeconds: number) {
  const { sampleRate, numberOfChannels } = audio;
  const start = Math.round(startSeconds * sampleRate);
  const length = Math.min(secondsPerClip * sampleRate, audio.length - start);
  if (length <= 0) return unavailable('Past the end of the reference.');
  const wav = encodeAudioBufferToWav({
    sampleRate,
    numberOfChannels,
    length,
    getChannelData: (channel) =>
      audio.getChannelData(channel).subarray(start, start + length),
  });
  return clip(
    new Blob([wav.slice()]),
    length / sampleRate,
    start + length < audio.length,
  );
}

export async function candidateClip(
  bridge: Pick<DesktopBridge, 'readCandidateState' | 'readPlaybackSnapshot'>,
  projectId: ProjectId,
  startSeconds: number,
  signal: AbortSignal,
  renderer: CurrentWavRenderer = createStudioWavRenderer(),
): Promise<ListeningClip> {
  const state = await bridge.readCandidateState(projectId);
  const ref =
    state.ok && !state.state.task && state.state.candidatePlaybackSnapshot;
  if (!ref)
    return unavailable('No ready Candidate. Finish the task before listening.');
  const source = { kind: 'candidate', ...ref } as const;
  const result = await bridge.readPlaybackSnapshot(projectId, source);
  if (!result.ok || !sourceMatches(result.snapshot, projectId, source))
    return unavailable('Candidate changed. Request the latest mix again.');
  const { midiDocument, soundConfig } = result.snapshot.compilation;
  const start = Math.round(startSeconds * WAV_RATE);
  const end = start + secondsPerClip * WAV_RATE;
  const parts: BlobPart[] = [];
  const frames = await renderer.render(
    midiDocument.fileBytes,
    (bytes, offset) => {
      const from = Math.max(0, start - offset) * WAV_FRAME_BYTES;
      const to = Math.min(bytes.length, (end - offset) * WAV_FRAME_BYTES);
      if (to > from) parts.push(bytes.slice(from, to));
      return Promise.resolve();
    },
    signal,
    soundConfig,
    end + 1,
  );
  signal.throwIfAborted();
  const latest = await bridge.readCandidateState(projectId);
  const current =
    latest.ok && !latest.state.task && latest.state.candidatePlaybackSnapshot;
  if (
    !current ||
    current.candidateId !== ref.candidateId ||
    current.revision !== ref.revision
  )
    return unavailable(
      'Candidate changed while rendering. Request the latest mix again.',
    );
  const length = Math.min(frames, end) - start;
  if (length <= 0) return unavailable('Past the end of the Candidate.');
  const pcm = new Blob(parts).slice(0, length * WAV_FRAME_BYTES);
  return clip(
    new Blob([wavHeader(length).slice(), pcm]),
    length / WAV_RATE,
    frames > end,
  );
}

export function prepareListening(
  draft: AudioDraft,
  bridge: DesktopBridge,
  projectId: ProjectId,
) {
  const controller = new AbortController();
  const { signal } = controller;
  const sources: ListeningSource[] = [];
  if (draft.reference) sources.push('reference');
  if (draft.candidate) sources.push('candidate');
  let decoded: Promise<AudioBuffer> | undefined;
  let rendering = false;
  async function read({
    source,
    startSeconds,
  }: Request): Promise<ListeningClip> {
    if (source === 'reference' && draft.reference) {
      decoded ??= draft.reference
        .arrayBuffer()
        .then((bytes) =>
          new OfflineAudioContext(2, 1, 24000).decodeAudioData(bytes),
        );
      const audio = await decoded;
      if (audio.numberOfChannels > 2 || audio.duration > 1200)
        return unavailable('Use a mono or stereo recording up to 20 minutes.');
      return referenceClip(audio, startSeconds);
    }
    if (source === 'candidate' && draft.candidate) {
      if (rendering)
        return unavailable(
          'Already rendering a Candidate. Request one clip at a time.',
        );
      rendering = true;
      try {
        return await candidateClip(bridge, projectId, startSeconds, signal);
      } finally {
        rendering = false;
      }
    }
    return unavailable('Audio not shared for this message.');
  }
  return {
    sources,
    dispose: () => {
      controller.abort();
    },
    async respond(request: Request) {
      const result = await read(request).catch(() =>
        unavailable(
          'Could not decode or render this audio. Try a shorter WAV or MP3.',
        ),
      );
      if (signal.aborted) return;
      const outcome = await bridge.dispatchAgent({
        type: 'agent.audio.reply',
        requestId: request.clipId,
        projectId,
        sessionId: request.sessionId,
        executionId: request.executionId,
        clipId: request.clipId,
        clip: result,
      });
      if (!outcome.ok) throw new Error('Audio dispatch failed.');
    },
  };
}
