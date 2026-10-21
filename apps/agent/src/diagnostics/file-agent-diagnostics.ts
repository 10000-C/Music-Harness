import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { performance } from 'node:perf_hooks';

import type {
  AgentDiagnosticEvent,
  AgentDiagnostics,
} from './agent-diagnostics.js';

export interface DiagnosticRecord {
  readonly schemaVersion: 1;
  readonly sequence: number;
  readonly pid: number;
  readonly at: string;
  readonly elapsedMs: number;
  readonly event: AgentDiagnosticEvent;
}

/** Opt-in local recording. A diagnostics failure must never break an execution. */
export const createFileAgentDiagnostics = (
  logPath: string,
): AgentDiagnostics => {
  let sequence = 0;
  const started = performance.now();
  return {
    record(event) {
      sequence += 1;
      const record: DiagnosticRecord = {
        schemaVersion: 1,
        sequence,
        pid: process.pid,
        at: new Date().toISOString(),
        elapsedMs: performance.now() - started,
        event,
      };
      try {
        mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 });
        appendFileSync(logPath, `${JSON.stringify(record)}\n`, { mode: 0o600 });
      } catch {
        // A consumer can detect a missing settlement or a gap in sequence.
      }
    },
  };
};
