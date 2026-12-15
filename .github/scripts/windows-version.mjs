import { execFileSync } from 'node:child_process';
import console from 'node:console';
import process from 'node:process';
import { appendFileSync, readFileSync } from 'node:fs';

const stable = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;

export function nextVersion(base, tags, headTags) {
  if (!stable.test(`v${base}`))
    throw new Error('Expected a stable workstation version');
  if (headTags.some((tag) => stable.test(tag))) return null;
  const latest = tags
    .filter((tag) => stable.test(tag))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    .at(-1);
  if (!latest || latest.localeCompare(`v${base}`, 'en', { numeric: true }) < 0)
    return base;
  const [major, minor, patch] = latest.slice(1).split('.');
  return `${major}.${minor}.${Number(patch) + 1}`;
}

if (import.meta.main) {
  const { version: base } = JSON.parse(
    readFileSync('apps/workstation/package.json', 'utf8'),
  );
  const tags = (...args) =>
    execFileSync('git', ['tag', '--list', ...args], { encoding: 'utf8' })
      .trim()
      .split(/\r?\n/u);
  const version = nextVersion(base, tags(), tags('--points-at', 'HEAD'));
  console.log(
    version
      ? `Windows release v${version}`
      : 'This commit already has a release tag.',
  );
  appendFileSync(process.env.GITHUB_OUTPUT, `version=${version ?? ''}\n`);
}
