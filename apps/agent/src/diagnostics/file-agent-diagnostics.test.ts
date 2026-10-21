import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentExecutionId } from '@agent-music/contracts';
import { describe, expect, it } from 'vitest';

import {
  createFileAgentDiagnostics,
  type DiagnosticRecord,
} from './file-agent-diagnostics.js';

const executionId = '11111111-1111-4111-8111-111111111111' as AgentExecutionId;

describe('file diagnostics', () => {
  it('records production events with process identity and ordered sequence', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'agent-diagnostics-'));
    try {
      const path = join(directory, 'logs', 'events.jsonl');
      const sink = createFileAgentDiagnostics(path);
      sink.record({
        type: 'execution.started',
        executionId,
        projectId: 'p',
        sessionId: 's',
      });
      sink.record({
        type: 'execution.settled',
        executionId,
        status: 'completed',
      });
      const records = (await readFile(path, 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as DiagnosticRecord);
      expect(records.map((record) => record.sequence)).toEqual([1, 2]);
      expect(records.map((record) => record.pid)).toEqual([
        process.pid,
        process.pid,
      ]);
      expect(records[1]?.event.type).toBe('execution.settled');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('does not throw when the destination cannot be written', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'agent-diagnostics-'));
    try {
      const file = join(directory, 'not-a-directory');
      await writeFile(file, 'x');
      const sink = createFileAgentDiagnostics(join(file, 'events.jsonl'));
      expect(() =>
        { sink.record({
          type: 'execution.settled',
          executionId,
          status: 'failed',
        }); },
      ).not.toThrow();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
