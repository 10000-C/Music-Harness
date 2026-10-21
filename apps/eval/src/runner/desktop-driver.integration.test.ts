import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DesktopDriver } from './desktop-driver.js';

describe('production DesktopBridge', () => {
  it('creates a project and persists settings through real preload and child processes', async () => {
    const home = await mkdtemp(join(tmpdir(), 'desktop-eval-test-'));
    const driver = await DesktopDriver.launch(home);
    try {
      expect(
        await driver.settings({
          provider: 'custom',
          baseUrl: 'http://127.0.0.1:9999/v1',
          apiKey: 'local-test-only',
          model: 'test',
        }),
      ).toEqual({ ok: true });
      const saved: unknown = JSON.parse(
        await readFile(join(home, 'settings.json'), 'utf8'),
      );
      expect(saved).toMatchObject({ modelConfigs: [{ model: 'test' }] });
      const project = await driver.project({
        type: 'project.create',
        requestId: 'create',
        projectPath: join(home, 'project'),
      });
      if (!project.ok || project.event.type !== 'project.opened')
        throw new Error(
          `Production project creation failed: ${JSON.stringify(project)}`,
        );
      const state = await driver.state(project.event.project.projectId);
      expect(state.candidate).toBeNull();
      expect(state.task).toBeNull();
      expect((await driver.current()).totalTicks).toBe(3840);
      const descriptor: unknown = JSON.parse(
        await readFile(join(home, 'runtime', 'core.json'), 'utf8'),
      );
      expect(descriptor).toHaveProperty('pid');
      expect(descriptor).not.toMatchObject({ pid: process.pid });
      expect(descriptor).not.toMatchObject({ pid: driver.app.process().pid });
    } catch (error) {
      console.error('Bridge test body failed', error);
      throw error;
    } finally {
      await driver.close();
      await rm(home, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
    }
  }, 90_000);
});
