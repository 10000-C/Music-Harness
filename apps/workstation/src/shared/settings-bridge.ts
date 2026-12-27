// Dependency-free runtime type guards so zod is not bundled into Electron preload.

export type LocalModelEngine = 'ollama' | 'lmstudio';

export interface ApiProviderProfile {
  readonly baseUrl: string;
  readonly model: string;
}

export interface LocalProviderProfile extends ApiProviderProfile {
  readonly engine: LocalModelEngine;
}

export type AgentSettings =
  | {
      readonly provider: 'codex';
      readonly candidateListening?: boolean | undefined;
    }
  | {
      readonly provider: 'custom' | 'openai';
      readonly baseUrl: string;
      readonly model: string;
      readonly apiKey: string;
      readonly candidateListening?: boolean | undefined;
    }
  | {
      readonly provider: 'local';
      readonly baseUrl: string;
      readonly model: string;
      readonly engine: LocalModelEngine;
      readonly candidateListening?: boolean | undefined;
    };

// Saved keys never cross back into the renderer. An empty key on write means reuse at the same endpoint.
export interface ProviderSettings {
  readonly candidateListening: boolean;
  readonly provider: 'codex' | 'custom' | 'local';
  readonly custom?: ApiProviderProfile | undefined;
  readonly local?: LocalProviderProfile | undefined;
}

export type CodexAccountAction = 'status' | 'login' | 'logout' | 'cancel';

export interface CodexAccountResult {
  readonly status: 'signed-in' | 'signed-out' | 'error';
  readonly message?: string | undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasOnlyKeys = (
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): boolean => Object.keys(record).every((key) => allowed.has(key));

const isNonEmptyText = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const isOptionalBoolean = (value: unknown): value is boolean | undefined =>
  value === undefined || typeof value === 'boolean';

const isLocalEngine = (value: unknown): value is LocalModelEngine =>
  value === 'ollama' || value === 'lmstudio';

const API_KEYS = new Set(['baseUrl', 'model']);
const LOCAL_KEYS = new Set(['baseUrl', 'model', 'engine']);
const CODEX_WRITE_KEYS = new Set(['provider', 'candidateListening']);
const CUSTOM_WRITE_KEYS = new Set([
  'provider',
  'baseUrl',
  'model',
  'apiKey',
  'candidateListening',
]);
const LOCAL_WRITE_KEYS = new Set([
  'provider',
  'baseUrl',
  'model',
  'engine',
  'candidateListening',
]);
const SNAPSHOT_KEYS = new Set([
  'candidateListening',
  'provider',
  'custom',
  'local',
]);
const ACCOUNT_RESULT_KEYS = new Set(['status', 'message']);

const isApiProfile = (value: unknown): value is ApiProviderProfile =>
  isRecord(value) &&
  hasOnlyKeys(value, API_KEYS) &&
  isNonEmptyText(value.baseUrl) &&
  isNonEmptyText(value.model);

const isLocalProfile = (value: unknown): value is LocalProviderProfile =>
  isRecord(value) &&
  hasOnlyKeys(value, LOCAL_KEYS) &&
  isNonEmptyText(value.baseUrl) &&
  isNonEmptyText(value.model) &&
  isLocalEngine(value.engine);

export const isAgentSettings = (value: unknown): value is AgentSettings => {
  if (!isRecord(value) || !isOptionalBoolean(value.candidateListening)) {
    return false;
  }
  switch (value.provider) {
    case 'codex':
      return hasOnlyKeys(value, CODEX_WRITE_KEYS);
    case 'custom':
    case 'openai':
      return (
        hasOnlyKeys(value, CUSTOM_WRITE_KEYS) &&
        isNonEmptyText(value.baseUrl) &&
        isNonEmptyText(value.model) &&
        typeof value.apiKey === 'string'
      );
    case 'local':
      return (
        hasOnlyKeys(value, LOCAL_WRITE_KEYS) &&
        isNonEmptyText(value.baseUrl) &&
        isNonEmptyText(value.model) &&
        isLocalEngine(value.engine)
      );
    default:
      return false;
  }
};

export const isProviderSettings = (
  value: unknown,
): value is ProviderSettings =>
  isRecord(value) &&
  hasOnlyKeys(value, SNAPSHOT_KEYS) &&
  typeof value.candidateListening === 'boolean' &&
  (value.provider === 'codex' ||
    value.provider === 'custom' ||
    value.provider === 'local') &&
  (value.custom === undefined || isApiProfile(value.custom)) &&
  (value.local === undefined || isLocalProfile(value.local));

export const isCodexAccountAction = (
  value: unknown,
): value is CodexAccountAction =>
  value === 'status' ||
  value === 'login' ||
  value === 'logout' ||
  value === 'cancel';

export const isCodexAccountResult = (
  value: unknown,
): value is CodexAccountResult =>
  isRecord(value) &&
  hasOnlyKeys(value, ACCOUNT_RESULT_KEYS) &&
  (value.status === 'signed-in' ||
    value.status === 'signed-out' ||
    value.status === 'error') &&
  (value.message === undefined || typeof value.message === 'string');
