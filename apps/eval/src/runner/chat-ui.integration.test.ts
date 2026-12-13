import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { evalCaseSchema } from '../domain/index.js';
import { DesktopDriver } from './desktop-driver.js';
import { ScriptedProvider } from './scripted-provider.js';

it('shows MCP progress and lets the user audition, switch and discard the generated candidate', async () => {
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
    await composer.fill('Create a one-bar Post Rock drum groove.');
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
    // Core has staged the music, but Codex has not yet sent its final reply.
    await page.getByRole('button', { name: 'Apply to Current' }).waitFor();
    expect(await composer.isEnabled()).toBe(true);
    await composer.click();
    await page.keyboard.insertText('下一段加一点吉他');
    await page.keyboard.press('Control+Enter');
    expect(await composer.inputValue()).toBe('下一段加一点吉他');
    expect(
      await page.getByRole('button', { name: 'Stop task' }).isVisible(),
    ).toBe(true);
    releaseReply();
    await page.getByText('The one-bar drum groove is ready.').waitFor();
    expect(await activity.count()).toBe(0);
    expect(await composer.inputValue()).toBe('下一段加一点吉他');
    expect(
      await page
        .getByRole('button', { name: 'Send musical request' })
        .isEnabled(),
    ).toBe(true);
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

    const last = (await driver.events())
      .filter((e) => e.kind === 'candidate')
      .at(-1);
    const ref = last?.value.candidatePlaybackSnapshot;
    if (!last || !ref) throw new Error('no snapshot');
    const snapshot = await driver.snapshot(last.value.projectId, {
      kind: 'candidate',
      ...ref,
    });
    expect(
      snapshot.midiDocument.tracks.find(
        (track) => track.trackId === 'track.drums',
      )?.notes,
    ).toHaveLength(1);
    const audible = () =>
      driver.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((window) =>
          window.webContents.isCurrentlyAudible(),
        ),
      );
    await page.locator('.arrangement-map').waitFor();
    const audition = page.getByRole('group', { name: 'Candidate audition' });
    const candidate = audition.getByRole('button', {
      name: 'Candidate',
      exact: true,
    });
    const current = audition.getByRole('button', {
      name: 'Current',
      exact: true,
    });
    const drums = page
      .locator('.arrangement-map__clip')
      .filter({ hasText: 'Drums' });
    await current.waitFor();
    expect(await current.getAttribute('aria-pressed')).toBe('true');
    expect(await drums.count()).toBe(0);
    await candidate.click();
    await expect
      .poll(() => candidate.getAttribute('aria-pressed'), { timeout: 5000 })
      .toBe('true');
    await drums.waitFor();
    for (const [track, preset] of Object.entries({
      Drums: 'Standard Kit',
      Bass: 'Fingered Bass',
      Guitar: 'Clean Guitar',
      Piano: 'Grand Piano',
      Strings: 'String Ensemble',
      Flute: 'Flute',
    })) {
      await page.getByRole('button', { name: `Show ${track} sound` }).click();
      await page
        .locator('.tone-console__profile')
        .getByText(preset, { exact: true })
        .waitFor();
    }
    if (directory)
      await page.screenshot({ path: join(directory, 'candidate.png') });
    const playhead = page.locator('.arrangement-map__playhead');
    const start = await playhead.getAttribute('style');
    expect(await audible()).toBe(false);
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await page.getByRole('button', { name: 'Pause', exact: true }).waitFor();
    await expect.poll(audible, { timeout: 3500, interval: 45 }).toBe(true);
    await expect.poll(() => playhead.getAttribute('style')).not.toBe(start);
    await page.getByRole('button', { name: 'Stop playback' }).click();
    await current.click();
    await drums.waitFor({ state: 'detached' });
    expect(await current.getAttribute('aria-pressed')).toBe('true');
    await candidate.click();
    await drums.waitFor();
    await page.getByRole('button', { name: 'Discard', exact: true }).click();
    await audition.waitFor({ state: 'detached' });
    await drums.waitFor({ state: 'detached' });
    await page
      .getByRole('button', { name: 'Play', exact: true, disabled: false })
      .waitFor();
  } finally {
    await provider.stop();
    await driver.close();
    await rm(home, { recursive: true, force: true, maxRetries: 10 });
  }
});
