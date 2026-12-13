import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  AgentSettingsStore,
  AgentSettingsError,
  type AgentSettings as StoredSettings,
} from '@agent-music/agent';
import {
  isAgentSettings,
  type ProviderSettings,
} from '../shared/settings-bridge.js';
import type { CommandResult } from '../shared/shell-contracts.js';

const store = () =>
  new AgentSettingsStore(
    join(
      process.env.AGENT_MUSIC_HOME ?? join(homedir(), '.agent-music'),
      'settings.json',
    ),
  );

async function load(settings: AgentSettingsStore): Promise<StoredSettings> {
  try {
    return await settings.read();
  } catch (error) {
    if (
      error instanceof AgentSettingsError &&
      error.code === 'SETTINGS_NOT_FOUND'
    )
      return {
        formatVersion: 1,
        provider: 'codex',
        activeModelConfigId: null,
        modelConfigs: [],
        agent: { maxRepairAttempts: 2 },
      };
    throw error;
  }
}

export async function readAgentSettings(): Promise<ProviderSettings | null> {
  try {
    const settings = await load(store());
    const custom = settings.modelConfigs.find(
      (c) => c.id === settings.activeModelConfigId,
    );
    const local = settings.local;
    return {
      provider: settings.provider ?? 'custom',
      candidateListening: settings.agent.candidateListening ?? true,
      ...(custom
        ? { custom: { baseUrl: custom.endpoint, model: custom.model } }
        : {}),
      ...(local
        ? {
            local: {
              engine: local.engine,
              baseUrl: local.endpoint,
              model: local.model,
            },
          }
        : {}),
    };
  } catch {
    return null;
  }
}

const invalid = (userMessage: string): CommandResult => ({
  ok: false,
  code: 'INVALID_SETTINGS',
  userMessage,
});

export async function writeAgentSettings(
  input: unknown,
): Promise<CommandResult> {
  if (!isAgentSettings(input))
    return invalid('The provided settings are invalid.');
  const settings = store();
  try {
    const current = await load(settings);
    if (input.candidateListening !== undefined)
      current.agent.candidateListening = input.candidateListening;
    if (input.provider === 'codex') {
      await settings.write({ ...current, provider: 'codex' });
    } else if (input.provider === 'local') {
      await settings.write({
        ...current,
        provider: 'local',
        local: {
          engine: input.engine,
          endpoint: input.baseUrl,
          model: input.model,
        },
      });
    } else {
      const id = current.activeModelConfigId ?? 'default';
      const previous = current.modelConfigs.find((config) => config.id === id);
      const endpoint = input.baseUrl.trim();
      const apiKey =
        input.apiKey.trim() ||
        (previous?.endpoint === endpoint ? previous.apiKey : undefined);
      if (!apiKey) return invalid('Enter an API key for this endpoint.');
      const config = { ...previous, id, endpoint, apiKey, model: input.model };
      const modelConfigs = previous
        ? current.modelConfigs.map((item) => (item.id === id ? config : item))
        : [config];
      await settings.write({
        ...current,
        provider: 'custom',
        activeModelConfigId: id,
        modelConfigs,
      });
    }
    return { ok: true };
  } catch (error) {
    if (
      error instanceof AgentSettingsError &&
      error.code === 'SETTINGS_INVALID'
    )
      return invalid(
        'Check the model, endpoint and saved settings. Local models require a loopback address.',
      );
    return {
      ok: false,
      code: 'SETTINGS_WRITE_FAILED',
      userMessage: 'Could not save model provider settings.',
    };
  }
}
