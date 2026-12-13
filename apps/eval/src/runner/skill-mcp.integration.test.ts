import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { DesktopDriver } from './desktop-driver.js';
import { ScriptedProvider } from './scripted-provider.js';

it('lets Codex retrieve a bundled workflow and guide on demand without editing the project', async () => {
  const home = await mkdtemp(join(tmpdir(), 'music-skill-ui-'));
  const driver = await DesktopDriver.launch(home);
  const skillId = 'style.post-rock';
  const results: { name: string; result: unknown }[] = [];
  let release!: () => void;
  const waitForReview = new Promise<void>((resolve) => {
    release = resolve;
  });
  const provider = new ScriptedProvider(
    [
      {
        kind: 'tool',
        name: 'searchSkills',
        args: { query: '后摇' },
        envelopeFromLastTask: false,
      },
      {
        kind: 'tool',
        name: 'getSkill',
        args: { skillId },
        envelopeFromLastTask: false,
      },
      {
        kind: 'tool',
        name: 'getSkillReference',
        args: { skillId, referenceId: 'unavailable' },
        envelopeFromLastTask: false,
      },
      {
        kind: 'tool',
        name: 'getSkillReference',
        args: { skillId, referenceId: 'style-guide' },
        envelopeFromLastTask: false,
      },
      { kind: 'text', text: 'Develop a short motif by changing the register.' },
    ],
    waitForReview,
    (name, result) => {
      results.push({ name, result });
    },
  );
  try {
    expect(
      await driver.settings({
        provider: 'custom',
        baseUrl: await provider.start(),
        apiKey: 'test-fixture',
        model: 'scripted-eval-model',
      }),
    ).toEqual({ ok: true });
    const page = await driver.app.firstWindow();
    await driver.app.evaluate(
      ({ dialog }, path) => {
        Object.defineProperty(dialog, 'showOpenDialog', {
          value: () => Promise.resolve({ canceled: false, filePaths: [path] }),
        });
      },
      join(home, 'song'),
    );
    await page.getByRole('button', { name: 'Create Project' }).click();
    await page.getByText(/^Session ·/).waitFor();
    const original = await driver.current();
    await page
      .getByRole('textbox', { name: 'Message Music Harness' })
      .fill('Consult the post-rock skill for arrangement advice. Do not edit.');
    await page.getByRole('button', { name: 'Send musical request' }).click();
    const activity = page.getByRole('region', { name: 'Agent activity' });
    await expect.poll(() => results.length, { timeout: 30000 }).toBe(4);
    await activity.getByText('MCP · getSkillReference').last().waitFor();
    expect(await activity.innerText()).toContain('Read style guide');
    expect(results.map((item) => item.name)).toEqual([
      'searchSkills',
      'getSkill',
      'getSkillReference',
      'getSkillReference',
    ]);
    expect(results[0]?.result).toHaveProperty('skills.0.skillId', skillId);
    expect(results[0]?.result).not.toHaveProperty('skills.0.instructions');
    expect(results[1]?.result).toHaveProperty(
      'references.0.referenceId',
      'style-guide',
    );
    expect(results[1]?.result).toHaveProperty(
      'instructions',
      expect.stringContaining('# Post-Rock Arranging'),
    );
    expect(results[2]?.result).toHaveProperty('code', 'REFERENCE_NOT_FOUND');
    expect(results[3]?.result).toHaveProperty(
      'content',
      expect.stringContaining('# Post-Rock Style Guide'),
    );
    release();
    await page
      .getByText('Develop a short motif by changing the register.')
      .waitFor();
    expect((await driver.current()).revision).toBe(original.revision);
    expect(
      await page.getByRole('group', { name: 'Candidate audition' }).count(),
    ).toBe(0);
    expect(
      await page.locator('.agent-chat__messages').innerText(),
    ).not.toContain('# Post-Rock Style Guide');
  } finally {
    release();
    await provider.stop();
    await driver.close();
    await rm(home, { recursive: true, force: true, maxRetries: 10 });
  }
});
