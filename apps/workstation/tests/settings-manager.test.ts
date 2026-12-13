import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentSettingsStore } from '@agent-music/agent';
import {
  readAgentSettings,
  writeAgentSettings,
} from '../src/main/settings-manager.js';

const custom = {
  provider: 'custom',
  baseUrl: 'https://example.com/v1',
  model: 'model-a',
  apiKey: 'example-secret',
};
const local = {
  provider: 'local',
  engine: 'ollama',
  baseUrl: 'http://127.0.0.1:11434/v1',
  model: 'local-a',
};

describe('model provider settings', () => {
  let root: string;
  let path: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'provider-test-'));
    path = join(root, 'settings.json');
    vi.stubEnv('AGENT_MUSIC_HOME', root);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  it('defaults to the private account and saves it without requiring a key', async () => {
    expect(await readAgentSettings()).toEqual({
      provider: 'codex',
      candidateListening: true,
    });
    expect(await writeAgentSettings({ provider: 'codex' })).toEqual({
      ok: true,
    });
    expect(
      await new AgentSettingsStore(path).getActiveModelConfig(),
    ).toBeUndefined();
  });

  it('remembers a Candidate listening opt-out across provider changes until explicitly enabled again', async () => {
    expect(
      await writeAgentSettings({ ...custom, candidateListening: false }),
    ).toEqual({ ok: true });
    expect(await writeAgentSettings(local)).toEqual({ ok: true });
    expect(await readAgentSettings()).toMatchObject({
      provider: 'local',
      candidateListening: false,
    });
    expect(
      await writeAgentSettings({ provider: 'codex', candidateListening: true }),
    ).toEqual({ ok: true });
    expect(await readAgentSettings()).toMatchObject({
      provider: 'codex',
      candidateListening: true,
    });
  });

  it('keeps both profiles across switches and only exposes the selected credentials to the runtime', async () => {
    const store = new AgentSettingsStore(path);
    expect(await writeAgentSettings(custom)).toEqual({ ok: true });
    expect(await writeAgentSettings(local)).toEqual({ ok: true });
    expect(await store.getActiveModelConfig()).toEqual({
      engine: 'ollama',
      endpoint: local.baseUrl,
      model: local.model,
    });
    expect(await writeAgentSettings({ provider: 'codex' })).toEqual({
      ok: true,
    });
    expect(await store.getActiveModelConfig()).toBeUndefined();
    expect(await readAgentSettings()).toEqual({
      candidateListening: true,
      provider: 'codex',
      custom: { baseUrl: custom.baseUrl, model: 'model-a' },
      local: { engine: 'ollama', baseUrl: local.baseUrl, model: 'local-a' },
    });
    expect(
      await writeAgentSettings({ ...custom, model: 'model-b', apiKey: '' }),
    ).toEqual({ ok: true });
    expect(await store.getActiveModelConfig()).toMatchObject({
      apiKey: 'example-secret',
      model: 'model-b',
    });
  });

  it('does not forward a saved key to a new URL, and keeps previous settings on failure', async () => {
    await writeAgentSettings(custom);
    const before = await readFile(path, 'utf8');
    for (const invalid of [
      { ...custom, apiKey: '', baseUrl: 'https://other.example/v1' },
      { ...custom, baseUrl: 'https://user:pass@example.com/v1' },
      { ...local, baseUrl: 'https://127.0.0.1.example.com/v1' },
      { ...local, baseUrl: 'not-a-url' },
      { ...local, model: ' ' },
      { ...local, apiKey: 'secret' },
      { provider: 'unknown' },
    ])
      expect(await writeAgentSettings(invalid)).toMatchObject({
        ok: false,
        code: 'INVALID_SETTINGS',
      });
    expect(await readFile(path, 'utf8')).toBe(before);
  });

  it('supports both old desktop formats without dropping inactive configs or repair policy', async () => {
    await writeFile(path, JSON.stringify({ ...custom, provider: 'openai' }));
    expect(await readAgentSettings()).toMatchObject({
      provider: 'custom',
      custom: { model: 'model-a' },
    });
    const original = {
      formatVersion: 1,
      activeModelConfigId: 'b',
      modelConfigs: ['a', 'b'].map((id) => ({
        id,
        endpoint: custom.baseUrl,
        model: id,
        apiKey: 'old-key',
        parameters: { temperature: 0.2 },
      })),
      agent: { maxRepairAttempts: 4 },
    };
    await writeFile(path, JSON.stringify(original));
    expect(await readAgentSettings()).toEqual({
      candidateListening: true,
      provider: 'custom',
      custom: { model: 'b', baseUrl: custom.baseUrl },
    });
    await writeAgentSettings({ provider: 'codex' });
    expect(await new AgentSettingsStore(path).read()).toEqual({
      ...original,
      provider: 'codex',
    });
  });

  it('does not silently replace a damaged config with account login', async () => {
    await writeFile(path, '{broken');
    expect(await readAgentSettings()).toBeNull();
    expect(await writeAgentSettings({ provider: 'codex' })).toMatchObject({
      ok: false,
    });
    expect(await readFile(path, 'utf8')).toBe('{broken');
  });
});
