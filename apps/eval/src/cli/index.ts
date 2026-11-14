#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import type { TrialVariant } from '../runner/trial-runner.js';
import { compareExperiments, runExperiment } from './run-experiment.js';

const USAGE = [
  'Agent eval runner',
  '',
  'Commands:',
  '  run --suite <dir> --runs <dir> --experiment <id> --variant <file>',
  '      [--case <id>] [--trials <n>]',
  '  compare --runs <dir> --baseline <id> --challenger <id>',
  '',
  'Suite layout: <dir>/<case>/case.json + oracle.json',
].join('\n');

const option = (args: readonly string[], name: string): string | undefined => {
  const index = args.indexOf(name);
  if (index === -1) {
    return undefined;
  }
  const value = args[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`Missing value for ${name}`);
  }
  return value;
};

const required = (args: readonly string[], name: string): string => {
  const value = option(args, name);
  if (value === undefined) {
    throw new Error(`Missing required ${name}`);
  }
  return value;
};

const API_KEY_ENV = 'MUSIC_EVAL_API_KEY';

/**
 * Real-provider variants name an environment variable instead of carrying a
 * secret. A key pasted into a variant file would be copied into every
 * experiment manifest and shared report.
 */
const readVariant = async (path: string): Promise<TrialVariant> => {
  const parsed = JSON.parse(
    await readFile(path, 'utf8'),
  ) as Partial<TrialVariant> & { readonly apiKeyEnv?: unknown };
  if (typeof parsed.id !== 'string' || parsed.id.length === 0) {
    throw new Error('Variant needs an id');
  }
  if ('apiKey' in parsed) {
    throw new Error(
      'Variants must not contain apiKey; set MUSIC_EVAL_API_KEY instead',
    );
  }
  const envName =
    typeof parsed.apiKeyEnv === 'string' ? parsed.apiKeyEnv : API_KEY_ENV;
  const realProvider =
    typeof parsed.endpoint === 'string' && typeof parsed.model === 'string';
  if (!realProvider) {
    if (parsed.endpoint !== undefined || parsed.model !== undefined) {
      throw new Error('A real-provider variant needs both endpoint and model');
    }
    return {
      id: parsed.id,
      maxRepairAttempts: parsed.maxRepairAttempts ?? 2,
    };
  }
  const apiKey = process.env[envName];
  if (apiKey === undefined || apiKey.length === 0) {
    throw new Error(
      `Missing ${envName} for real-provider variant "${parsed.id}"`,
    );
  }
  return {
    id: parsed.id,
    maxRepairAttempts: parsed.maxRepairAttempts ?? 2,
    endpoint: parsed.endpoint,
    model: parsed.model,
    apiKey,
  };
};

const main = async (argv: readonly string[]): Promise<void> => {
  const [command, ...args] = argv;
  if (command === undefined || command === '--help' || command === '-h') {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  if (command === 'run') {
    const trials = option(args, '--trials');
    const filterCaseId = option(args, '--case');
    const summary = await runExperiment({
      suiteDirectory: resolve(required(args, '--suite')),
      runsRoot: resolve(required(args, '--runs')),
      experimentId: required(args, '--experiment'),
      variant: await readVariant(resolve(required(args, '--variant'))),
      ...(filterCaseId === undefined ? {} : { filterCaseId }),
      ...(trials === undefined ? {} : { trials: Number(trials) }),
    });
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    return;
  }
  if (command === 'compare') {
    const runsRoot = resolve(required(args, '--runs'));
    const comparison = await compareExperiments(
      runsRoot,
      required(args, '--baseline'),
      required(args, '--challenger'),
    );
    process.stdout.write(`${JSON.stringify(comparison, null, 2)}\n`);
    return;
  }
  throw new Error(`Unknown command: ${command}`);
};

main(process.argv.slice(2)).catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n${USAGE}\n`,
  );
  process.exitCode = 1;
});
