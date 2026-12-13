import { expect, it, vi } from 'vitest';
import { createSkillLibrary } from './skill-library.js';

const library = createSkillLibrary();
it.each([
  ['Post Rock, crescendo, layered guitars', 'post-rock'],
  ['后摇，逐渐进入高潮', 'post-rock'],
  ['盯鞋音墙', 'shoegaze'],
  ['MIDWEST_EMO', 'midwest-emo'],
  ['重金属', 'metal'],
  ['流行', 'pop'],
  ['Hip-Hop', 'rap'],
])('finds the relevant metadata for %s', async (query, slug) => {
  const { skills } = await library.searchSkills(query);
  expect(skills[0]?.skillId).toBe(`style.${slug}`);
});

it('separates discovery, workflow and reference text for all six built-in skills', async () => {
  const { skills } = await library.searchSkills();
  expect(skills).toHaveLength(6);
  for (const item of skills) {
    expect(Object.keys(item).sort()).toEqual([
      'description',
      'name',
      'skillId',
      'tags',
    ]);
    const skill = await library.getSkill(item.skillId);
    expect(skill.instructions).toContain('## Workflow');
    expect(skill.instructions).toContain('getSkillReference');
    expect(skill.instructions).toContain(`"skillId":"${item.skillId}"`);
    expect(skill.instructions).not.toContain('music_style_reference');
    expect(skill.references[0]?.referenceId).toBe('style-guide');
    const guide = await library.getSkillReference(item.skillId, 'style-guide');
    expect(guide.content).toContain(`# ${item.name} Style Guide`);
    expect(skill.instructions).not.toContain(guide.content);
  }
  expect(await library.searchSkills('nonexistent-genre-xyz')).toEqual({
    skills: [],
  });
});

it('keeps other styles discoverable when a manifest is absent or mislabeled', async () => {
  const skills = createSkillLibrary((slug) =>
    Promise.resolve(
      slug === 'metal'
        ? ''
        : `---\nname: pop\ndescription: Pop arranging\n---\nWorkflow`,
    ),
  );
  expect(
    (await skills.searchSkills()).skills.map((skill) => skill.skillId),
  ).toEqual(['style.pop']);
  await expect(skills.getSkill('style.rap')).rejects.toMatchObject({
    code: 'SKILL_UNAVAILABLE',
  });
});

it('never turns IDs into arbitrary paths and isolates unavailable references', async () => {
  const read = vi.fn((slug: string, file: string) =>
    file === 'SKILL.md'
      ? Promise.resolve(`---\nname: ${slug}\ndescription: fixture\n---\nSteps`)
      : Promise.reject(new Error('ENOENT: private/path')),
  );
  const skills = createSkillLibrary(read);
  await expect(skills.getSkill('../post-rock')).rejects.toMatchObject({
    code: 'SKILL_NOT_FOUND',
  });
  await expect(
    skills.getSkillReference('style.post-rock', '../other'),
  ).rejects.toMatchObject({ code: 'REFERENCE_NOT_FOUND' });
  expect(read).not.toHaveBeenCalled();
  await skills.searchSkills('post-rock');
  await skills.getSkill('style.post-rock');
  expect(read.mock.calls.every(([, file]) => file === 'SKILL.md')).toBe(true);
  await expect(
    skills.getSkillReference('style.post-rock', 'style-guide'),
  ).rejects.toMatchObject({
    code: 'SKILL_UNAVAILABLE',
    message:
      'This skill document is unavailable. Choose another skill or continue without it.',
  });
  await expect(skills.getSkill('style.pop')).resolves.toMatchObject({
    instructions: 'Steps',
  });
});
