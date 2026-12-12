import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { DesktopDriver } from './desktop-driver.js';

it('assigns six guitars independently and restores instrument names from the accepted project', async () => {
  const home = await mkdtemp(join(tmpdir(), 'studio-slots-'));
  const project = join(home, 'six-guitars');
  const driver = await DesktopDriver.launch(home);
  const page = await driver.app.firstWindow();
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true });
  const instrument = page.getByRole('combobox', {
    name: 'Instrument',
    exact: true,
  });
  const rows = page.locator('.arrangement-map__identity');
  const guitars = page.getByRole('button', {
    name: /^Show Guitar sound · Track 0[1-6]$/,
  });
  try {
    await driver.app.evaluate(({ dialog }, path) => {
      Object.defineProperty(dialog, 'showOpenDialog', {
        value: () => Promise.resolve({ canceled: false, filePaths: [path] }),
      });
    }, project);
    await button('Create Project').click();
    await button('Show Drums sound · Track 01').waitFor();
    const abc = await readFile(join(project, 'composition.abc'), 'utf8');
    const original = await driver.current();
    for (let i = 0; i < 6; i++) {
      await rows.nth(i).click();
      await instrument.selectOption('Guitar');
      await page.getByRole('button', { name: /^Choose preset:/ }).click();
      const choices = page.getByRole('group', { name: 'Guitar presets' });
      expect(await choices.getByRole('button').count()).toBe(5);
      await choices
        .getByRole('button', {
          name: i === 1 ? 'Steel Guitar' : 'Nylon Guitar',
          exact: true,
        })
        .click();
    }
    expect(await guitars.count()).toBe(6);
    expect(await button('Show Drums sound · Track 01').count()).toBe(0);
    expect((await driver.current()).revision).toBe(original.revision);
    await rows.first().click();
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
    await button('Save as candidate').click();
    await page.getByText('Candidate · Preview', { exact: true }).waitFor();
    await button('Current').click();
    await button('Show Drums sound · Track 01').waitFor();
    await button('Candidate').click();
    await expect.poll(() => guitars.count()).toBe(6);
    await button('Apply to Current').click();
    await page
      .getByRole('button', {
        name: 'Choose preset: Nylon Guitar',
        disabled: false,
      })
      .waitFor();
    await page.getByText('Current · Clean', { exact: true }).waitFor();
    const accepted = await driver.current();
    expect(accepted.midiDocument.tracks.map((t) => t.channel)).toEqual([
      5, 0, 1, 2, 3, 4,
    ]);
    expect(
      accepted.midiDocument.tracks.map(
        (t) => accepted.soundConfig?.tracks[t.trackId].presetId,
      ),
    ).toEqual([
      'nylon-guitar',
      'steel-guitar',
      'nylon-guitar',
      'nylon-guitar',
      'nylon-guitar',
      'nylon-guitar',
    ]);
    expect(await readFile(join(project, 'composition.abc'), 'utf8')).toBe(abc);
    await button('Project actions').click();
    await page.getByRole('menuitem', { name: 'Close Project' }).click();
    await button('Open Project').click();
    await expect.poll(() => guitars.count(), { timeout: 15000 }).toBe(6);
    await rows.nth(1).click();
    await button('Choose preset: Steel Guitar').waitFor();
    if (process.env.AGENT_MUSIC_UI_CAPTURES)
      await page.screenshot({
        path: join(process.env.AGENT_MUSIC_UI_CAPTURES, 'six-guitars.png'),
      });
  } finally {
    await driver.close();
    await rm(home, { recursive: true, force: true, maxRetries: 10 });
  }
});
