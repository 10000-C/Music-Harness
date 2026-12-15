import { expect, it } from 'vitest';
import {
  canonicalizeExternalAbc,
  compileComposition,
  createInitialCanonicalAbc,
} from '../src/core/composition/index.js';
import { musicXml } from '../src/core/export/musicxml.js';
import { engraveScore } from '../src/renderer/export/engrave-score.js';

it('engraves every measure of a long six-part score across A4 pages', async () => {
  const source = createInitialCanonicalAbc().replaceAll(
    'z4 |',
    Array(48).fill('C D E F |').join(' '),
  );
  const pages = await engraveScore(
    musicXml(compileComposition(canonicalizeExternalAbc(source))),
  );
  expect(pages.length).toBeGreaterThan(1);
  const svg = (await Promise.all(pages.map((page) => page.text()))).join('');
  expect(svg.match(/class="measure"/gu)).toHaveLength(48);
  expect(svg.match(/class="staff"/gu)).toHaveLength(48 * 6);
  expect(svg).toContain('01 Drums');
  expect(svg).toContain('06 Flute');
  expect(svg).not.toContain('[V:');
}, 30000);
