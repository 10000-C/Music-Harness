import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { evalCaseSchema, oracleSchema } from '../domain/index.js';
import { gradeTrial } from '../graders/deterministic.js';
import { runTrial } from './trial-runner.js';

const suite = fileURLToPath(new URL('../../suites/smoke/', import.meta.url));
const variant = { id: 'transport-self-test', maxRepairAttempts: 2 };

describe('production desktop trials', () => {
  it.each(['generation-one-bar', 'cancel-during-edit'])(
    'runs %s through real Electron, IPC, Agent, MCP, and Core',
    async (id) => {
      const directory = await mkdtemp(
        join(tmpdir(), 'desktop-trial-evidence-'),
      );
      try {
        const evalCase = evalCaseSchema.parse(
          JSON.parse(await readFile(join(suite, id, 'case.json'), 'utf8')),
        );
        const oracle = oracleSchema.parse(
          JSON.parse(await readFile(join(suite, id, 'oracle.json'), 'utf8')),
        );
        const trial = await runTrial({
          trialId: id,
          runsRoot: directory,
          evalCase,
          variant,
        });
        expect(trial.validity).toBe('valid');
        expect(trial.cleanupErrors).toEqual([]);
        expect(trial.diagnosticsComplete).toBe(true);
        expect(trial.eventPropagationComplete).toBe(true);
        expect(trial.processIds).toBeDefined();
        expect(new Set(Object.values(trial.processIds ?? {})).size).toBe(3);
        if (id === 'generation-one-bar')
          expect(trial.usage.status).toBe('reported');
        else expect(['reported', 'missing']).toContain(trial.usage.status);
        expect(gradeTrial(trial, oracle).verdict).toBe('pass');
      } finally {
        await rm(directory, {
          recursive: true,
          force: true,
          maxRetries: 10,
          retryDelay: 100,
        });
      }
    },
  );

  it.each(['tool-error', 'budget'])(
    'observes %s through production event propagation',
    async (scenario) => {
      const directory = await mkdtemp(join(tmpdir(), 'desktop-negative-'));
      try {
        const evalCase = evalCaseSchema.parse({
          schemaVersion: 1,
          id: scenario,
          turns: [
            { mode: 'generation', text: 'Exercise the production error path.' },
          ],
          budget: {
            wallTimeMs: 20_000,
            ...(scenario === 'budget' ? { maxModelCalls: 1 } : {}),
          },
          script:
            scenario === 'budget'
              ? [{ kind: 'text', text: 'Delayed response.', delayMs: 3000 }]
              : [
                  {
                    kind: 'tool',
                    name: 'getTaskContext',
                    args: { taskId: '11111111-1111-4111-8111-111111111111' },
                  },
                  { kind: 'text', text: 'The Task could not be found.' },
                ],
        });
        const trial = await runTrial({
          trialId: scenario,
          runsRoot: directory,
          evalCase,
          variant,
        });
        expect(trial.validity).toBe('valid');
        expect(trial.cleanupErrors).toEqual([]);
        if (scenario === 'budget') {
          expect(trial.executionOutcome).toBe('budgetExceeded');
        } else {
          const trace = await readFile(
            join(directory, 'trials', scenario, 'trace.jsonl'),
            'utf8',
          );
          expect(trace).toContain('tool.call.ended');
          expect(trace).toContain('"status":"error"');
          expect(trial.turns[0]?.assistantText).toContain('could not be found');
        }
      } finally {
        await rm(directory, {
          recursive: true,
          force: true,
          maxRetries: 10,
          retryDelay: 100,
        });
      }
    },
  );

  it('continues the same production session and Candidate across turns', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'desktop-multiturn-'));
    try {
      const seed = evalCaseSchema.parse(
        JSON.parse(
          await readFile(
            join(suite, 'generation-one-bar', 'case.json'),
            'utf8',
          ),
        ),
      );
      const script = seed.script ?? [];
      const evalCase = evalCaseSchema.parse({
        ...seed,
        id: 'two-turn',
        turns: [
          ...seed.turns,
          {
            mode: 'generation',
            text: 'Keep the groove; explain what you changed.',
          },
        ],
        script: [
          ...script,
          { kind: 'text', text: 'I kept the one-bar groove unchanged.' },
        ],
      });
      const trial = await runTrial({
        trialId: 'two-turn',
        runsRoot: directory,
        evalCase,
        variant,
      });
      expect(trial.validity).toBe('valid');
      expect(trial.turns).toHaveLength(2);
      expect(trial.turns[0]?.candidate?.candidateId).toBe(
        trial.turns[1]?.candidate?.candidateId,
      );
      expect(trial.turns[0]?.after).toEqual(trial.turns[1]?.before);
      expect(trial.turns[1]?.assistantText).toContain(
        'kept the one-bar groove',
      );
      const traces = await readFile(
        join(directory, 'trials', 'two-turn', 'trace.jsonl'),
        'utf8',
      );
      const sessions = traces
        .split('\n')
        .filter(Boolean)
        .map(
          (line) =>
            JSON.parse(line) as {
              event?: { type: string; sessionId?: string };
            },
        )
        .filter((item) => item.event?.type === 'execution.started')
        .map((item) => item.event?.sessionId);
      expect(sessions).toHaveLength(2);
      expect(new Set(sessions).size).toBe(1);
    } finally {
      await rm(directory, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
    }
  });
});
