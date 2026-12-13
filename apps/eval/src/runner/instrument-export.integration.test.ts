import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { evalCaseSchema } from '../domain/index.js';
import { DesktopDriver } from './desktop-driver.js';
import { ScriptedProvider } from './scripted-provider.js';

it('exports an audible stereo mix from the accepted arrangement in the packaged desktop', async () => {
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
  const provider = new ScriptedProvider(fixture.script);
  const home = await mkdtemp(join(tmpdir(), 'music-instrument-export-'));
  const wav = join(home, 'studio.wav');
  const midi = join(home, 'studio.mid');
  const driver = await DesktopDriver.launch(home);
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
      ({ dialog }, paths) => {
        Object.defineProperty(dialog, 'showOpenDialog', {
          value: () =>
            Promise.resolve({ canceled: false, filePaths: [paths.project] }),
        });
        const destinations = [paths.midi, paths.wav];
        Object.defineProperty(dialog, 'showSaveDialog', {
          value: () =>
            Promise.resolve({
              canceled: false,
              filePath: destinations.shift(),
            }),
        });
      },
      { project: join(home, 'song'), wav, midi },
    );
    await page.getByRole('button', { name: 'Create Project' }).click();
    await page.getByText(/^Session ·/).waitFor();
    await page
      .getByRole('textbox', { name: 'Message Music Harness' })
      .fill('Add drums');
    await page.getByRole('button', { name: 'Send musical request' }).click();
    await page.getByText('The one-bar drum groove is ready.').waitFor();
    await page.getByRole('button', { name: 'Apply to Current' }).click();
    await page
      .getByRole('group', { name: 'Candidate audition' })
      .waitFor({ state: 'detached' });
    await page
      .locator('.arrangement-map__clip')
      .filter({ hasText: 'Drums' })
      .waitFor();
    const button = (name: string) =>
      page.getByRole('button', { name, exact: true });
    await button('Show Drums sound · Track 01').click();
    await button('Choose preset: Standard Kit').waitFor();
    await button('Play').click();
    await button('Pause').waitFor();
    await button('Next preset').click();
    await button('Choose preset: Room Kit').waitFor();
    const slider = page.getByRole('slider', { name: 'Volume', exact: true });
    const bounds = await slider.boundingBox();
    if (!bounds) throw new Error('Missing volume control');
    const y = bounds.y + bounds.height / 2;
    await page.mouse.move(bounds.x + bounds.width * 0.78, y);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width * 0.56, y, { steps: 5 });
    await page.mouse.up();
    const volume = Number(await slider.inputValue());
    expect(volume).toBeLessThan(90);
    expect(volume).toBeGreaterThan(55);
    expect(await button('Pause').isVisible()).toBe(true);
    await button('Stop playback').click();
    const before = await driver.current();
    expect(before.soundConfig?.tracks['track.drums'].presetId).toBe(
      'standard-kit',
    );
    await button('Track effects').click();
    await page
      .getByLabel('Add effect', { exact: true })
      .selectOption('delay@1');
    await page.getByRole('slider', { name: 'Time', exact: true }).press('End');
    await page
      .getByRole('slider', { name: 'Feedback', exact: true })
      .press('End');
    await button('Track effects').click();
    await button('Save as candidate').click();
    await page.getByText('Candidate · Preview', { exact: true }).waitFor();
    await button('Apply to Current').click();
    const composer = page.getByRole('textbox', {
      name: 'Message Music Harness',
    });
    expect(await composer.isEnabled()).toBe(true);
    await composer.click();
    await page.keyboard.insertText('Keep this groove');
    await page.getByText('Current · Clean', { exact: true }).waitFor();
    await page
      .getByRole('button', { name: 'Choose preset: Room Kit', disabled: false })
      .waitFor();
    expect(await composer.evaluate((el) => document.activeElement === el)).toBe(
      true,
    );
    await page.keyboard.insertText(' and add bass.');
    expect(await composer.inputValue()).toBe('Keep this groove and add bass.');
    expect(await button('Send musical request').isEnabled()).toBe(true);
    await composer.clear();
    const after = await driver.current();
    expect(after.soundConfig?.tracks['track.drums']).toMatchObject({
      presetId: 'room-kit',
      effects: [{ id: 'delay@1', params: { time: 1000, feedback: 75 } }],
      volume,
    });
    expect(after.midiDocument.tracks).toEqual(before.midiDocument.tracks);
    expect(after.midiDocument.fileBytes).not.toEqual(
      before.midiDocument.fileBytes,
    );
    await button('Project actions').click();
    await page.getByRole('menuitem', { name: 'Close Project' }).click();
    await button('Open Project').click();
    await button('Show Drums sound · Track 01').click();
    await page
      .getByRole('button', { name: 'Choose preset: Room Kit', disabled: false })
      .waitFor();
    expect(Number(await slider.inputValue())).toBe(volume);
    await button('Track effects').click();
    expect(
      await page
        .getByRole('slider', { name: 'Feedback', exact: true })
        .inputValue(),
    ).toBe('75');
    await button('Export Current').click();
    for (const title of ['Standard MIDI', 'Full mix WAV']) {
      const format = page
        .locator('.export-current__format')
        .filter({ hasText: title });
      await format.getByRole('button', { name: 'Choose destination' }).click();
      await format.getByRole('button', { name: 'Start Export' }).click();
      await format.getByText(/Status: (Completed|Failed)/).waitFor();
      expect(await format.innerText()).toContain('Status: Completed');
    }
    expect(Array.from(await readFile(midi))).toEqual(
      (await driver.current()).midiDocument.fileBytes,
    );
    const bytes = await readFile(wav);
    expect(bytes.toString('ascii', 0, 4)).toBe('RIFF');
    expect(bytes.readUInt16LE(22)).toBe(2);
    expect(bytes.readUInt32LE(24)).toBe(44100);
    expect(bytes.readUInt32LE(40)).toBeGreaterThanOrEqual(44100 * 4 * 2);
    expect(bytes.subarray(44).some((sample) => sample !== 0)).toBe(true);
    // The old export path cannot contain audio more than two seconds past the score.
    expect(
      bytes.subarray(44 + 5 * 44100 * 4).some((sample) => sample !== 0),
    ).toBe(true);
  } finally {
    await provider.stop();
    await driver.close();
    await rm(home, { recursive: true, force: true, maxRetries: 10 });
  }
});
