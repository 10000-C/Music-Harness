import { readFile } from 'node:fs/promises';

// IDs come from this catalog, never from a project, the user's Codex home or a filesystem scan.
export const styleSkills = [
  {
    slug: 'post-rock',
    name: 'Post-Rock',
    tags: ['后摇', '器乐摇滚', '渐强', 'crescendo', 'cinematic', 'motif'],
  },
  {
    slug: 'shoegaze',
    name: 'Shoegaze',
    tags: ['盯鞋', '瞪鞋', '音墙', 'wall of sound', 'dream pop', 'fuzz'],
  },
  {
    slug: 'midwest-emo',
    name: 'Midwest Emo',
    tags: [
      '中西部情绪摇滚',
      '中西部emo',
      '数学摇滚',
      'math rock',
      'twinkly',
      'interlocking guitars',
    ],
  },
  {
    slug: 'metal',
    name: 'Metal',
    tags: ['金属', '重金属', 'riff', 'metalcore', 'thrash'],
  },
  { slug: 'pop', name: 'Pop', tags: ['流行', '副歌', 'hook', 'songwriting'] },
  {
    slug: 'rap',
    name: 'Rap / Hip-Hop',
    tags: ['说唱', '嘻哈', 'hip hop', 'trap', 'boom bap', 'drill', 'flow'],
  },
] as const;

type Style = (typeof styleSkills)[number];
type DocumentName = 'SKILL.md' | 'references/style-guide.md';
type ReadDocument = (
  slug: Style['slug'],
  file: DocumentName,
) => Promise<string>;

export class SkillError extends Error {
  constructor(
    readonly code:
      'SKILL_NOT_FOUND' | 'REFERENCE_NOT_FOUND' | 'SKILL_UNAVAILABLE',
    message: string,
  ) {
    super(message);
  }
}

// Electron replaces this constant at build time. Source-mode CLI and tests read the same Markdown directly.
declare const __MUSIC_SKILL_FILES__:
  Readonly<Record<string, string>> | undefined;
const readDocument: ReadDocument = async (slug, file) => {
  const key = `${slug}/${file}`;
  if (typeof __MUSIC_SKILL_FILES__ !== 'undefined')
    return __MUSIC_SKILL_FILES__[key] ?? '';
  return readFile(
    new URL(`../../../../../music-style-skills/${key}`, import.meta.url),
    'utf8',
  );
};

function findStyle(skillId: string) {
  const skill = styleSkills.find((item) => `style.${item.slug}` === skillId);
  if (!skill)
    throw new SkillError(
      'SKILL_NOT_FOUND',
      'Unknown skillId. Use searchSkills to find an available skill.',
    );
  return skill;
}

const normalize = (value: string) =>
  value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
function relevance(skill: Style, description: string, query: string) {
  if (!query) return 1;
  const name = normalize(skill.slug);
  const aliases = [name, ...skill.tags.map(normalize)];
  const words = new Set(
    normalize(`${skill.name} ${description} ${skill.tags.join(' ')}`).split(
      ' ',
    ),
  );
  const terms = query
    .split(' ')
    .filter(
      (term) =>
        term.length > 2 &&
        !['the', 'and', 'for', 'with', 'style', 'music'].includes(term),
    );
  const phrase = aliases.some((alias) =>
    /\p{Script=Han}/u.test(alias)
      ? query.includes(alias)
      : ` ${query} `.includes(` ${alias} `),
  );
  return (
    (name === query ? 100 : phrase ? 50 : 0) +
    terms.filter((term) => words.has(term)).length
  );
}

export function createSkillLibrary(read: ReadDocument = readDocument) {
  async function load(skill: Style, file: DocumentName) {
    const content = await read(skill.slug, file).catch(() => undefined);
    if (!content?.trim())
      throw new SkillError(
        'SKILL_UNAVAILABLE',
        'This skill document is unavailable. Choose another skill or continue without it.',
      );
    return content.trim();
  }
  async function manifest(skill: Style) {
    const text = await load(skill, 'SKILL.md');
    const [, slug, description, instructions] =
      /^---\r?\nname: ([\w-]+)\r?\ndescription: ([^\r\n]+)\r?\n---\r?\n([\s\S]+)$/u.exec(
        text,
      ) ?? [];
    if (slug !== skill.slug || !description?.trim() || !instructions?.trim())
      throw new SkillError(
        'SKILL_UNAVAILABLE',
        'Invalid built-in skill manifest. Continue without this skill.',
      );
    return {
      metadata: {
        skillId: `style.${slug}`,
        name: skill.name,
        description: description.trim(),
        tags: skill.tags,
      },
      instructions: instructions.trim(),
    };
  }
  return {
    async searchSkills(query = '') {
      const normalized = normalize(query);
      const matches = await Promise.all(
        styleSkills.map(async (skill) => {
          try {
            const { metadata } = await manifest(skill);
            return {
              metadata,
              score: relevance(skill, metadata.description, normalized),
            };
          } catch (error) {
            if (error instanceof SkillError) return undefined;
            throw error;
          }
        }),
      );
      const skills = matches
        .flatMap((match) => (match && match.score > 0 ? [match] : []))
        .sort((a, b) => b.score - a.score)
        .map((item) => item.metadata);
      return { skills };
    },
    async getSkill(skillId: string) {
      const { metadata, instructions } = await manifest(findStyle(skillId));
      return {
        ...metadata,
        instructions,
        references: [
          { referenceId: 'style-guide', name: `${metadata.name} Style Guide` },
        ],
      };
    },
    async getSkillReference(skillId: string, referenceId: string) {
      const skill = findStyle(skillId);
      if (referenceId !== 'style-guide')
        throw new SkillError(
          'REFERENCE_NOT_FOUND',
          'Unknown referenceId. Use a reference returned by getSkill.',
        );
      return {
        skillId,
        referenceId,
        content: await load(skill, 'references/style-guide.md'),
      };
    },
  };
}
