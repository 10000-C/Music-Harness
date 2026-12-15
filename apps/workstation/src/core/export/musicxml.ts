import {
  DEFAULT_SOUND_CONFIG,
  getSoundPreset,
  PROJECT_PPQ,
  slotNumber,
  type KeyEvent,
} from '@agent-music/contracts';
import type { CompositionCompilation } from '../composition/composition-pipeline.js';
import type {
  DomainMusicEvent,
  DomainTrack,
} from '../composition/composition-types.js';
import { keyFifths } from '../composition/midi-document.js';
import { channelForTrack } from '../../shared/track-instruments.js';

const escapeText = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
const modes: Readonly<Record<string, string>> = {
  m: 'minor',
  min: 'minor',
  aeo: 'aeolian',
  dor: 'dorian',
  phr: 'phrygian',
  lyd: 'lydian',
  mix: 'mixolydian',
  loc: 'locrian',
};
const steps = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const natural = [0, 2, 4, 5, 7, 9, 11];
const drums: Readonly<Record<number, string>> = {
  35: 'F4',
  36: 'F4',
  37: 'C5',
  38: 'C5',
  39: 'C5',
  40: 'C5',
  41: 'A4',
  42: 'G5',
  43: 'A4',
  44: 'D4',
  45: 'B4',
  46: 'G5',
  47: 'D5',
  48: 'D5',
  49: 'A5',
  50: 'E5',
  51: 'F5',
  52: 'A5',
  53: 'F5',
  55: 'A5',
  57: 'A5',
  59: 'F5',
};

function spelling(midi: number, fifths: number) {
  const order = fifths < 0 ? 'BEADGCF' : 'FCGDAEB';
  const signature = order.slice(0, Math.abs(fifths));
  // Prefer a diatonic spelling (including B# and Cb), then the key's accidental direction.
  for (const accidental of [0, fifths < 0 ? -1 : 1, fifths < 0 ? 1 : -1]) {
    const base = midi - accidental;
    const step = steps[natural.indexOf(((base % 12) + 12) % 12)];
    if (!step) continue;
    const keyAlter = signature.includes(step) ? Math.sign(fifths) : 0;
    if (accidental === 0 && keyAlter !== 0 && Math.abs(fifths) >= 6) {
      const alt =
        steps[natural.indexOf((((midi - Math.sign(fifths)) % 12) + 12) % 12)];
      if (alt && signature.includes(alt)) continue;
    }
    return {
      step,
      alter: accidental,
      octave: Math.floor(base / 12) - 1,
      keyAlter,
    };
  }
  throw new Error('Cannot spell score pitch');
}

const values = [
  'whole',
  'half',
  'quarter',
  'eighth',
  '16th',
  '32nd',
  '64th',
  '128th',
  '256th',
].flatMap((type, index) => {
  const ticks = (4 * PROJECT_PPQ) / 2 ** index;
  return [
    { type, ticks: ticks * 1.5, dotted: true },
    { type, ticks, dotted: false },
  ].filter((v) => Number.isInteger(v.ticks));
});
function duration(ticks: number) {
  const normal = values.find((v) => v.ticks === ticks);
  if (normal)
    return {
      ticks,
      xml: `<type>${normal.type}</type>${normal.dotted ? '<dot/>' : ''}`,
    };
  if (ticks % ((4 * PROJECT_PPQ) / 256) !== 0) {
    const unit =
      values.find((v) => !v.dotted && v.ticks * 2 === ticks * 3) ??
      values.find((v) => !v.dotted && v.ticks <= ticks * 2) ??
      values.at(-1);
    if (!unit) throw new Error('Missing note value');
    let a = unit.ticks,
      b = ticks;
    while (b !== 0) [a, b] = [b, a % b];
    return {
      ticks,
      xml: `<type>${unit.type}</type><time-modification><actual-notes>${String(unit.ticks / a)}</actual-notes><normal-notes>${String(ticks / a)}</normal-notes></time-modification>`,
    };
  }
  const part = values.find((v) => v.ticks < ticks);
  if (!part) throw new Error('Invalid duration');
  return {
    ticks: part.ticks,
    xml: `<type>${part.type}</type>${part.dotted ? '<dot/>' : ''}`,
  };
}

function partInfo(track: DomainTrack, score: CompositionCompilation) {
  const config = score.playback.soundConfig ?? DEFAULT_SOUND_CONFIG;
  const preset = getSoundPreset(config.tracks[track.trackId].presetId);
  const number = slotNumber(track.trackId);
  const id = `P${number}`;
  const channel = channelForTrack(track.trackId, config) + 1;
  const pitches = new Set<number>();
  for (const event of track.events)
    if (event.type === 'note')
      for (const pitch of event.pitches) pitches.add(pitch);
  const instruments = preset.drums && pitches.size ? [...pitches] : [undefined];
  const label = escapeText(preset.instrument);
  const names = instruments
    .map(
      (pitch) =>
        `<score-instrument id="${id}-I${String(pitch ?? 0)}"><instrument-name>${pitch === undefined ? escapeText(preset.label) : `Drum ${String(pitch)}`}</instrument-name></score-instrument>`,
    )
    .join('');
  const programs = instruments
    .map(
      (pitch) =>
        `<midi-instrument id="${id}-I${String(pitch ?? 0)}"><midi-channel>${String(channel)}</midi-channel><midi-program>${String(preset.program + 1)}</midi-program>${pitch === undefined ? '' : `<midi-unpitched>${String(pitch + 1)}</midi-unpitched>`}</midi-instrument>`,
    )
    .join('');
  const bass =
    preset.group === 'track.bass' ||
    ['cello', 'bassoon', 'trombone'].includes(preset.id);
  return {
    id,
    percussion: preset.drums,
    clef: preset.drums
      ? '<sign>percussion</sign><line>2</line>'
      : bass
        ? '<sign>F</sign><line>4</line>'
        : '<sign>G</sign><line>2</line>',
    header: `<score-part id="${id}"><part-name>${number} ${label}</part-name><part-abbreviation>${number}</part-abbreviation>${names}${programs}</score-part>`,
  };
}

type Part = ReturnType<typeof partInfo>;
function notes(
  event: DomainMusicEvent,
  start: number,
  stop: number,
  ticks: number,
  rhythm: string,
  part: Part,
  fifths: number,
  accidentals: Map<string, number>,
) {
  const length = `<duration>${String(ticks)}</duration>`;
  if (event.type === 'rest') return `<note><rest/>${length}${rhythm}</note>`;
  const ties = [];
  if (start > event.startTick) ties.push('stop');
  if (start + ticks < stop) ties.push('start');
  const tie = ties.map((t) => `<tie type="${t}"/>`).join('');
  const tied = ties.length
    ? `<notations>${ties.map((t) => `<tied type="${t}"/>`).join('')}</notations>`
    : '';
  return event.pitches
    .map((pitch, index) => {
      let head,
        mark = '';
      if (part.percussion) {
        const position = drums[pitch] ?? 'C5';
        head = `<unpitched><display-step>${position.charAt(0)}</display-step><display-octave>${position.charAt(1)}</display-octave></unpitched>`;
        if ([42, 44, 46, 49, 51, 52, 55, 57, 59].includes(pitch))
          mark = '<notehead>x</notehead>';
      } else {
        const { step, alter, octave, keyAlter } = spelling(pitch, fifths);
        head = `<pitch><step>${step}</step>${alter ? `<alter>${String(alter)}</alter>` : ''}<octave>${String(octave)}</octave></pitch>`;
        const key = step + String(octave);
        if (start === event.startTick) {
          if ((accidentals.get(key) ?? keyAlter) !== alter)
            mark = `<accidental>${alter === 0 ? 'natural' : alter > 0 ? 'sharp' : 'flat'}</accidental>`;
          accidentals.set(key, alter);
        }
      }
      const instrument = part.percussion
        ? `<instrument id="${part.id}-I${String(pitch)}"/>`
        : '';
      const dynamics = String(Math.round((event.velocity * 100) / 90));
      return `<note dynamics="${dynamics}">${index ? '<chord/>' : ''}${head}${length}${tie}${instrument}${rhythm}${mark}${tied}</note>`;
    })
    .join('');
}

function keySignature(key: KeyEvent) {
  return `<key><fifths>${String(keyFifths(key))}</fifths><mode>${modes[key.mode.toLowerCase()] ?? 'major'}</mode></key>`;
}

function partMusic(
  score: CompositionCompilation,
  track: DomainTrack,
  part: Part,
  first: boolean,
) {
  const meter = score.meterMap[0];
  if (!meter) throw new Error('Missing meter');
  const measure = (PROJECT_PPQ * 4 * meter.numerator) / meter.denominator;
  const output = [`<part id="${part.id}">`];
  let cursor = 0,
    number = 0,
    fifths = 0,
    keyIndex = 0,
    tempoIndex = 0;
  const accidentals = new Map<string, number>();
  for (const event of track.events) {
    const stop = event.startTick + event.durationTick;
    while (cursor < stop) {
      if (cursor === number * measure) {
        if (number) output.push('</measure>');
        number++;
        accidentals.clear();
        output.push(
          `<measure number="${String(number)}"${number * measure > track.totalTicks ? ' implicit="yes"' : ''}>`,
        );
      }
      let key: KeyEvent | undefined;
      while (score.keyMap[keyIndex]?.tick === cursor)
        key = score.keyMap[keyIndex++];
      if (key) {
        fifths = keyFifths(key);
        accidentals.clear();
      }
      if (cursor === 0 || key) {
        output.push('<attributes>');
        if (cursor === 0)
          output.push(`<divisions>${String(PROJECT_PPQ)}</divisions>`);
        if (key && !part.percussion) output.push(keySignature(key));
        if (cursor === 0)
          output.push(
            `<time><beats>${String(meter.numerator)}</beats><beat-type>${String(meter.denominator)}</beat-type></time><clef>${part.clef}</clef>`,
          );
        output.push('</attributes>');
      }
      while (score.tempoMap[tempoIndex]?.tick === cursor) {
        const bpm = String(score.tempoMap[tempoIndex++]?.bpm);
        if (first)
          output.push(
            `<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${bpm}</per-minute></metronome></direction-type><sound tempo="${bpm}"/></direction>`,
          );
      }
      const available =
        Math.min(
          stop,
          number * measure,
          score.tempoMap[tempoIndex]?.tick ?? Infinity,
          score.keyMap[keyIndex]?.tick ?? Infinity,
        ) - cursor;
      if (event.type === 'rest' && available === measure) {
        output.push(
          `<note><rest measure="yes"/><duration>${String(measure)}</duration></note>`,
        );
        cursor += measure;
      } else {
        const value = duration(available);
        output.push(
          notes(
            event,
            cursor,
            stop,
            value.ticks,
            value.xml,
            part,
            fifths,
            accidentals,
          ),
        );
        cursor += value.ticks;
      }
    }
  }
  output.push('</measure></part>');
  return output.join('\n');
}

export function musicXml(score: CompositionCompilation) {
  const title = escapeText(
    /^T:(.+)$/mu.exec(score.canonicalAbc)?.[1]?.trim() ?? 'Untitled',
  );
  const parts = score.tracks.map((track) => ({
    track,
    part: partInfo(track, score),
  }));
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<score-partwise version="4.0">',
    `<work><work-title>${title}</work-title></work>`,
    '<part-list>',
    ...parts.map(({ part }) => part.header),
    '</part-list>',
    ...parts.map(({ track, part }, index) =>
      partMusic(score, track, part, index === 0),
    ),
    '</score-partwise>\n',
  ].join('\n');
}
