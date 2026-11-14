import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { evalCaseSchema, oracleSchema } from '../domain/index.js';
import type { EvalCase, Oracle, TrialArtifact } from '../domain/index.js';
import { gradeTrial } from '../graders/deterministic.js';
import { runTrial, type TrialVariant } from '../runner/trial-runner.js';

export interface ExperienceCaseFiles {
  readonly evalCase: EvalCase;
  readonly oracle: Oracle;
}

const readCase = async (
  caseDirectory: string,
): Promise<ExperienceCaseFiles> => {
  const evalCase: EvalCase = evalCaseSchema.parse(
    JSON.parse(await readFile(join(caseDirectory, 'case.json'), 'utf8')),
  );
  const oracle: Oracle = oracleSchema.parse(
    JSON.parse(await readFile(join(caseDirectory, 'oracle.json'), 'utf8')),
  );
  return { evalCase, oracle };
};

export interface RunExperimentOptions {
  readonly suiteDirectory: string;
  readonly runsRoot: string;
  readonly experimentId: string;
  readonly variant: TrialVariant;
  readonly filterCaseId?: string;
  readonly trials?: number;
}

const caseDirectories = async (suiteDirectory: string): Promise<string[]> => {
  const entries = await readdir(suiteDirectory, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(suiteDirectory, entry.name))
    .sort();
};

export interface ExperimentSummary {
  readonly experimentId: string;
  readonly variantId: string;
  readonly trials: readonly {
    readonly trialId: string;
    readonly caseId: string;
    readonly verdict: string;
  }[];
}

export const runExperiment = async (
  options: RunExperimentOptions,
): Promise<ExperimentSummary> => {
  const root = resolve(options.runsRoot, options.experimentId);
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(options.experimentId))
    throw new Error('Invalid experiment ID');
  const repeats = options.trials ?? 1;
  if (!Number.isInteger(repeats) || repeats < 1)
    throw new Error('Trials must be a positive integer');
  const cases = await Promise.all(
    (await caseDirectories(options.suiteDirectory)).map(readCase),
  );
  const selected = cases.filter(
    ({ evalCase }) =>
      options.filterCaseId === undefined ||
      evalCase.id === options.filterCaseId,
  );
  if (selected.length === 0) throw new Error('No matching evaluation cases');
  await mkdir(resolve(options.runsRoot), { recursive: true });
  await mkdir(root);
  const summaries: { trialId: string; caseId: string; verdict: string }[] = [];
  const graded: { trial: TrialArtifact; verdict: string }[] = [];

  for (const { evalCase, oracle } of selected) {
    for (let attempt = 1; attempt <= repeats; attempt += 1) {
      const trialId = `${evalCase.id}-${String(attempt)}`;
      const trial = await runTrial({
        trialId,
        runsRoot: root,
        evalCase,
        variant: options.variant,
      });
      const report = gradeTrial(trial, oracle);
      await writeFile(
        join(root, 'trials', trialId, 'grade.json'),
        `${JSON.stringify(report, null, 2)}\n`,
        'utf8',
      );
      summaries.push({
        trialId,
        caseId: evalCase.id,
        verdict: report.verdict,
      });
      graded.push({ trial, verdict: report.verdict });
    }
  }

  const successes = graded.filter((item) => item.verdict === 'pass').length;
  const totalTokens = graded.reduce(
    (sum, item) =>
      sum +
      (item.trial.usage.status === 'reported'
        ? item.trial.usage.totalTokens
        : 0),
    0,
  );
  const summary = {
    experimentId: options.experimentId,
    variantId: options.variant.id,
    generatedAt: new Date().toISOString(),
    trials: summaries,
    taskSuccesses: successes,
    taskTrials: graded.length,
    tokensPerSuccess:
      successes === 0 ||
      graded.some(({ trial }) => trial.usage.status === 'missing')
        ? null
        : Math.round(totalTokens / successes),
    usageComplete: graded.every(
      ({ trial }) => trial.usage.status === 'reported',
    ),
    totalReportedTokens: totalTokens,
    target: 'production-desktop',
  };
  await writeFile(
    join(root, 'report.json'),
    `${JSON.stringify(summary, null, 2)}\n`,
    'utf8',
  );
  return {
    experimentId: options.experimentId,
    variantId: options.variant.id,
    trials: summaries,
  };
};

export const compareExperiments = async (
  runsRoot: string,
  baselineId: string,
  challengerId: string,
): Promise<{
  readonly baseline: string;
  readonly challenger: string;
  readonly cases: readonly {
    readonly caseId: string;
    readonly baseline: string;
    readonly challenger: string;
    readonly change: 'improved' | 'regressed' | 'same';
  }[];
}> => {
  const read = async (experimentId: string) => {
    const path = join(resolve(runsRoot, experimentId), 'report.json');
    return JSON.parse(await readFile(path, 'utf8')) as {
      readonly trials: readonly {
        readonly caseId: string;
        readonly verdict: string;
      }[];
    };
  };
  const [baseline, challenger] = await Promise.all([
    read(baselineId),
    read(challengerId),
  ]);
  const byCase = (trials: readonly { caseId: string; verdict: string }[]) =>
    new Map(trials.map((trial) => [trial.caseId, trial.verdict]));
  const base = byCase(baseline.trials);
  const next = byCase(challenger.trials);
  const caseIds = [...new Set([...base.keys(), ...next.keys()])].sort();
  return {
    baseline: baselineId,
    challenger: challengerId,
    cases: caseIds.map((caseId) => {
      const before = base.get(caseId) ?? 'missing';
      const after = next.get(caseId) ?? 'missing';
      return {
        caseId,
        baseline: before,
        challenger: after,
        change:
          before === after
            ? 'same'
            : after === 'pass'
              ? 'improved'
              : 'regressed',
      };
    }),
  };
};
