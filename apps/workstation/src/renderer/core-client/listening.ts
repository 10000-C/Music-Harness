import type { ListeningPcm } from './listening-mp3.js';
import { secondsAtTick } from '../opendaw-runtime/playback-time.js';
import type {
  AgentEvent,
  ProjectListenRequest,
  PlaybackCompilation,
  ListeningRequest,
  ListeningClip,
  ListeningSource,
  ProjectId,
} from '@agent-music/contracts';
import type { DesktopBridge } from '../../shared/desktop-bridge.js';
import {
  WAV_FRAME_BYTES,
  WAV_RATE,
  WAV_HEADER_BYTES,
} from '../../shared/wav-format.js';
import {
  createStudioWavRenderer,
  encodeAudioBufferToWav,
  type CurrentWavRenderer,
} from '../export/index.js';
import { sourceMatches } from '../opendaw-runtime/source-aware-playback-adapter.js';

export interface AudioDraft {
  reference?: File;
  currentRevision?: string;
}
type Request = Extract<AgentEvent, { type: 'agent.audio.request' }>;
const secondsPerClip = 60;
const unavailable = (message: string): ListeningClip => ({
  ok: false,
  message,
});

async function clip(
  pcm: ListeningPcm,
  more: boolean,
  signal: AbortSignal,
): Promise<ListeningClip> {
  const seconds = pcm.samples.length / pcm.channels / pcm.sampleRate;
  if (seconds < 0.025)
    return unavailable(
      'No audio at this position. Try an earlier startSeconds.',
    );
  signal.throwIfAborted();
  const worker = new Worker(
    new URL('./listening-mp3.worker.ts', import.meta.url),
    { type: 'module' },
  );
  const reader = new FileReader();
  const listeners = new AbortController();
  try {
    return await new Promise<ListeningClip>((resolve, reject) => {
      const fail = () => {
        reject(new Error('Could not encode listening audio.'));
      };
      signal.addEventListener('abort', abort, {
        once: true,
        signal: listeners.signal,
      });
      function abort() {
        reject(new DOMException('Listening cancelled', 'AbortError'));
      }
      reader.onloadend = () => {
        const url = reader.result;
        if (
          typeof url !== 'string' ||
          !url.startsWith('data:audio/mpeg;base64,')
        ) {
          fail();
          return;
        }
        resolve({
          ok: true,
          mp3: url.slice(url.indexOf(',') + 1),
          seconds,
          more,
        });
      };
      worker.onerror = fail;
      worker.onmessageerror = fail;
      worker.onmessage = ({ data }: MessageEvent<Blob>) => {
        reader.readAsDataURL(data);
      };
      worker.postMessage(pcm, [pcm.samples.buffer]);
    });
  } catch {
    signal.throwIfAborted();
    return unavailable(
      'Could not encode this listening clip as MP3. Try a shorter excerpt.',
    );
  } finally {
    listeners.abort();
    worker.terminate();
    reader.abort();
  }
}

async function referenceClip(
  audio: AudioBuffer,
  {
    startSeconds = 0,
    durationSeconds = secondsPerClip,
  }: Extract<ListeningRequest, { source: 'reference' }>,
  signal: AbortSignal,
) {
  const { sampleRate, numberOfChannels } = audio;
  const start = Math.round(startSeconds * sampleRate);
  const length = Math.min(
    Math.round(durationSeconds * sampleRate),
    audio.length - start,
  );
  if (length <= 0) return unavailable('Past the end of the reference.');
  const wav = encodeAudioBufferToWav({
    sampleRate,
    numberOfChannels,
    length,
    getChannelData: (channel) =>
      audio.getChannelData(channel).subarray(start, start + length),
  });
  return clip(
    {
      samples: new Int16Array(wav.buffer, WAV_HEADER_BYTES),
      channels: numberOfChannels === 1 ? 1 : 2,
      sampleRate,
    },
    start + length < audio.length,
    signal,
  );
}

export function projectWindow(
  compilation: PlaybackCompilation,
  request: ProjectListenRequest,
) {
  if (!('startMeasure' in request)) {
    const start = Math.round((request.startSeconds ?? 0) * WAV_RATE);
    return {
      start,
      end:
        start +
        Math.round((request.durationSeconds ?? secondsPerClip) * WAV_RATE),
    };
  }
  const meter = compilation.meterMap[0];
  if (!meter || compilation.meterMap.length !== 1)
    return 'Use a seconds range for this meter map.';
  const ticks =
    (compilation.midiDocument.ppq * 4 * meter.numerator) / meter.denominator;
  const count = Math.ceil(compilation.totalTicks / ticks);
  if (request.endMeasure > count)
    return `${request.source === 'current' ? 'Current' : 'Candidate'} has only ${String(count)} measures.`;
  const start = Math.round(
    secondsAtTick(compilation, (request.startMeasure - 1) * ticks) * WAV_RATE,
  );
  const end = Math.round(
    secondsAtTick(
      compilation,
      Math.min(compilation.totalTicks, request.endMeasure * ticks),
    ) * WAV_RATE,
  );
  if (end - start > secondsPerClip * WAV_RATE)
    return 'Range exceeds 60 seconds. Select fewer measures.';
  return { start, end };
}

export async function projectClip(
  bridge: Pick<DesktopBridge, 'readCandidateState' | 'readPlaybackSnapshot'>,
  projectId: ProjectId,
  request: ProjectListenRequest,
  currentRevision: string,
  signal: AbortSignal,
  renderer: CurrentWavRenderer = createStudioWavRenderer(),
): Promise<ListeningClip> {
  const label = request.source === 'current' ? 'Current' : 'Candidate';
  let source: import('../../shared/playback-bridge.js').PlaybackSnapshotSource;
  if (request.source === 'current')
    source = { kind: 'current', revision: currentRevision };
  else {
    const state = await bridge.readCandidateState(projectId);
    const ref =
      state.ok && !state.state.task && state.state.candidatePlaybackSnapshot;
    if (!ref)
      return unavailable(
        'No ready Candidate. For the saved project use listen({source:"current"}).',
      );
    source = { kind: 'candidate', ...ref };
  }
  const result = await bridge.readPlaybackSnapshot(projectId, source);
  if (!result.ok || !sourceMatches(result.snapshot, projectId, source))
    return unavailable(
      `${label} unavailable or changed. Request the latest mix again.`,
    );
  const { midiDocument, soundConfig } = result.snapshot.compilation;
  const bounds = projectWindow(result.snapshot.compilation, request);
  if (typeof bounds === 'string') return unavailable(bounds);
  const { start, end } = bounds;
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
    {
      maxFrames: end + 1,
      ...(request.trackIds ? { trackIds: request.trackIds } : {}),
      includeEffects: request.includeEffects ?? true,
    },
  );
  signal.throwIfAborted();
  if (source.kind === 'candidate') {
    const latest = await bridge.readCandidateState(projectId);
    const current =
      latest.ok && !latest.state.task && latest.state.candidatePlaybackSnapshot;
    if (
      !current ||
      current.candidateId !== source.candidateId ||
      current.revision !== source.revision
    )
      return unavailable(
        'Candidate changed while rendering. Request the latest mix again.',
      );
  }
  const length = Math.min(frames, end) - start;
  if (length <= 0) return unavailable(`Past the end of ${label}.`);
  const pcm = new Blob(parts).slice(0, length * WAV_FRAME_BYTES);
  return clip(
    {
      samples: new Int16Array(await pcm.arrayBuffer()),
      sampleRate: WAV_RATE,
      channels: 2,
    },
    frames > end,
    signal,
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
  if (draft.currentRevision) sources.push('current', 'candidate');
  let decoded: Promise<AudioBuffer> | undefined;
  let rendering = false;
  async function read(request: ListeningRequest): Promise<ListeningClip> {
    if (request.source === 'reference' && draft.reference) {
      decoded ??= draft.reference
        .arrayBuffer()
        .then((bytes) =>
          new OfflineAudioContext(2, 1, 24000).decodeAudioData(bytes),
        );
      const loading = decoded;
      const audio = await loading;
      signal.throwIfAborted();
      if (audio.numberOfChannels > 2 || audio.duration > 1200) {
        if (decoded === loading) decoded = undefined;
        return unavailable('Use a mono or stereo recording up to 20 minutes.');
      }
      const result = await referenceClip(audio, request, signal);
      // A long arranging turn can continue for minutes after the final excerpt.
      if (decoded === loading && (!result.ok || !result.more))
        decoded = undefined;
      return result;
    }
    if (request.source !== 'reference' && draft.currentRevision) {
      decoded = undefined;
      if (rendering)
        return unavailable(
          'Already rendering a mix. Request one clip at a time.',
        );
      rendering = true;
      try {
        return await projectClip(
          bridge,
          projectId,
          request,
          draft.currentRevision,
          signal,
        );
      } finally {
        rendering = false;
      }
    }
    return unavailable('Audio not shared for this message.');
  }
  return {
    sources,
    dispose: () => {
      decoded = undefined;
      controller.abort();
    },
    async respond(request: Request) {
      const result = await read(request.request).catch(() =>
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
