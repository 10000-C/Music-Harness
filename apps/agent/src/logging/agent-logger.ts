import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Structured logging for the Agent process. Real failures (tool/MCP protocol
 * errors, unexpected exceptions, loop termination) used to be swallowed into a
 * generic `agent.executionFailed` event that never reached a durable sink, so
 * the only place a cause survived was the renderer. These logs land on disk so
 * the whole execution chain is observable after the fact.
 */
export interface AgentLogger {
  info(message: string, details?: Record<string, unknown>): void;
  error(message: string, details?: Record<string, unknown>): void;
}

/** Discards every record. Used as the default when no log path is configured. */
export const noopAgentLogger: AgentLogger = {
  info: () => undefined,
  error: () => undefined,
};

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined;

/**
 * Flattens an unknown throwable into a JSON-serializable record, preserving the
 * message, stack, `code`, and the full `cause` chain. Non-Error throws (strings,
 * objects) are stringified rather than dropped.
 */
export const describeError = (error: unknown): Record<string, unknown> => {
  if (error instanceof Error) {
    const details: Record<string, unknown> = {
      name: error.name,
      message: error.message,
      stack: error.stack,
    };
    const record = asRecord(error);
    if (typeof record?.code === 'string') {
      details.code = record.code;
    }
    if (error.cause !== undefined) {
      details.cause = describeError(error.cause);
    }
    return details;
  }
  const record = asRecord(error);
  if (record !== undefined) {
    return { nonError: true, value: JSON.stringify(record) };
  }
  return { nonError: true, value: String(error) };
};

export interface FileAgentLoggerOptions {
  /** Absolute path of the append-only JSONL log file. */
  readonly logPath: string;
  /** Mirror `error` records to stderr so the supervisor's live pipe shows them. */
  readonly mirrorErrorsToStderr?: boolean;
  /** Injectable clock for deterministic tests. */
  readonly now?: () => Date;
}

const safeStringify = (record: Record<string, unknown>): string => {
  try {
    return JSON.stringify(record);
  } catch {
    return JSON.stringify({
      level: record.level,
      message: record.message,
      serializationError: true,
    });
  }
};

/**
 * Appends newline-delimited JSON records to `logPath`, creating the parent
 * directory on first use. All I/O is best-effort: logging must never be the
 * reason an Agent execution fails.
 */
export const createFileAgentLogger = (
  options: FileAgentLoggerOptions,
): AgentLogger => {
  const { logPath } = options;
  const now = options.now ?? ((): Date => new Date());
  const mirrorErrors = options.mirrorErrorsToStderr ?? true;

  try {
    mkdirSync(dirname(logPath), { recursive: true });
  } catch {
    // Best effort — individual writes below also degrade silently.
  }

  const write = (
    level: 'info' | 'error',
    message: string,
    details?: Record<string, unknown>,
  ): void => {
    const line = safeStringify({
      ts: now().toISOString(),
      level,
      message,
      ...(details ?? {}),
    });
    try {
      appendFileSync(logPath, `${line}\n`);
    } catch {
      // Ignore: a read-only or full disk must not break the Agent loop.
    }
    if (level === 'error' && mirrorErrors) {
      try {
        process.stderr.write(`[agent] ERROR ${message} ${line}\n`);
      } catch {
        // Ignore: a closed parent pipe must not break the Agent loop.
      }
    }
  };

  return {
    info: (message, details) => {
      write('info', message, details);
    },
    error: (message, details) => {
      write('error', message, details);
    },
  };
};
