import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextVersion } from './windows-version.mjs';

test('uses the configured version for a first release or explicit bump', () => {
  assert.equal(nextVersion('0.1.0', [], []), '0.1.0');
  assert.equal(nextVersion('0.2.0', ['v0.1.9'], []), '0.2.0');
});

test('increments the highest stable patch numerically, ignoring unrelated tags', () => {
  assert.equal(nextVersion('0.1.0', ['v0.1.0'], []), '0.1.1');
  assert.equal(
    nextVersion('0.1.0', ['v0.1.10', 'v0.1.9', 'v1.0.0-rc.1', 'demo'], []),
    '0.1.11',
  );
});

test('a rerun cannot publish a second version for a tagged commit', () => {
  assert.equal(nextVersion('0.1.0', ['v0.1.1'], ['v0.1.1']), null);
  assert.throws(() => nextVersion('not-a-version', [], []));
});
