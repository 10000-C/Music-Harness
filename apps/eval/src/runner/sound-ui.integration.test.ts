import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { DesktopDriver } from './desktop-driver.js';
import { ScriptedProvider } from './scripted-provider.js';

it('previews an empty track, stages and compares sound-only edits and continues a ready candidate via Codex', async () => {
  const home = await mkdtemp(join(tmpdir(), 'studio-sound-ui-'));
  const project = join(home, 'acoustic');
  const operationId = '45001000-0000-4311-8155-000000000019';
  const trackId = 'track.guitar';
  const provider = new ScriptedProvider([
    {
      kind: 'tool',
      name: 'listSoundOptions',
      args: { trackId },
      envelopeFromLastTask: false,
    },
    {
      kind: 'tool',
      name: 'submitGenerationPlan',
      args: {
        operationId,
        summary: 'Warm nylon guitar only',
        soundOnly: true,
        scope: { type: 'wholeProject', trackIds: [trackId] },
      },
      envelopeFromLastTask: false,
    },
    { kind: 'pollOperation', operationId },
    {
      kind: 'tool',
      name: 'getTrackSound',
      args: { trackId },
      envelopeFromLastTask: true,
    },
    {
      kind: 'tool',
      name: 'updateTrackSound',
      args: { trackId, presetId: 'nylon-guitar', brightness: 42 },
      envelopeFromLastTask: true,
    },
    {
      kind: 'tool',
      name: 'updateTrackMix',
      args: { trackId, volume: 80 },
      envelopeFromLastTask: true,
    },
    {
      kind: 'tool',
      name: 'updateTrackMix',
      args: { trackId, volume: 80 },
      envelopeFromLastTask: true,
    },
    {
      kind: 'tool',
      name: 'finishTask',
      args: {},
      envelopeFromLastTask: 'flat',
    },
    { kind: 'text', text: 'Guitar sound ready.' },
  ]);
  const driver = await DesktopDriver.launch(home);
  const page = await driver.app.firstWindow();
  const captures = process.env.AGENT_MUSIC_UI_CAPTURES;
  const capture = async (name: string) => {
    if (captures)
      await page.screenshot({ path: join(captures, `${name}.png`) });
  };
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true });
  const slider = (name: string) =>
    page.getByRole('slider', { name, exact: true });
  try {
    page.setDefaultTimeout(30000);
    expect(
      await driver.settings({
        provider: 'custom',
        baseUrl: await provider.start(),
        apiKey: 'fixture',
        model: 'test-sound',
      }),
    ).toEqual({ ok: true });
    await driver.app.evaluate(({ dialog }, path) => {
      Object.defineProperty(dialog, 'showOpenDialog', {
        value: () => Promise.resolve({ canceled: false, filePaths: [path] }),
      });
    }, project);
    await button('Create Project').click();
    await page.getByText(/^Session ·/).waitFor();
    await button('Show Guitar sound').click();
    const original = await readFile(join(project, 'composition.abc'), 'utf8');
    const current = await driver.current();
    await button('Choose preset: Clean Guitar').click();
    await capture('presets');
    const search = page.getByRole('searchbox', { name: 'Search presets' });
    await search.fill('steel');
    await search.press('Enter');
    await button('Choose preset: Steel Guitar').waitFor();
    await button('Preview').click();
    await expect
      .poll(
        () =>
          driver.app.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows().some((w) =>
              w.webContents.isCurrentlyAudible(),
            ),
          ),
        { timeout: 3500, interval: 40 },
      )
      .toBe(true);
    await slider('Volume').press('ArrowLeft');
    expect(await slider('Volume').inputValue()).toBe('99');
    await driver.app.evaluate(({ dialog, BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      if (!window) throw new Error('Missing studio window');
      Object.defineProperty(dialog, 'showMessageBoxSync', {
        configurable: true,
        value: () => {
          window.setTitle('Keep sound draft');
          return 0;
        },
      });
      window.close();
    });
    await expect
      .poll(
        () =>
          driver.app.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows()[0]?.getTitle(),
          ),
        { timeout: 5000 },
      )
      .toBe('Keep sound draft');
    expect(await slider('Volume').inputValue()).toBe('99');
    await button('Undo draft').click();
    expect(await slider('Volume').inputValue()).toBe('100');
    await button('Choose preset: Clean Guitar').waitFor();
    await slider('Pan').press('ArrowRight');
    await button('Save as candidate').click();
    await page.getByText('Candidate · Preview', { exact: true }).waitFor();
    await page
      .locator('.candidate-sound-diff')
      .getByText(/pan 64 → 65/)
      .waitFor();
    expect((await driver.current()).revision).toBe(current.revision);
    await button('Current').click();
    await expect.poll(() => slider('Pan').inputValue()).toBe('64');
    await button('Candidate').click();
    await expect.poll(() => slider('Pan').inputValue()).toBe('65');
    await slider('Pan').press('ArrowRight');
    await button('Update candidate').click();
    await page
      .locator('.candidate-sound-diff')
      .getByText(/pan 64 → 66/)
      .waitFor();
    await page
      .getByRole('textbox', { name: 'Message Music Harness' })
      .fill('Switch just the guitar to nylon and lower volume by 20%.');
    await button('Send musical request').click();
    await page.getByText('Guitar sound ready.', { exact: true }).waitFor();
    await page
      .locator('.candidate-sound-diff')
      .getByText(/Clean Guitar → Nylon Guitar/)
      .waitFor();
    await button('Choose preset: Nylon Guitar').waitFor();
    expect(await slider('Volume').inputValue()).toBe('80');
    expect(await slider('Brightness').inputValue()).toBe('42');
    expect(await slider('Pan').inputValue()).toBe('66');
    await capture('review');
    await button('Apply to Current').click();
    await page
      .getByRole('group', { name: 'Candidate audition' })
      .waitFor({ state: 'detached' });
    await page.getByText('Current · Clean', { exact: true }).waitFor();
    await page
      .getByRole('button', {
        name: 'Choose preset: Nylon Guitar',
        disabled: false,
      })
      .waitFor();
    const accepted = await driver.current();
    expect(accepted.revision).not.toBe(current.revision);
    expect(accepted.midiDocument.tracks).toEqual(current.midiDocument.tracks);
    expect(accepted.soundConfig?.tracks['track.guitar']).toEqual({
      presetId: 'nylon-guitar',
      volume: 80,
      brightness: 42,
      pan: 66,
    });
    expect(await readFile(join(project, 'composition.abc'), 'utf8')).toBe(
      original,
    );
    await button('Choose preset: Nylon Guitar').click();
    await button('Clean Guitar').click();
    await button('Save as candidate').click();
    await page.getByText('Candidate · Preview', { exact: true }).waitFor();
    await button('Discard').click();
    await page
      .getByRole('group', { name: 'Candidate audition' })
      .waitFor({ state: 'detached' });
    await button('Choose preset: Nylon Guitar').waitFor();
    expect((await driver.current()).revision).toBe(accepted.revision);
  } catch (error) {
    await capture('failure');
    console.error((await page.locator('body').innerText()).slice(-980));
    throw error;
  } finally {
    await provider.stop();
    await driver.close();
    await rm(home, { recursive: true, force: true, maxRetries: 10 });
  }
});
