import { readFile } from 'node:fs/promises';

const styles = [
  'shoegaze',
  'midwest-emo',
  'metal',
  'post-rock',
  'pop',
  'rap',
] as const;

// Codex has no shell access. Only inject guides from the packaged allowlist.
export async function musicStyleContext(text: string): Promise<string> {
  const matches = styles.filter((style) =>
    new RegExp(`\\b${style.replace('-', '[- ]')}\\b`, 'i').test(text),
  );
  const guides = await Promise.all(
    matches.map((style) =>
      readFile(
        new URL(
          `../../../../music-style-skills/${style}/references/style-guide.md`,
          import.meta.url,
        ),
        'utf8',
      ),
    ),
  );
  return guides.join('\n');
}
