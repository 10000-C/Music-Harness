import { z } from 'zod';

export interface AgentSettings {
  readonly provider: 'openai' | 'custom';
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
}

export const isAgentSettings = (value: unknown): value is AgentSettings => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const v = value as Record<string, unknown>;
  if (v.provider !== 'openai' && v.provider !== 'custom') return false;
  if (typeof v.baseUrl !== 'string' || v.baseUrl.trim() === '') return false;
  if (typeof v.apiKey !== 'string') return false;
  if (typeof v.model !== 'string' || v.model.trim() === '') return false;
  return true;
};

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
