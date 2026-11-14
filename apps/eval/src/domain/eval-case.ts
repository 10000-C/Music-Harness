import { isTaskScope, TRACK_IDS, type TaskScope } from '@agent-music/contracts';
import { z } from 'zod';

const turnSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('generation'), text: z.string().min(1) }),
  z.object({
    mode: z.literal('scopedEdit'),
    text: z.string().min(1),
    scope: z.custom<TaskScope>(isTaskScope),
  }),
]);

const scriptStepSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('tool'),
    name: z.string().min(1),
    args: z.record(z.string(), z.unknown()).default({}),
    envelopeFromLastTask: z
      .union([z.boolean(), z.literal('flat')])
      .default(false),
  }),
  z.object({
    kind: z.literal('pollOperation'),
    operationId: z.uuid(),
  }),
  z.object({
    kind: z.literal('text'),
    text: z.string(),
    delayMs: z.number().int().min(0).max(30_000).optional(),
  }),
]);

export const evalCaseSchema = z
  .object({
    schemaVersion: z.literal(1),
    id: z.string().regex(/^[a-z0-9][a-z0-9._-]*$/i),
    description: z.string().optional(),
    initialCompositionAbc: z.string().min(1).optional(),
    turns: z.array(turnSchema).min(1),
    budget: z
      .object({
        wallTimeMs: z.number().int().positive().default(600_000),
        maxModelCalls: z.number().int().positive().optional(),
        maxToolCalls: z.number().int().positive().optional(),
      })
      .default({ wallTimeMs: 600_000 }),
    script: z.array(scriptStepSchema).min(1).optional(),
    cancelWhen: z.object({ toolName: z.string().min(1) }).optional(),
  })
  .strict();

export const oracleSchema = z.object({
  expectedOutcome: z.enum(['readyCandidate', 'unchanged', 'cancelled']),
  requiredTrackIds: z.array(z.enum(TRACK_IDS)).default([]),
  forbiddenChangeTrackIds: z.array(z.enum(TRACK_IDS)).default([]),
  requiredTempo: z.number().int().positive().optional(),
  requiredMeter: z
    .object({
      numerator: z.number().int().positive(),
      denominator: z.number().int().positive(),
    })
    .optional(),
});

export type EvalCase = z.infer<typeof evalCaseSchema>;
export type EvalTurn = z.infer<typeof turnSchema>;
export type ScriptStep = z.infer<typeof scriptStepSchema>;
export type Oracle = z.infer<typeof oracleSchema>;
export type ExpectedOutcome = Oracle['expectedOutcome'];
