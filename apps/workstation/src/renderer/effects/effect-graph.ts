import freeverb from 'freeverb';
import {
  EFFECTS,
  sameEffects,
  type EffectChain,
  type TrackEffect,
} from '@agent-music/contracts';

// Both the live synth and OfflineAudioContext use these same Web Audio processors.
function insert(
  context: BaseAudioContext,
  source: AudioNode,
  effect: TrackEffect,
) {
  const nodes: AudioNode[] = [];
  const create = <T extends AudioNode>(node: T): T => {
    nodes.push(node);
    return node;
  };
  const filter = (type: BiquadFilterType, frequency: number) => {
    const node = create(context.createBiquadFilter());
    node.type = type;
    node.frequency.value = frequency;
    return node;
  };
  let initial = true;
  function set(param: AudioParam, value: number) {
    if (initial) param.value = value;
    else param.setTargetAtTime(value, context.currentTime, 0.009);
  }
  let output: AudioNode;
  let oscillator: OscillatorNode | undefined;
  let update: (read: (key: string) => number) => void;
  const blend = (wetSource: AudioNode) => {
    const dry = create(context.createGain()),
      wet = create(context.createGain()),
      sum = create(context.createGain());
    source.connect(dry).connect(sum);
    wetSource.connect(wet).connect(sum);
    output = sum;
    return (percent: number) => {
      set(wet.gain, percent / 100);
      set(dry.gain, 1 - percent / 100);
    };
  };
  switch (effect.id) {
    case 'eq@1': {
      const low = filter('lowshelf', 180),
        mid = filter('peaking', 1100),
        high = filter('highshelf', 4800);
      source.connect(low).connect(mid).connect(high);
      output = high;
      update = (read) => {
        set(low.gain, read('low'));
        set(mid.gain, read('mid'));
        set(high.gain, read('high'));
      };
      break;
    }
    case 'compressor@1': {
      const comp = create(context.createDynamicsCompressor());
      source.connect(comp);
      output = comp;
      update = (read) => {
        set(comp.threshold, read('threshold'));
        set(comp.ratio, read('ratio'));
        set(comp.attack, read('attack') / 1000);
        set(comp.release, read('release') / 1000);
      };
      break;
    }
    case 'filter@1': {
      const node = filter('lowpass', 1000);
      source.connect(node);
      output = node;
      update = (read) => {
        const mode = read('mode');
        node.type =
          mode === 0 ? 'lowpass' : mode === 1 ? 'highpass' : 'bandpass';
        set(node.frequency, read('cutoff'));
        set(
          node.Q,
          mode === 2 ? 10 ** (read('resonance') / 20) : read('resonance'),
        );
      };
      break;
    }
    case 'delay@1': {
      const delay = create(context.createDelay(1.1));
      const feedback = create(context.createGain());
      source.connect(delay).connect(feedback).connect(delay);
      const mix = blend(delay);
      update = (read) => {
        set(delay.delayTime, read('time') / 1000);
        set(feedback.gain, read('feedback') / 100);
        mix(read('mix'));
      };
      break;
    }
    case 'chorus@1': {
      const delay = create(context.createDelay(0.04));
      delay.delayTime.value = 0.016;
      const lfo = create(context.createOscillator());
      oscillator = lfo;
      const depth = create(context.createGain());
      lfo.connect(depth).connect(delay.delayTime);
      source.connect(delay);
      const mix = blend(delay);
      lfo.start();
      update = (read) => {
        set(lfo.frequency, read('rate') / 10);
        set(depth.gain, read('depth') / 1000);
        mix(read('mix'));
      };
      break;
    }
    case 'reverb@1': {
      const room = create(freeverb(context));
      nodes.push(...room.combFilters);
      source.connect(room);
      output = room;
      update = (read) => {
        room.roomSize = read('room') / 100;
        room.dampening = read('damping');
        set(room.wet, read('mix') / 300);
        set(room.dry, 1 - read('mix') / 100);
      };
      break;
    }
    case 'saturation@1':
    case 'distortion@1': {
      const pre = create(context.createGain()),
        shaper = create(context.createWaveShaper());
      const soft = effect.id === 'saturation@1';
      shaper.oversample = '2x';
      shaper.curve = Float32Array.from({ length: 4097 }, (_, i) => {
        const x = (i - 2048) / 2048;
        return soft
          ? 0.35 * Math.tanh(3 * x)
          : 0.16 * Math.max(-1, Math.min(1, 6 * x));
      });
      const tone = filter('lowpass', 6500);
      source.connect(pre).connect(shaper).connect(tone);
      const mix = blend(tone);
      update = (read) => {
        set(pre.gain, 10 ** (read('drive') / (soft ? 100 : 70)));
        set(tone.frequency, read('tone'));
        mix(read('mix'));
      };
      break;
    }
  }
  function apply(next: TrackEffect) {
    update((key) => {
      const spec = EFFECTS[next.id].controls.find((c) => c.key === key);
      if (!spec) throw new Error(`Unknown control: ${key}`);
      return next.params?.[key] ?? spec.initial;
    });
    initial = false;
  }
  apply(effect);
  return {
    get output() {
      return output;
    },
    apply,
    dispose() {
      oscillator?.stop();
      for (const node of nodes) node.disconnect();
    },
  };
}

export function buildEffectGraph(
  context: BaseAudioContext,
  chain: EffectChain,
) {
  const input = context.createGain();
  let last: AudioNode = input;
  const devices = chain
    .filter((effect) => !effect.bypass)
    .map((effect) => {
      const device = insert(context, last, effect);
      last = device.output;
      return device;
    });
  const output = context.createGain();
  last.connect(output);
  let current = chain;
  return {
    input,
    output,
    update(next: EffectChain) {
      if (sameEffects(next, current)) return true;
      const active = next.filter((e) => !e.bypass);
      const previous = current.filter((e) => !e.bypass);
      if (
        active.length !== devices.length ||
        active.some((e, i) => e.id !== previous[i]?.id)
      )
        return false;
      active.forEach((effect, i) => devices[i]?.apply(effect));
      current = next;
      return true;
    },
    dispose() {
      input.disconnect();
      output.disconnect();
      devices.forEach((device) => {
        device.dispose();
      });
    },
  };
}
