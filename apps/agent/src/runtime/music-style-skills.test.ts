import { expect, it } from 'vitest';
import { musicStyleContext } from './music-style-skills.js';

it('only loads requested packaged style guides, without shell or arbitrary paths', async () => {
  expect(await musicStyleContext('Shoegaze, Midwest Emo')).toContain(
    '# Shoegaze Style Guide',
  );
  expect(await musicStyleContext('Midwest Emo')).toMatch(/Midwest Emo/i);
  expect(await musicStyleContext('an unrelated paragraph ../SKILL.md')).toBe(
    '',
  );
});
