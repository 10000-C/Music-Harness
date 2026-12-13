import { z } from 'zod';

export type AgentSettingsErrorCode =
  'SETTINGS_NOT_FOUND' | 'SETTINGS_INVALID' | 'SETTINGS_IO_FAILED';
export class AgentSettingsError extends Error {
  public constructor(
    public readonly code: AgentSettingsErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'AgentSettingsError';
  }
}

const name = z.string().trim().min(1);
const endpoint = name.refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    (url.protocol === 'http:' || url.protocol === 'https:') &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash
  );
});
const apiConfig = z.object({
  id: name,
  endpoint,
  apiKey: name,
  model: name,
  parameters: z.record(z.string(), z.unknown()).optional(),
});
const localConfig = z
  .object({
    engine: z.enum(['ollama', 'lmstudio']),
    endpoint: endpoint.refine(
      (value) =>
        URL.canParse(value) &&
        ['localhost', '127.0.0.1', '[::1]'].includes(new URL(value).hostname),
    ),
    model: name,
  })
  .strict();

// V1 without provider is the original API-only format. Keep inactive profiles when switching.
const settingsSchema = z
  .object({
    formatVersion: z.literal(1),
    provider: z.enum(['codex', 'custom', 'local']).optional(),
    activeModelConfigId: name.nullable(),
    modelConfigs: z.array(apiConfig),
    local: localConfig.optional(),
    agent: z.object({
      maxRepairAttempts: z.number().int().nonnegative(),
      candidateListening: z.boolean().optional(),
    }),
  })
  .refine((settings) => {
    const ids = new Set(settings.modelConfigs.map((config) => config.id));
    return (
      ids.size === settings.modelConfigs.length &&
      (settings.activeModelConfigId === null
        ? ids.size === 0 &&
          (settings.provider === 'codex' || settings.provider === 'local')
        : ids.has(settings.activeModelConfigId)) &&
      (settings.provider !== 'local' || settings.local !== undefined)
    );
  });
const legacy = z
  .object({
    provider: z.enum(['openai', 'custom']),
    baseUrl: endpoint,
    apiKey: name,
    model: name,
  })
  .strict();
export type AgentSettings = z.infer<typeof settingsSchema>;
export type AgentModelConfig = z.infer<typeof apiConfig>;
export type ActiveModel =
  AgentModelConfig | z.infer<typeof localConfig> | undefined;

export function parseAgentSettings(value: unknown): AgentSettings {
  const parsed = settingsSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  const old = legacy.safeParse(value);
  if (old.success) {
    const { baseUrl, apiKey, model } = old.data;
    return {
      formatVersion: 1,
      provider: 'custom',
      activeModelConfigId: 'default',
      modelConfigs: [{ id: 'default', endpoint: baseUrl, apiKey, model }],
      agent: { maxRepairAttempts: 2 },
    };
  }
  throw new AgentSettingsError(
    'SETTINGS_INVALID',
    'Agent settings are invalid',
  );
}
