import { z } from 'zod';

const scopeSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('wholeProject'), trackIds: z.array(z.string()) }),
  z.object({
    type: z.literal('timeRange'),
    trackIds: z.array(z.string()),
    startTick: z.number().int().nonnegative(),
    endTick: z.number().int().positive(),
  }),
]);

const turnSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('generation'),
    text: z.string().min(1),
  }),
  z.object({
    mode: z.literal('scopedEdit'),
    text: z.string().min(1),
    scope: scopeSchema,
  }),
]);

const approvalSchema = z.object({
  kind: z.enum(['generationPlan', 'scopeExtension']),
  decision: z.enum(['approved', 'rejected', 'cancelled']),
  times: z.number().int().positive().default(1),
});

const budgetSchema = z.object({
  wallTimeMs: z.number().int().positive().default(600_000),
  maxModelCalls: z.number().int().positive().optional(),
  maxToolCalls: z.number().int().positive().optional(),
});

const scriptStepSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('tool'),
    name: z.string().min(1),
    args: z.record(z.string(), z.unknown()).default({}),
    /**
     * Build the Tool's Task execution envelope from the most recent Task
     * context already present in the conversation. Scripts cannot know IDs
     * that Core mints at runtime, so they derive them the same way a model
     * would: from an authoritative read result. `flat` matches tools whose
     * schema is the envelope itself, such as finishTask.
     */
    envelopeFromLastTask: z
      .union([z.boolean(), z.literal('flat')])
      .default(false),
  }),
  z.object({
    kind: z.literal('pollOperation'),
    operationId: z.string().min(1),
  }),
  z.object({ kind: z.literal('text'), text: z.string() }),
]);

export const evalCaseSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string().min(1),
  description: z.string().optional(),
  initialCompositionAbc: z.string().min(1).optional(),
  turns: z.array(turnSchema).min(1),
  approvals: z.array(approvalSchema).default([]),
  budget: budgetSchema.default({ wallTimeMs: 600_000 }),
  script: z.array(scriptStepSchema).min(1),
  cancelWhen: z.object({ toolName: z.string().min(1) }).optional(),
});

export const oracleSchema = z.object({
  expectedOutcome: z.enum([
    'readyCandidate',
    'unchanged',
    'rejected',
    'cancelled',
  ]),
  requiredTrackIds: z.array(z.string()).default([]),
  forbiddenChangeTrackIds: z.array(z.string()).default([]),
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
export type ApprovalRule = z.infer<typeof approvalSchema>;
export type ScriptStep = z.infer<typeof scriptStepSchema>;
export type Oracle = z.infer<typeof oracleSchema>;
export type ExpectedOutcome = Oracle['expectedOutcome'];
