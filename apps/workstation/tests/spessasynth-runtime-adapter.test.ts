import {
  DEFAULT_SOUND_CONFIG,
  TRACK_IDS,
  patchTrackSound,
  type CandidateId,
  type PlaybackCompilation,
  type Tick,
} from '../src/renderer/b-contracts/index.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  canonicalizeExternalAbc,
  compileComposition,
} from '../src/core/composition/index.js';

import { createInitialComposition } from '../src/core/project/initial-composition.js';
import { BasicMIDI } from 'spessasynth_core';

const mock = vi.hoisted(() => ({
  synths: [] as unknown[],
  sequencers: [] as unknown[],
  rejectSoundBank: false,
}));

interface SynthState {
  readonly midiChannels: readonly {
    readonly parameters: Map<string, boolean | number>;
    readonly locked: Set<number>;
  }[];
  readonly noteOns: [number, number, number][];
  readonly noteOffs: [number, number][];
  readonly programChanges: [number, number][];
  readonly controllerChanges: [number, number, number][];
  readonly connected: AudioNode[];
  readonly paths: Map<number, AudioNode>;
  readonly destroyed: boolean;
}

interface SequencerState {
  readonly loaded: BasicMIDI[];
  currentTime: number;
}

vi.mock('spessasynth_lib', () => {
  class MockChannel {
    readonly parameters = new Map<string, boolean | number>();
    readonly locked = new Set<number>();

    lockController(controller: number, locked: boolean): void {
      if (locked) this.locked.add(controller);
      else this.locked.delete(controller);
    }

    setDrums(drums: boolean): void {
      this.parameters.set('drums', drums);
    }

    setSystemParameter(name: string, value: boolean | number): void {
      this.parameters.set(name, value);
    }
  }

  class WorkletSynthesizer {
    readonly midiChannels = Array.from({ length: 16 }, () => new MockChannel());
    readonly programChanges: [number, number][] = [];
    readonly controllerChanges: [number, number, number][] = [];
    readonly connected: AudioNode[] = [];
    readonly isReady = Promise.resolve();
    readonly soundBankManager = {
      addSoundBank: vi.fn(async () => {
        if (mock.rejectSoundBank) throw new Error('bad soundfont');
      }),
    };
    destroyed = false;

    constructor() {
      mock.synths.push(this);
    }

    connect(output: AudioNode): void {
      this.connected.push(output);
    }

    readonly paths = new Map<number, AudioNode>();
    connectChannel(node: AudioNode, channel: number) {
      this.paths.set(channel, node);
    }
    disconnectChannel(node: AudioNode, channel: number) {
      this.paths.delete(channel);
    }
    readonly noteOns: [number, number, number][] = [];
    readonly noteOffs: [number, number][] = [];
    noteOn(channel: number, note: number, velocity: number): void {
      this.noteOns.push([channel, note, velocity]);
    }
    noteOff(channel: number, note: number): void {
      this.noteOffs.push([channel, note]);
    }

    programChange(channel: number, program: number): void {
      if (!this.midiChannels[channel]?.parameters.get('presetLock'))
        this.programChanges.push([channel, program]);
    }

    controllerChange(channel: number, controller: number, value: number): void {
      if (!this.midiChannels[channel]?.locked.has(controller))
        this.controllerChanges.push([channel, controller, value]);
    }

    stopAll(): void {}

    destroy(): void {
      this.destroyed = true;
    }
  }

  class Sequencer {
    currentTime = 0;
    playing = false;
    readonly loaded: BasicMIDI[] = [];

    constructor() {
      mock.sequencers.push(this);
    }

    loadNewSongList(
      songs: readonly (BasicMIDI | { binary: ArrayBuffer })[],
    ): void {
      const song = songs[0];
      if (song !== undefined)
        this.loaded.push(
          'binary' in song ? BasicMIDI.fromArrayBuffer(song.binary) : song,
        );
    }

    async getMIDI(): Promise<void> {}

    play(): void {
      this.playing = true;
    }

    pause(): void {
      this.playing = false;
    }
  }

  return { Sequencer, WorkletSynthesizer };
});

import {
  SpessaSynthRuntimeAdapter,
  type SpessaSynthSnapshot,
} from '../src/renderer/opendaw-runtime/spessasynth-runtime-adapter.js';
import { createPlaybackRuntime } from '../src/renderer/opendaw-runtime/playback-runtime.js';
import { SourceAwarePlaybackSession } from '../src/renderer/opendaw-runtime/source-aware-playback-session.js';

const tick = (value: number): Tick => value as Tick;

class MockAudioContext {
  state: AudioContextState = 'suspended';
  readonly destination = { kind: 'destination' } as unknown as AudioNode;
  readonly audioWorklet = {
    addModule: vi.fn(async (): Promise<void> => undefined),
  };
  createGain() {
    return {
      gain: { value: 1 },
      connect: (target: AudioNode) => target,
      disconnect: vi.fn(),
    };
  }
  createBiquadFilter() {
    return {
      ...this.createGain(),
      frequency: { value: 0, setTargetAtTime: vi.fn() },
      Q: { value: 0, setTargetAtTime: vi.fn() },
    };
  }
  readonly close = vi.fn(async () => {
    this.state = 'closed';
  });
  readonly resume = vi.fn(async () => {
    this.state = 'running';
  });
}

const compilation = (
  channels: readonly number[] = [9, 0, 1, 2, 3, 4],
): PlaybackCompilation => {
  const abc = `X:1
T:Adapter fixture
M:4/4
L:1/4
Q:1/4=120
K:C
${TRACK_IDS.map((trackId) => `V:${trackId}`).join('\n')}
${TRACK_IDS.map((trackId) => `[V:${trackId}] C4 |`).join('\n')}
`;
  const playback = compileComposition(canonicalizeExternalAbc(abc)).playback;
  return {
    ...playback,
    tempoMap: [
      { tick: tick(0), bpm: 120 },
      { tick: tick(960), bpm: 60 },
    ],
    midiDocument: {
      ...playback.midiDocument,
      tracks: playback.midiDocument.tracks.map((track, index) => ({
        ...track,
        channel: channels[index] ?? index,
      })),
    },
  };
};

const createAdapter = (
  context: MockAudioContext = new MockAudioContext(),
): SpessaSynthRuntimeAdapter =>
  new SpessaSynthRuntimeAdapter({
    processorUrl: 'processor.js',
    soundFontBuffer: new Uint8Array([1, 2, 3]).buffer,
    audioContext: context as unknown as AudioContext,
  });

const build = async (
  adapter: SpessaSynthRuntimeAdapter,
  input: PlaybackCompilation,
): Promise<SpessaSynthSnapshot> =>
  adapter.buildSnapshot(input, new AbortController().signal);

const synthAt = (index: number): SynthState | undefined =>
  mock.synths[index] as SynthState | undefined;

const sequencerAt = (index: number): SequencerState | undefined =>
  mock.sequencers[index] as SequencerState | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  mock.synths.length = 0;
  mock.sequencers.length = 0;
  mock.rejectSoundBank = false;
  vi.stubGlobal('window', globalThis);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('SpessaSynthRuntimeAdapter', () => {
  it('routes only the selected track and preview channel, reuses nodes on control changes and restores direct sound', async () => {
    const context = new MockAudioContext();
    const adapter = createAdapter(context);
    const original = await build(adapter, compilation());
    await adapter.loadSnapshot(original);
    const state = synthAt(0);
    const track = 'track.guitar';
    const sound = DEFAULT_SOUND_CONFIG.tracks[track];
    const effect = { id: 'filter@1' } as const;
    const edited = { ...sound, effects: [effect] };
    adapter.previewSound(track, edited);
    const input = state?.paths.get(1);
    expect(input).toBeDefined();
    expect(input).not.toBe(context.destination);
    expect(state?.paths.size).toBe(1);
    adapter.previewSound(track, {
      ...sound,
      effects: [{ ...effect, params: { cutoff: 1600 } }],
    });
    expect(state?.paths.get(1)).toBe(input);
    await adapter.auditionSound(track, edited);
    expect(state?.paths.size).toBe(2);
    adapter.stopAudition();
    expect(state?.paths.get(5)).toBe(context.destination);
    adapter.previewSound(track, {
      ...sound,
      effects: [{ ...effect, bypass: true }],
    });
    expect(state?.paths.get(1)).toBe(context.destination);
    adapter.previewSound(track, edited);
    await adapter.loadSnapshot(original);
    expect(state?.paths.get(1)).toBe(context.destination);
    await adapter.dispose();
  });

  it('loads a one-bar silent Current with a finite duration without adding notes', async () => {
    const adapter = createAdapter();
    const empty = compileComposition(createInitialComposition()).playback;
    const bytes = Array.from(empty.midiDocument.fileBytes);
    await adapter.loadSnapshot(await build(adapter, empty));
    const song = sequencerAt(0)?.loaded[0];
    expect(song?.duration).toBe(2);
    expect(song?.firstNoteOn).toBe(0);
    expect(song?.loop).toMatchObject({ start: 0, end: 3840 });
    expect(
      song?.tracks
        .flatMap((track) => track.events)
        .filter((event) => (event.statusByte & 0xf0) === 0x90),
    ).toEqual([]);
    expect(Array.from(empty.midiDocument.fileBytes)).toEqual(bytes);
    await adapter.dispose();
  });

  it('keeps track/channel routing inside each snapshot and isolates track controls', async () => {
    const context = new MockAudioContext();
    const adapter = createAdapter(context);
    const current = await build(adapter, compilation([5, 2, 8, 3, 11, 1]));
    await build(adapter, compilation([12, 13, 14, 15, 7, 6]));

    await adapter.loadSnapshot(current);
    adapter.setProgram('track.drums', 17);
    adapter.setMix('track.bass', 0.4, -0.25);
    adapter.setController('track.keys', 74, 81);

    const synth = synthAt(0);
    expect(synth?.connected).toEqual([context.destination]);
    expect(synth?.programChanges.at(-1)).toEqual([5, 17]);
    expect(synth?.midiChannels[2]?.parameters.get('gain')).toBe(0.4);
    expect(synth?.midiChannels[2]?.parameters.get('pan')).toBe(-0.25);
    expect(synth?.controllerChanges.at(-1)).toEqual([3, 74, 81]);
    await adapter.dispose();
  });

  it('previews a draft live, preserves it across transport resets, and releases it on cancel or source change', async () => {
    const runtime = createPlaybackRuntime(createAdapter());
    const current = { kind: 'current', revision: 'original' } as const;
    const candidate = {
      kind: 'candidate',
      revision: 'edited',
      candidateId: 'candidate.sound' as CandidateId,
    } as const;
    const trackId = 'track.guitar';
    const original = { ...compilation() };
    delete original.soundConfig;
    await runtime.syncSource(current, original);
    await runtime.syncSource(candidate, {
      ...original,
      soundConfig: patchTrackSound(DEFAULT_SOUND_CONFIG, trackId, {
        presetId: 'steel-guitar',
        volume: 90,
        pan: 32,
        brightness: 55,
      }),
    });
    await runtime.activateSource(current);
    await runtime.send({ type: 'play' });
    const synth = synthAt(0);
    const part = synth?.midiChannels[1];
    const sequencer = sequencerAt(0);
    const guitarState = () => ({
      program: synth?.programChanges.filter(([ch]) => ch === 1).at(-1)?.[1],
      controls: synth?.controllerChanges.filter(([ch]) => ch === 1).slice(-3),
      locked: part?.parameters.get('presetLock'),
      controllers: part?.locked,
    });
    const clean = {
      program: 27,
      controls: [
        [1, 7, 100],
        [1, 10, 64],
        [1, 74, 64],
      ],
      locked: false,
      controllers: new Set(),
    };
    expect(guitarState()).toEqual(clean);
    const sound = {
      presetId: 'nylon-guitar',
      volume: 80,
      pan: 12,
      brightness: 44,
    };
    const command = { type: 'previewSound', trackId, sound } as const;
    const state = runtime.getSnapshot();
    if (sequencer) sequencer.currentTime = 0.25;
    await expect(runtime.send(command)).resolves.toEqual({ status: 'applied' });
    const draft = {
      program: 24,
      controls: [
        [1, 7, 80],
        [1, 10, 12],
        [1, 74, 44],
      ],
      locked: true,
      controllers: new Set([7, 10, 74]),
    };
    expect(guitarState()).toEqual(draft);
    const programs = synth?.programChanges.length;
    await runtime.send({ ...command, sound: { ...sound, volume: 71 } });
    expect(synth?.controllerChanges.at(-1)).toEqual([1, 7, 71]);
    await runtime.send(command);
    expect(synth?.programChanges).toHaveLength(programs ?? 0);
    expect(runtime.getSnapshot()).toBe(state);
    expect(sequencer).toMatchObject({ currentTime: 0.25, playing: true });
    expect(sequencer?.loaded).toHaveLength(1);

    await runtime.send({ type: 'pause' });
    await runtime.send({ type: 'seek', tick: tick(100) });
    expect(guitarState()).toEqual(draft);
    await runtime.send({ type: 'play' });
    expect(guitarState()).toEqual(draft);
    await runtime.send({
      type: 'setLoop',
      range: { startTick: tick(0), endTick: tick(960) },
    });
    if (sequencer) sequencer.currentTime = 0.6;
    await vi.advanceTimersByTimeAsync(50);
    expect(sequencer?.currentTime).toBe(0);
    expect(guitarState()).toEqual(draft);
    await runtime.send({
      ...command,
      sound: DEFAULT_SOUND_CONFIG.tracks[trackId],
    });
    expect(guitarState()).toEqual(clean);
    await runtime.send(command);
    await runtime.activateSource(candidate);
    expect(guitarState()).toEqual({
      ...clean,
      program: 25,
      controls: [
        [1, 7, 90],
        [1, 10, 32],
        [1, 74, 55],
      ],
    });
    await runtime.activateSource(current);
    expect(guitarState()).toEqual(clean);
    await runtime.dispose();
  });

  it('auditions without a loaded song and stops the example even when transport was already stopped', async () => {
    const context = new MockAudioContext();
    const runtime = new SourceAwarePlaybackSession(() =>
      createPlaybackRuntime(createAdapter(context)),
    );
    const trackId = 'track.bass';
    await expect(
      runtime.send({
        type: 'auditionSound',
        trackId,
        sound: DEFAULT_SOUND_CONFIG.tracks[trackId],
      }),
    ).resolves.toEqual({ status: 'applied' });
    expect(context.state).toBe('running');
    expect(synthAt(0)?.noteOns).toEqual([[0, 43, 88]]);
    expect(runtime.getSnapshot()).toMatchObject({
      activeSource: null,
      transport: 'stopped',
    });
    await expect(runtime.send({ type: 'stop' })).resolves.toEqual({
      status: 'applied',
    });
    expect(synthAt(0)?.controllerChanges.at(-1)).toEqual([0, 120, 0]);
    await runtime.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('auditions kits on an unused channel in an empty project, and cleans up on replay, stop and disposal', async () => {
    const runtime = createPlaybackRuntime(createAdapter());
    const current = { kind: 'current', revision: 'empty' } as const;
    await runtime.syncSource(
      current,
      compileComposition(createInitialComposition()).playback,
    );
    await runtime.activateSource(current);
    const state = runtime.getSnapshot();
    const kit = {
      type: 'auditionSound',
      trackId: 'track.drums',
      sound: {
        ...DEFAULT_SOUND_CONFIG.tracks['track.drums'],
        presetId: 'brush-kit',
      },
    } as const;
    const synth = synthAt(0);
    await runtime.send(kit);
    expect(synth?.programChanges.at(-1)).toEqual([5, 40]);
    expect(synth?.midiChannels[5]?.parameters.get('drums')).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(synth?.noteOffs).toEqual([
      [5, 36],
      [5, 42],
      [5, 38],
      [5, 42],
    ]);
    expect(synth?.controllerChanges.at(-1)).toEqual([5, 120, 0]);
    expect(runtime.getSnapshot()).toBe(state);
    await runtime.send({ type: 'play' });
    await runtime.send(kit);
    await runtime.send({
      type: 'auditionSound',
      trackId: 'track.keys',
      sound: DEFAULT_SOUND_CONFIG.tracks['track.keys'],
    });
    expect(synth?.midiChannels[5]?.parameters.get('drums')).toBe(false);
    await vi.advanceTimersByTimeAsync(600);
    expect(synth?.noteOns.slice(4)).toEqual([
      [5, 36, 88],
      [5, 60, 88],
    ]);
    expect(synth?.noteOffs.at(-1)).toEqual([5, 60]);
    expect(sequencerAt(0)).toMatchObject({ playing: true });
    await runtime.send(kit);
    await runtime.send({ type: 'stop' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(synth?.noteOns).toHaveLength(7);
    await runtime.send(kit);
    await runtime.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('composes mute and multiple solo states without cross-track resets', async () => {
    const adapter = createAdapter();
    await adapter.loadSnapshot(await build(adapter, compilation()));

    await adapter.setMute('track.drums', true);
    await adapter.setSolo('track.keys', true);
    await adapter.setSolo('track.bass', true);
    await adapter.setSolo('track.keys', false);

    const synth = synthAt(0);
    expect(synth?.midiChannels[9]?.parameters.get('isMuted')).toBe(true);
    expect(synth?.midiChannels[0]?.parameters.get('isMuted')).toBe(false);
    expect(synth?.midiChannels[1]?.parameters.get('isMuted')).toBe(true);

    await adapter.setSolo('track.bass', false);
    expect(synth?.midiChannels[9]?.parameters.get('isMuted')).toBe(true);
    expect(synth?.midiChannels[1]?.parameters.get('isMuted')).toBe(false);
    await adapter.dispose();
  });

  it('converts Tick and seconds across tempo changes for seek, loop, and observation', async () => {
    const adapter = createAdapter();
    await adapter.loadSnapshot(await build(adapter, compilation()));
    const sequencer = sequencerAt(0);

    await adapter.seek(tick(1_920));
    expect(sequencer?.currentTime).toBeCloseTo(1.5);

    const positions: Tick[] = [];
    const unsubscribe = adapter.observePosition((position) => {
      positions.push(position);
    });
    if (sequencer !== undefined) sequencer.currentTime = 1.25;
    await vi.advanceTimersByTimeAsync(50);
    expect(positions).toEqual([tick(1_680)]);

    await adapter.setLoop({ startTick: tick(960), endTick: tick(1_920) });
    if (sequencer !== undefined) sequencer.currentTime = 1.5;
    await vi.advanceTimersByTimeAsync(50);
    expect(sequencer?.currentTime).toBeCloseTo(0.5);
    expect(positions.at(-1)).toBe(tick(960));
    unsubscribe();
    expect(vi.getTimerCount()).toBe(0);
    await adapter.dispose();
  });

  it('aborts a stale build before it can affect the loaded snapshot', async () => {
    const adapter = createAdapter();
    const controller = new AbortController();
    const stale = adapter.buildSnapshot(compilation(), controller.signal);
    controller.abort();
    await expect(stale).rejects.toMatchObject({ name: 'AbortError' });

    const latest = await build(adapter, compilation([4, 3, 2, 1, 0, 9]));
    await adapter.loadSnapshot(latest);
    adapter.setProgram('track.drums', 9);
    expect(synthAt(0)?.programChanges.at(-1)).toEqual([4, 9]);
    await adapter.dispose();
  });

  it('serializes Current/Candidate activation through initialization and leaves only Candidate effective', async () => {
    const context = new MockAudioContext();
    let releaseModule = (): void => undefined;
    let signalModuleStarted = (): void => undefined;
    const moduleStarted = new Promise<void>((resolve) => {
      signalModuleStarted = resolve;
    });
    context.audioWorklet.addModule.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          signalModuleStarted();
          releaseModule = resolve;
        }),
    );
    const adapter = createAdapter(context);
    const runtime = createPlaybackRuntime(adapter);
    const current = { kind: 'current', revision: 'current.fast' } as const;
    const candidate = {
      kind: 'candidate',
      revision: 'candidate.fast',
      candidateId: 'candidate.fast' as CandidateId,
    } as const;
    await runtime.syncSource(current, compilation([5, 2, 8, 3, 11, 1]));
    await runtime.syncSource(candidate, compilation([12, 13, 14, 15, 7, 6]));

    const activateCurrent = runtime.activateSource(current);
    const activateCandidate = runtime.activateSource(candidate);
    await moduleStarted;
    releaseModule();
    await expect(activateCurrent).resolves.toEqual({ status: 'applied' });
    await expect(activateCandidate).resolves.toEqual({ status: 'applied' });

    expect(runtime.getSnapshot().activeSource).toEqual(candidate);
    adapter.setProgram('track.drums', 23);
    expect(synthAt(0)?.programChanges.at(-1)).toEqual([12, 23]);
    await runtime.dispose();
  });

  it('dispose joins in-flight initialization and prevents late engine or callbacks', async () => {
    const context = new MockAudioContext();
    let releaseModule = (): void => undefined;
    context.audioWorklet.addModule.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releaseModule = resolve;
        }),
    );
    const adapter = createAdapter(context);
    const listener = vi.fn();
    adapter.observePosition(listener);
    const loading = adapter.loadSnapshot(await build(adapter, compilation()));
    await Promise.resolve();

    const disposal = adapter.dispose();
    releaseModule();
    await expect(loading).rejects.toThrow('disposed');
    await disposal;
    await vi.advanceTimersByTimeAsync(100);

    expect(mock.synths).toHaveLength(0);
    expect(listener).not.toHaveBeenCalled();
    await expect(adapter.play()).rejects.toThrow('disposed');
    expect(() => {
      adapter.setProgram('track.drums', 1);
    }).toThrow('disposed');
  });

  it('owns and closes its context, destroys the partial synth, and removes listeners after init failure', async () => {
    const contexts: MockAudioContext[] = [];
    vi.stubGlobal(
      'AudioContext',
      class extends MockAudioContext {
        constructor() {
          super();
          contexts.push(this);
        }
      },
    );
    mock.rejectSoundBank = true;
    const adapter = new SpessaSynthRuntimeAdapter({
      processorUrl: 'processor.js',
      soundFontBuffer: new Uint8Array([1]).buffer,
    });
    const listener = vi.fn();
    adapter.observePosition(listener);

    await expect(
      adapter.loadSnapshot(await build(adapter, compilation())),
    ).rejects.toThrow('bad soundfont');
    await vi.advanceTimersByTimeAsync(100);

    expect(synthAt(0)?.destroyed).toBe(true);
    expect(contexts[0]?.close).toHaveBeenCalledOnce();
    expect(listener).not.toHaveBeenCalled();
    await expect(adapter.play()).rejects.toThrow('disposed');
  });
});
