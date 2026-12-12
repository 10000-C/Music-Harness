import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect } from 'vitest';
import { DesktopDriver } from './desktop-driver.js';

it('changes providers before opening a project and preserves both profiles on reload', async () => {
  const home = await mkdtemp(join(tmpdir(), 'music-provider-ui-'));
  const driver = await DesktopDriver.launch(home);
  try {
    const page = await driver.app.firstWindow();
    const dialog = page.getByRole('dialog');
    const trigger = page.locator('.project-provider');
    const select = async (label: string) =>
      dialog.locator('label').filter({ hasText: label }).click();
    const save = async () => {
      await dialog.getByText('Save Changes').click();
      await dialog.waitFor({ state: 'hidden' });
    };
    const capture = async (name: string) => {
      const directory = process.env.AGENT_MUSIC_UI_CAPTURES;
      if (directory)
        await dialog.screenshot({
          path: join(directory, `${name}.png`),
          animations: 'disabled',
        });
    };
    await trigger.filter({ hasText: 'Sign in to Codex' }).click();
    await dialog.getByText('Signed out', { exact: true }).waitFor();
    await capture('account');
    await select('Custom API');
    await capture('custom');
    await page.locator('#setting-base-url').fill('http://127.0.0.1:29999/v1');
    await page.locator('#setting-api-key').fill('fixture-secret');
    await page.locator('#setting-model').fill('test-model');
    await save();
    await trigger.click();
    await select('Local Model');
    expect(await page.locator('#setting-base-url').inputValue()).toBe(
      'http://127.0.0.1:11434/v1',
    );
    await select('LM Studio');
    await page.locator('#setting-model').fill('local-model');
    await capture('local');
    await save();
    await page.reload();
    await trigger.filter({ hasText: 'LM Studio' }).click();
    await select('Custom API');
    expect(await page.locator('#setting-api-key').inputValue()).toBe('');
    expect(await page.locator('#setting-model').inputValue()).toBe(
      'test-model',
    );
    await save();
    await mkdir(join(home, 'codex'), { recursive: true });
    await writeFile(
      join(home, 'codex', 'auth.json'),
      JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-test-only' }),
    );
    await trigger.click();
    await select('Account');
    await dialog.getByText('Signed in', { exact: true }).waitFor();
    await save();
    const saved = await page.evaluate(() => window.agentMusic?.readSettings());
    expect(saved).toEqual({
      provider: 'codex',
      local: {
        engine: 'lmstudio',
        baseUrl: 'http://127.0.0.1:1234/v1',
        model: 'local-model',
      },
      custom: { baseUrl: 'http://127.0.0.1:29999/v1', model: 'test-model' },
    });
  } finally {
    await driver.close();
    await rm(home, { recursive: true, force: true, maxRetries: 10 });
  }
});
