import { expect, it } from 'vitest';
import { DEFAULT_SOUND_CONFIG, patchTrackSound } from '@agent-music/contracts';
import {
  canonicalizeExternalAbc,
  compileComposition,
  createInitialCanonicalAbc,
} from '../composition/index.js';
import { musicXml } from './musicxml.js';

it('writes one MusicXML part per slot, preserving chords, tied bars and inline key and tempo changes', () => {
  const source = createInitialCanonicalAbc()
    .replace('Untitled', '夜曲 & 星光')
    .replace(
      '[V:track.keys] z4 |',
      '[V:track.keys] [CEG]2 z B- | B [Q:1/4=90] [K:G] F =F G |',
    )
    .replace(
      '[V:track.drums] z4 |',
      '[V:track.drums] [C,,^F,,] D,, ^F,, C,, | z [Q:1/4=90] [K:G] z3 |',
    )
    .replaceAll('z4 |', 'z4 | z [Q:1/4=90] [K:G] z3 |');
  const xml = musicXml(compileComposition(canonicalizeExternalAbc(source)));
  expect(xml).toContain('<work-title>夜曲 &amp; 星光</work-title>');
  expect(xml.match(/<part id=/gu)).toHaveLength(6);
  expect(xml.match(/<measure number=/gu)).toHaveLength(12);
  expect(xml).toContain('<midi-unpitched>37</midi-unpitched>');
  expect(xml).toContain('<instrument id="P01-I42"/>');
  expect(xml).toContain(
    '<chord/><pitch><step>E</step><octave>4</octave></pitch><duration>1920</duration>',
  );
  expect(xml).toContain('<tie type="start"/>');
  expect(xml).toContain('<tie type="stop"/>');
  expect(xml).toContain('<fifths>1</fifths>');
  expect(xml).toContain('<accidental>natural</accidental>');
  expect(xml.match(/<sound tempo="\d+"\/>/gu)).toEqual([
    '<sound tempo="120"/>',
    '<sound tempo="90"/>',
  ]);
  expect(xml).not.toContain('[V:');
});

it('uses the assigned instrument, preserves dotted and sixteenth lengths and writes full-measure rests', () => {
  const source = createInitialCanonicalAbc().replace(
    '[V:track.drums] z4',
    '[V:track.drums] C3/2 D/2 E/4 F/4 G/2 A',
  );
  const config = patchTrackSound(DEFAULT_SOUND_CONFIG, 'track.drums', {
    presetId: 'cello',
  });
  const xml = musicXml(
    compileComposition(canonicalizeExternalAbc(source), config),
  );
  expect(xml).toContain('<part-name>01 Cello</part-name>');
  expect(xml).toContain('<midi-program>43</midi-program>');
  expect(xml).not.toContain('<unpitched>');
  expect(xml).toContain('<type>quarter</type><dot/>');
  expect(
    xml.match(/<duration>240<\/duration><type>16th<\/type>/gu),
  ).toHaveLength(2);
  expect(xml.match(/<rest measure="yes"\/>/gu)).toHaveLength(5);
});
