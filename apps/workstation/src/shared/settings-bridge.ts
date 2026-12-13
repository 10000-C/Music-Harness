import { z } from 'zod';

const api = z.object({
  baseUrl: z.string().trim().min(1),
  model: z.string().trim().min(1),
});
const local = api.extend({ engine: z.enum(['ollama', 'lmstudio']) });
const listening = { candidateListening: z.boolean().optional() };
const write = z.discriminatedUnion('provider', [
  z.strictObject({ provider: z.literal('codex'), ...listening }),
  api
    .extend({
      provider: z.enum(['custom', 'openai']),
      apiKey: z.string(),
      ...listening,
    })
    .strict(),
  local.extend({ provider: z.literal('local'), ...listening }).strict(),
]);

// Saved keys never cross back into the renderer. An empty key on write means reuse at the same endpoint.
const snapshot = z.strictObject({
  candidateListening: z.boolean(),
  provider: z.enum(['codex', 'custom', 'local']),
  custom: api.strict().optional(),
  local: local.strict().optional(),
});
export type AgentSettings = z.infer<typeof write>;
export type ProviderSettings = z.infer<typeof snapshot>;
export const isAgentSettings = (value: unknown): value is AgentSettings =>
  write.safeParse(value).success;
export const isProviderSettings = (value: unknown): value is ProviderSettings =>
  snapshot.safeParse(value).success;

const action = z.enum(['status', 'login', 'logout', 'cancel']);
const result = z.strictObject({
  status: z.enum(['signed-in', 'signed-out', 'error']),
  message: z.string().optional(),
});
export type CodexAccountAction = z.infer<typeof action>;
export type CodexAccountResult = z.infer<typeof result>;
export const isCodexAccountAction = (
  value: unknown,
): value is CodexAccountAction => action.safeParse(value).success;
export const isCodexAccountResult = (
  value: unknown,
): value is CodexAccountResult => result.safeParse(value).success;
