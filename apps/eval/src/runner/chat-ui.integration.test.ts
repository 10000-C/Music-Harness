import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { evalCaseSchema } from '../domain/index.js';
import { DesktopDriver } from './desktop-driver.js';
import { ScriptedProvider } from './scripted-provider.js';

it('shows live Music MCP activity while generating a candidate without adding tool data to chat', async () => {
  const fixture = evalCaseSchema.parse(
    JSON.parse(
      await readFile(
        new URL(
          '../../suites/smoke/generation-one-bar/case.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ),
  );
  if (!fixture.script) throw new Error('Missing generation script');
  let releaseReply!: () => void;
  const beforeText = new Promise<void>((resolve) => {
    releaseReply = resolve;
  });
  const provider = new ScriptedProvider(fixture.script, beforeText);
  const home = await mkdtemp(join(tmpdir(), 'music-chat-ui-'));
  const driver = await DesktopDriver.launch(home);
  try {
    const endpoint = await provider.start();
    expect(
      await driver.settings({
        provider: 'custom',
        baseUrl: endpoint,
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
      join(home, 'drums'),
    );
    await page.getByRole('button', { name: 'Create Project' }).click();
    await page.getByText(/^Session ·/).waitFor();
    const composer = page.getByRole('textbox', {
      name: 'Message Music Harness',
    });
    await composer.fill('Create a one-bar drum groove.');
    await page.getByRole('button', { name: 'Send musical request' }).click();
    const activity = page.getByRole('region', { name: 'Agent activity' });
    await activity.getByText('MCP · finishTask').waitFor();
    expect(await activity.innerText()).not.toContain('candidateId');
    expect(
      await activity
        .locator('.agent-progress__wave i')
        .first()
        .evaluate((el) => getComputedStyle(el).animationName),
    ).toBe('agent-wave');
    const directory = process.env.AGENT_MUSIC_UI_CAPTURES;
    if (directory)
      await page
        .locator('.agent-panel')
        .screenshot({ path: join(directory, 'chat.png') });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(
      await activity
        .locator('.agent-progress__wave i')
        .first()
        .evaluate((el) => getComputedStyle(el).animationName),
    ).toBe('none');
    releaseReply();
    await page.getByText('The one-bar drum groove is ready.').waitFor();
    expect(await activity.count()).toBe(0);
    expect(
      await page.locator('.agent-chat__messages').innerText(),
    ).not.toContain('finishTask');
    const calls = (await driver.events()).flatMap((item) =>
      item.kind === 'agent' && item.value.type === 'agent.toolStatus'
        ? [item.value.status]
        : [],
    );
    expect(calls).toContain('running');
    expect(calls.at(-1)).toBe('succeeded');
  } finally {
    await provider.stop();
    await driver.close();
    await rm(home, { recursive: true, force: true, maxRetries: 10 });
  }
});
