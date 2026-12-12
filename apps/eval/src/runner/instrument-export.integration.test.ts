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
    await page.getByRole('button', { name: 'Export', exact: true }).click();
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
  } finally {
    await provider.stop();
    await driver.close();
    await rm(home, { recursive: true, force: true, maxRetries: 10 });
  }
});
