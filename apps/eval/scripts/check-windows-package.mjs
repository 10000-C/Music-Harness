import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { _electron } from 'playwright-core';

const version = process.argv[2];
assert.ok(version, 'Pass the expected release version');
const home = await mkdtemp(join(tmpdir(), 'lie-package-'));
try {
  const app = await _electron.launch({
    executablePath: resolve('apps/workstation/release/win-unpacked/lie.exe'),
    args: [`--user-data-dir=${join(home, 'profile')}`],
    cwd: home,
    env: { ...process.env, AGENT_MUSIC_HOME: home },
    timeout: 45000,
  });
  try {
    const page = await app.firstWindow();
    await page.locator('.project-empty-state__secondary:enabled').waitFor();
    assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
    assert.equal(await app.evaluate(({ app }) => app.getVersion()), version);
    assert.equal(await app.evaluate(({ app }) => app.getName()), 'lie');
    assert.equal(await page.title(), 'lie');
    await page.getByRole('img', { name: 'lie', exact: true }).waitFor();
    // An empty profile must report signed-out, not a missing native executable.
    const account = await page.evaluate(() =>
      globalThis.agentMusic.codexAccount('status'),
    );
    assert.equal(account.status, 'signed-out', account.message);
  } finally {
    await app.close();
  }
} finally {
  await rm(home, { recursive: true, force: true, maxRetries: 5 });
}
