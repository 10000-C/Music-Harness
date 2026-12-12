import { buildEffectGraph } from '../effects/effect-graph.js';
import { Sequencer, WorkletSynthesizer } from 'spessasynth_lib';
import {
  MIDIControllers,
  type BasicMIDI,
  type MIDIController,
} from 'spessasynth_core';
import { parsePlaybackMidi } from './playback-midi.js';
import {
  DEFAULT_SOUND_CONFIG,
  getSoundPreset,
  sameTrackSound,
  type PlaybackCompilation,
  type Tick,
  type TickRange,
  type TrackId,
  type TrackSound,
} from '../b-contracts/index.js';
import type { PlaybackRuntimeEnginePort } from './playback-runtime.js';
import type { Unsubscribe } from './types.js';

export interface SpessaSynthSnapshot {
  readonly compilation: PlaybackCompilation;
  readonly midi: BasicMIDI;
  readonly channels: ReadonlyMap<TrackId, number>;
}

export interface SpessaSynthRuntimeAdapterOptions {
  readonly processorUrl: string;
  readonly soundFontBuffer: ArrayBuffer | Promise<ArrayBuffer>;
  readonly audioContext?: AudioContext;
  readonly output?: AudioNode;
}

const soundControls = [
  ['volume', MIDIControllers.mainVolume],
  ['pan', MIDIControllers.pan],
  ['brightness', MIDIControllers.brightness],
] as const;

interface Audition {
  readonly trackId: TrackId;
  readonly channel: number;
  readonly timers: number[];
  sound: TrackSound;
}

const copyBuffer = (buffer: ArrayBufferLike): ArrayBuffer =>
  Uint8Array.from(new Uint8Array(buffer)).buffer;

export class SpessaSynthRuntimeAdapter implements PlaybackRuntimeEnginePort<SpessaSynthSnapshot> {
  readonly #options: SpessaSynthRuntimeAdapterOptions;
  readonly #context: AudioContext;
  readonly #ownsContext: boolean;
  readonly #channels = new Map<TrackId, number>();
  readonly #racks = new Map<number, ReturnType<typeof buildEffectGraph>>();
  readonly #previews = new Map<TrackId, TrackSound>();
  #audition: Audition | null = null;
  readonly #mutedTrackIds = new Set<TrackId>();
  readonly #soloTrackIds = new Set<TrackId>();
  readonly #listeners = new Set<(tick: Tick) => void>();
  #synth: WorkletSynthesizer | null = null;
  #sequencer: Sequencer | null = null;
  #timer: number | null = null;
  #loopRange: TickRange | null = null;
  #activeCompilation: PlaybackCompilation | null = null;
  #initialization: Promise<void> | null = null;
  #disposed = false;

  constructor(options: SpessaSynthRuntimeAdapterOptions) {
    this.#options = options;
    this.#context =
      options.audioContext ?? new AudioContext({ latencyHint: 'interactive' });
    this.#ownsContext = options.audioContext === undefined;
  }

  async buildSnapshot(
    compilation: PlaybackCompilation,
    signal: AbortSignal,
  ): Promise<SpessaSynthSnapshot> {
    this.#assertLive();
    signal.throwIfAborted();
    const channels = new Map<TrackId, number>();
    for (const track of compilation.midiDocument.tracks) {
      if (track.channel < 0 || track.channel > 15)
        throw new Error('Invalid MIDI channel.');
      channels.set(track.trackId, track.channel);
    }
    const midi = parsePlaybackMidi(
      compilation.midiDocument.fileBytes,
      compilation.totalTicks,
    );
    await Promise.resolve();
    signal.throwIfAborted();
    return { compilation, midi, channels };
  }

  async loadSnapshot(snapshot: SpessaSynthSnapshot): Promise<void> {
    await this.#ensureEngine();
    const seq = this.#sequencer;
    if (seq === null) throw new Error('Sequencer unavailable.');
    this.stopAudition();
    seq.pause();
    this.#clearEffects();
    for (const channel of this.#channels.values()) {
      this.#unlockSound(channel);
      this.#synth?.midiChannels[channel]?.setSystemParameter('isMuted', false);
    }
    this.#previews.clear();
    seq.loadNewSongList([snapshot.midi]);
    await seq.getMIDI();
    this.#assertLive();
    this.#channels.clear();
    for (const [trackId, channel] of snapshot.channels)
      this.#channels.set(trackId, channel);
    this.#activeCompilation = snapshot.compilation;
    this.#seekSeconds(0);
    this.#applyEffectiveMutes();
  }

  async play(): Promise<void> {
    await this.#ensureEngine();
    await this.#context.resume();
    this.stopAudition();
    this.#restoreSounds();
    this.#sequencer?.play();
  }

  async pause(): Promise<void> {
    this.#assertLive();
    this.stopAudition();
    this.#sequencer?.pause();
    this.#clearEffects();
    await Promise.resolve();
  }
  async stop(): Promise<void> {
    this.#assertLive();
    this.stopAudition();
    this.#sequencer?.pause();
    this.#clearEffects();
    this.#synth?.stopAll(true);
    if (this.#activeCompilation) this.#seekSeconds(0);
    await Promise.resolve();
  }
  async seek(tick: Tick): Promise<void> {
    this.#assertLive();
    this.#seekSeconds(this.#secondsAtTick(tick));
    await Promise.resolve();
  }
  async setLoop(range: TickRange | null): Promise<void> {
    this.#assertLive();
    this.#loopRange = range;
    if (this.#sequencer) {
      if (
        range !== null &&
        this.#tickAtSeconds(this.#sequencer.currentTime) >= range.endTick
      )
        this.#seekSeconds(this.#secondsAtTick(range.startTick));
    }
    await Promise.resolve();
  }

  async setMute(trackId: TrackId, muted: boolean): Promise<void> {
    this.#assertLive();
    this.#channel(trackId);
    if (muted) this.#mutedTrackIds.add(trackId);
    else this.#mutedTrackIds.delete(trackId);
    this.#applyEffectiveMutes();
    await Promise.resolve();
  }

  async setSolo(trackId: TrackId, solo: boolean): Promise<void> {
    this.#assertLive();
    this.#channel(trackId);
    if (solo) this.#soloTrackIds.add(trackId);
    else this.#soloTrackIds.delete(trackId);
    this.#applyEffectiveMutes();
    await Promise.resolve();
  }

  previewSound(trackId: TrackId, sound: TrackSound): void {
    const channel = this.#channel(trackId);
    const previous = this.#previews.get(trackId);
    const preview = !sameTrackSound(sound, this.#sourceSound(trackId));
    if (preview) this.#previews.set(trackId, sound);
    else this.#previews.delete(trackId);
    this.#applySound(channel, sound, preview, preview ? previous : undefined);
    this.#applyEffectiveMutes();

    const audition = this.#audition;
    if (audition?.trackId === trackId) {
      if (!preview || audition.sound.presetId !== sound.presetId)
        this.stopAudition();
      else {
        this.#applySound(audition.channel, sound, false, audition.sound);
        audition.sound = sound;
      }
    }
  }

  async auditionSound(trackId: TrackId, sound: TrackSound): Promise<void> {
    await this.#ensureEngine();
    await this.#context.resume();
    this.#assertLive();
    this.stopAudition();
    const synth = this.#synth;
    if (!synth) throw new Error('Synthesizer unavailable.');
    // Never send a note-off (or a program change) to a sequenced part.
    const occupied = new Set(this.#channels.values());
    const channel = synth.midiChannels.findIndex(
      (_, index) => index !== 9 && !occupied.has(index),
    );
    if (channel < 0) throw new Error('No channel available for audition.');
    this.#applySound(channel, sound, false);
    const preset = getSoundPreset(sound.presetId);
    const notes = preset.drums
      ? [36, 42, 38, 42]
      : [preset.group === 'track.bass' ? 43 : 60];
    const timers: number[] = [];
    this.#audition = { trackId, channel, timers, sound };
    notes.forEach((note, index) => {
      const start = index * 160;
      const playNote = (): void => {
        synth.noteOn(channel, note, 88);
      };
      if (start === 0) playNote();
      else timers.push(window.setTimeout(playNote, start));
      timers.push(
        window.setTimeout(
          () => {
            synth.noteOff(channel, note);
          },
          start + (preset.drums ? 100 : 550),
        ),
      );
    });
    timers.push(
      window.setTimeout(
        () => this.stopAudition(),
        sound.effects?.some((e) => !e.bypass) ? 8000 : 1000,
      ),
    );
  }

  stopAudition(): boolean {
    if (this.#audition === null) return false;
    const { timers, channel } = this.#audition;
    this.#audition = null;
    for (const timer of timers) window.clearTimeout(timer);
    this.#synth?.controllerChange(channel, MIDIControllers.allSoundOff, 0);
    this.#releaseEffects(channel);
    return true;
  }

  setProgram(trackId: TrackId, program: number): void {
    const channel = this.#channel(trackId);
    this.#synth?.midiChannels[channel]?.setSystemParameter('presetLock', false);
    this.#synth?.programChange(channel, program);
    this.#synth?.midiChannels[channel]?.setSystemParameter('presetLock', true);
  }

  setMix(trackId: TrackId, gain: number, pan: number): void {
    const channel = this.#channel(trackId);
    this.#synth?.midiChannels[channel]?.setSystemParameter('gain', gain);
    this.#synth?.midiChannels[channel]?.setSystemParameter('pan', pan);
  }

  setController(trackId: TrackId, controller: number, value: number): void {
    this.#synth?.controllerChange(
      this.#channel(trackId),
      controller as MIDIController,
      value,
    );
  }

  observePosition(listener: (tick: Tick) => void): Unsubscribe {
    if (this.#disposed) return () => undefined;
    this.#listeners.add(listener);
    if (this.#timer === null)
      this.#timer = window.setInterval(() => {
        if (this.#disposed || this.#sequencer === null) return;
        if (
          this.#loopRange !== null &&
          this.#tickAtSeconds(this.#sequencer.currentTime) >=
            this.#loopRange.endTick
        ) {
          this.#seekSeconds(this.#secondsAtTick(this.#loopRange.startTick));
        }
        for (const callback of [...this.#listeners])
          callback(this.#tickAtSeconds(this.#sequencer.currentTime));
      }, 50);
    return () => {
      this.#listeners.delete(listener);
      if (this.#listeners.size === 0 && this.#timer !== null) {
        window.clearInterval(this.#timer);
        this.#timer = null;
      }
    };
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    if (this.#timer !== null) window.clearInterval(this.#timer);
    this.#timer = null;
    this.#listeners.clear();
    this.stopAudition();
    this.#sequencer?.pause();
    this.#clearEffects();
    this.#synth?.stopAll(true);
    this.#synth?.destroy();
    this.#sequencer = null;
    this.#synth = null;
    this.#activeCompilation = null;
    const initialization = this.#initialization;
    if (initialization !== null) await Promise.allSettled([initialization]);
    if (this.#ownsContext && this.#context.state !== 'closed')
      await this.#context.close();
  }

  #seekSeconds(seconds: number): void {
    this.stopAudition();
    this.#clearEffects();
    if (this.#sequencer) this.#sequencer.currentTime = seconds;
    this.#restoreSounds();
  }

  #sourceSound(trackId: TrackId): TrackSound {
    return (this.#activeCompilation?.soundConfig ?? DEFAULT_SOUND_CONFIG)
      .tracks[trackId];
  }

  #restoreSounds(): void {
    for (const [trackId, channel] of this.#channels) {
      const preview = this.#previews.get(trackId);
      this.#applySound(
        channel,
        preview ?? this.#sourceSound(trackId),
        preview !== undefined,
      );
    }
    this.#applyEffectiveMutes();
  }

  #clearEffects(): void {
    for (const channel of this.#racks.keys()) this.#releaseEffects(channel);
  }

  #releaseEffects(channel: number): void {
    const rack = this.#racks.get(channel);
    if (!rack) return;
    this.#synth?.disconnectChannel(rack.input, channel);
    rack.dispose();
    this.#racks.delete(channel);
    this.#synth?.connectChannel(
      this.#options.output ?? this.#context.destination,
      channel,
    );
  }

  #routeEffects(
    synth: WorkletSynthesizer,
    channel: number,
    { effects = [] }: TrackSound,
  ): void {
    const current = this.#racks.get(channel);
    if (current?.update(effects)) return;
    this.#releaseEffects(channel);
    if (!effects.some((effect) => !effect.bypass)) return;
    const rack = buildEffectGraph(this.#context, effects);
    const output = this.#options.output ?? this.#context.destination;
    // Replace the direct channel only. The shared SoundFont return remains connected once.
    synth.disconnectChannel(output, channel);
    synth.connectChannel(rack.input, channel);
    rack.output.connect(output);
    this.#racks.set(channel, rack);
  }

  #unlockSound(channel: number): void {
    const part = this.#synth?.midiChannels[channel];
    part?.setSystemParameter('presetLock', false);
    for (const [, controller] of soundControls)
      part?.lockController(controller, false);
  }

  // The sequencer can replay tick-zero setup after a seek. Only drafts own
  // these locks; release them before restoring the source or loading another.
  #applySound(
    channel: number,
    sound: TrackSound,
    lock: boolean,
    previous?: TrackSound,
  ): void {
    const synth = this.#synth;
    const part = synth?.midiChannels[channel];
    if (!synth || !part) throw new Error('Synthesizer channel unavailable.');
    this.#routeEffects(synth, channel, sound);
    if (previous?.presetId !== sound.presetId) {
      const preset = getSoundPreset(sound.presetId);
      part.setSystemParameter('presetLock', false);
      part.setDrums(preset.drums);
      synth.programChange(channel, preset.program);
      if (lock) part.setSystemParameter('presetLock', true);
    }
    for (const [key, controller] of soundControls) {
      if (previous?.[key] === sound[key]) continue;
      part.lockController(controller, false);
      synth.controllerChange(channel, controller, sound[key]);
      if (lock) part.lockController(controller, true);
    }
  }

  #channel(trackId: TrackId): number {
    this.#assertLive();
    const channel = this.#channels.get(trackId);
    if (channel === undefined)
      throw new Error(`Unknown playback track ${trackId}.`);
    return channel;
  }

  async #ensureEngine(): Promise<void> {
    this.#assertLive();
    if (this.#synth !== null) return;
    if (this.#initialization === null)
      this.#initialization = this.#initialize().finally(() => {
        this.#initialization = null;
      });
    await this.#initialization;
  }

  async #initialize(): Promise<void> {
    let synth: WorkletSynthesizer | null = null;
    try {
      const [soundFont] = await Promise.all([
        this.#options.soundFontBuffer,
        this.#context.audioWorklet.addModule(this.#options.processorUrl),
      ]);
      this.#assertLive();
      synth = new WorkletSynthesizer(this.#context, {
        eventsEnabled: true,
        oneOutput: false,
      });
      await synth.soundBankManager.addSoundBank(
        copyBuffer(soundFont),
        'workstation',
      );
      await synth.isReady;
      this.#assertLive();
      synth.connect(this.#options.output ?? this.#context.destination);
      this.#synth = synth;
      this.#sequencer = new Sequencer(synth, { skipToFirstNoteOn: false });
    } catch (error) {
      synth?.stopAll(true);
      synth?.destroy();
      if (!this.#disposed) {
        this.#disposed = true;
        if (this.#timer !== null) window.clearInterval(this.#timer);
        this.#timer = null;
        this.#listeners.clear();
        if (this.#ownsContext && this.#context.state !== 'closed')
          await this.#context.close();
      }
      throw error;
    }
  }

  #applyEffectiveMutes(): void {
    const hasSolo = this.#soloTrackIds.size > 0;
    for (const [trackId, channel] of this.#channels) {
      const muted =
        this.#mutedTrackIds.has(trackId) ||
        (hasSolo && !this.#soloTrackIds.has(trackId));
      const rack = this.#racks.get(channel);
      if (rack) rack.output.gain.value = muted ? 0 : 1;
      this.#synth?.midiChannels[channel]?.setSystemParameter('isMuted', muted);
    }
  }

  #secondsAtTick(targetTick: Tick): number {
    const compilation = this.#activeCompilation;
    if (compilation === null) return 0;
    const tempos = [...compilation.tempoMap].sort(
      (left, right) => left.tick - right.tick,
    );
    let seconds = 0;
    let cursor = 0;
    const initialTempo = tempos.at(0);
    let bpm = initialTempo?.tick === 0 ? initialTempo.bpm : 120;
    for (const tempo of tempos) {
      if (tempo.tick <= cursor) {
        bpm = tempo.bpm;
        continue;
      }
      if (tempo.tick >= targetTick) break;
      seconds +=
        ((tempo.tick - cursor) * 60) / (bpm * compilation.midiDocument.ppq);
      cursor = tempo.tick;
      bpm = tempo.bpm;
    }
    return (
      seconds +
      ((targetTick - cursor) * 60) / (bpm * compilation.midiDocument.ppq)
    );
  }

  #tickAtSeconds(targetSeconds: number): Tick {
    const compilation = this.#activeCompilation;
    if (compilation === null) return 0 as Tick;
    const tempos = [...compilation.tempoMap].sort(
      (left, right) => left.tick - right.tick,
    );
    let seconds = 0;
    let cursor = 0;
    const initialTempo = tempos.at(0);
    let bpm = initialTempo?.tick === 0 ? initialTempo.bpm : 120;
    for (const tempo of tempos) {
      if (tempo.tick <= cursor) {
        bpm = tempo.bpm;
        continue;
      }
      const segmentSeconds =
        ((tempo.tick - cursor) * 60) / (bpm * compilation.midiDocument.ppq);
      if (seconds + segmentSeconds >= targetSeconds) break;
      seconds += segmentSeconds;
      cursor = tempo.tick;
      bpm = tempo.bpm;
    }
    return Math.max(
      0,
      Math.round(
        cursor +
          ((targetSeconds - seconds) * bpm * compilation.midiDocument.ppq) / 60,
      ),
    ) as Tick;
  }

  #assertLive(): void {
    if (this.#disposed) throw new Error('SpessaSynth adapter is disposed.');
  }
}
