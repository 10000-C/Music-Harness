import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { InMemoryDiagnostics, type DiagnosticRecord } from '@agent-music/agent';
import { isTerminalAgentEvent } from '@agent-music/contracts';
import type {
  AgentEvent,
  AgentExecutionId,
  CandidateId,
  ProjectId,
  TaskId,
} from '@agent-music/contracts';
import type { CandidateStateSnapshot } from '@agent-music/workstation/desktop-api';

import type {
  EvalCase,
  ExecutionOutcome,
  MusicEvidence,
  TrialArtifact,
  TurnArtifact,
} from '../domain/index.js';
import { ArtifactStore } from './artifact-store.js';
import { DesktopDriver } from './desktop-driver.js';
import { ScriptedProvider } from './scripted-provider.js';

const execFileAsync = promisify(execFile);
const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 50));

export interface TrialVariant {
  readonly id: string;
  readonly maxRepairAttempts: number;
  readonly endpoint?: string;
  readonly apiKey?: string;
  readonly model?: string;
}

export interface TrialOptions {
  readonly trialId: string;
  readonly runsRoot: string;
  readonly evalCase: EvalCase;
  readonly variant: TrialVariant;
}

export const readDiagnostics = async (
  path: string,
): Promise<DiagnosticRecord[]> => {
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return [];
    throw error;
  }
  // Only complete lines are visible to a live reader.
  return raw
    .split('\n')
    .slice(0, -1)
    .map((line) => JSON.parse(line) as DiagnosticRecord);
};

const evidence = (
  snapshot: Awaited<ReturnType<DesktopDriver['current']>>,
): MusicEvidence => ({
  revision: snapshot.revision,
  ppq: snapshot.midiDocument.ppq,
  totalTicks: snapshot.totalTicks,
  meterMap: snapshot.meterMap,
  tempoMap: snapshot.tempoMap,
  keyMap: snapshot.keyMap,
  tracks: snapshot.midiDocument.tracks.map((track) => ({
    trackId: track.trackId,
    notes: track.notes,
  })),
  midiBytes: snapshot.midiDocument.fileBytes,
});

const candidateEvidence = async (
  driver: DesktopDriver,
  projectId: ProjectId,
  state: CandidateStateSnapshot,
): Promise<MusicEvidence | null> => {
  if (state.candidate?.state !== 'ready') return null;
  const reference = state.candidatePlaybackSnapshot;
  if (reference?.candidateId !== state.candidate.candidateId)
    throw new Error(
      'Ready Candidate has no matching production playback reference',
    );
  return evidence(
    await driver.snapshot(projectId, { kind: 'candidate', ...reference }),
  );
};

const runTurn = async (
  driver: DesktopDriver,
  projectId: ProjectId,
  executionId: AgentExecutionId,
  diagnosticsPath: string,
  evalCase: EvalCase,
  deadline: number,
): Promise<{ terminal: AgentEvent; outcome: ExecutionOutcome }> => {
  let cancellation: 'script' | 'budget' | undefined;
  const cancel = async () => {
    const response = await driver.agent({
      type: 'agent.execution.cancel',
      requestId: `cancel-${executionId}`,
      projectId,
    });
    if (!response.ok)
      throw new Error(`Production cancellation failed: ${response.code}`);
  };
  for (;;) {
    const records = await readDiagnostics(diagnosticsPath);
    const observations = await driver.events();
    const terminal = observations.find(
      (item) =>
        item.kind === 'agent' &&
        item.value.executionId === executionId &&
        isTerminalAgentEvent(item.value),
    );
    if (terminal?.kind === 'agent') {
      const state = await driver.agent({
        type: 'agent.execution.state',
        requestId: `settled-${executionId}`,
        projectId,
      });
      if (!state.ok)
        throw new Error(`Production state read failed: ${state.code}`);
      if (
        state.result.type === 'agent.execution.stateReported' &&
        !state.result.running
      ) {
        const value = terminal.value;
        return {
          terminal: value,
          outcome:
            cancellation === 'budget'
              ? 'budgetExceeded'
              : value.type === 'agent.executionCancelled'
                ? 'cancelled'
                : value.type === 'agent.executionFailed'
                  ? 'failed'
                  : 'completed',
        };
      }
    }
    const writes = records.some(
      ({ event }) =>
        event.type === 'tool.call.ended' &&
        event.context.executionId === executionId &&
        event.toolName === evalCase.cancelWhen?.toolName &&
        event.status === 'success',
    );
    const calls = records.filter(
      ({ event }) => event.type === 'codex.turn.started',
    ).length;
    const tools = records.filter(
      ({ event }) => event.type === 'tool.call.started',
    ).length;
    const overBudget =
      Date.now() >= deadline ||
      calls >= (evalCase.budget.maxCodexTurns ?? Infinity) ||
      tools >= (evalCase.budget.maxToolCalls ?? Infinity);
    if (cancellation === undefined && (overBudget || writes)) {
      cancellation = overBudget ? 'budget' : 'script';
      await cancel();
    }
    if (Date.now() > deadline + 10_000)
      throw new Error(
        'Production execution did not settle within the trial budget and cancellation grace period',
      );
    await pause();
  }
};

/** The only subject under test is the launched production desktop. */
export const runTrial = async (
  options: TrialOptions,
): Promise<TrialArtifact> => {
  if (options.variant.maxRepairAttempts !== 2)
    throw new Error(
      'The desktop settings API currently supports maxRepairAttempts=2 only',
    );
  const scripted = options.variant.endpoint === undefined;
  if (scripted && !options.evalCase.script)
    throw new Error('Scripted transport tests require a model script');
  const startedMs = Date.now();
  const startedAt = new Date().toISOString();
  const scratch = await mkdtemp(join(tmpdir(), 'agent-desktop-eval-'));
  const store = new ArtifactStore(
    join(options.runsRoot, 'trials', options.trialId),
  );
  const diagnosticsPath = join(scratch, 'agent', 'diagnostics', 'events.jsonl');
  const sink = new InMemoryDiagnostics();
  let driver: DesktopDriver | undefined;
  let provider: ScriptedProvider | undefined;
  let projectId: ProjectId | undefined;
  let currentBefore: MusicEvidence | null = null;
  let currentAfter: MusicEvidence | null = null;
  let stateAfter: TrialArtifact['stateAfter'] = null;
  let executionOutcome: ExecutionOutcome = 'failed';
  let validity: TrialArtifact['validity'] = 'valid';
  let records: DiagnosticRecord[] = [];
  let bridgeEvents: Awaited<ReturnType<DesktopDriver['events']>> = [];
  const turns: TurnArtifact[] = [];
  const failures: string[] = [];
  const cleanupErrors: string[] = [];
  let buildHashes: Readonly<Record<string, string>> | undefined;
  let desktopPid: number | undefined;
  let corePid: number | undefined;
  const describe = (error: unknown) =>
    error instanceof Error ? error.message : String(error);
  try {
    if (scripted && options.evalCase.script) {
      provider = new ScriptedProvider(options.evalCase.script);
      await provider.start();
    }
    const endpoint = provider?.getEndpoint() ?? options.variant.endpoint;
    const model = scripted ? 'scripted-eval-model' : options.variant.model;
    if (!endpoint || !model)
      throw new Error('Provider endpoint and model are required');
    driver = await DesktopDriver.launch(scratch);
    buildHashes = await driver.buildHashes();
    desktopPid = driver.app.process().pid;
    const descriptor = JSON.parse(
      await readFile(join(scratch, 'runtime', 'core.json'), 'utf8'),
    ) as { pid: number };
    corePid = descriptor.pid;
    const settings = await driver.settings({
      provider: 'custom',
      baseUrl: endpoint,
      apiKey: scripted ? 'scripted-eval-key' : (options.variant.apiKey ?? ''),
      model,
    });
    if (!settings.ok)
      throw new Error(`Production settings failed: ${String(settings.code)}`);
    const projectPath = join(scratch, 'project');
    const created = await driver.project({
      type: 'project.create',
      requestId: 'create',
      projectPath,
    });
    if (!created.ok || created.event.type !== 'project.opened')
      throw new Error(
        `Production project creation failed: ${JSON.stringify(created)}`,
      );
    projectId = created.event.project.projectId;
    provider?.setProjectId(projectId);
    if (options.evalCase.initialCompositionAbc) {
      const closed = await driver.project({
        type: 'project.close',
        requestId: 'fixture-close',
      });
      if (!closed.ok || closed.event.type !== 'project.closed')
        throw new Error('Production project close failed');
      // Trusted setup of an isolated fixture. No direct writes once execution starts.
      await writeFile(
        join(projectPath, 'composition.abc'),
        options.evalCase.initialCompositionAbc,
      );
      await execFileAsync(
        'git',
        ['-C', projectPath, 'add', '--', 'composition.abc'],
        { windowsHide: true },
      );
      await execFileAsync(
        'git',
        [
          '-C',
          projectPath,
          'commit',
          '--allow-empty',
          '-m',
          'Eval fixture baseline',
        ],
        { windowsHide: true },
      );
      const opened = await driver.project({
        type: 'project.open',
        requestId: 'fixture-open',
        projectPath,
      });
      if (!opened.ok || opened.event.type !== 'project.opened')
        throw new Error('Production fixture open failed');
    }
    currentBefore = evidence(await driver.current());
    const session = await driver.agent({
      type: 'agent.session.create',
      requestId: 'session',
      projectId,
    });
    if (!session.ok || session.result.type !== 'agent.session.created')
      throw new Error('Production session creation failed');
    const sessionId = session.result.session.sessionId;
    const deadline = Date.now() + options.evalCase.budget.wallTimeMs;
    for (const [index, turn] of options.evalCase.turns.entries()) {
      const previousState = await driver.state(projectId);
      const before =
        (await candidateEvidence(driver, projectId, previousState)) ??
        evidence(await driver.current());
      let task: { taskId: TaskId; candidateId: CandidateId } | undefined;
      if (turn.mode === 'scopedEdit') {
        const started = await driver.candidate({
          type: 'candidate.startTask',
          requestId: `task-${String(index)}`,
          projectId,
          scope: turn.scope,
        });
        if (!started.ok)
          throw new Error(`Production Task creation failed: ${started.code}`);
        const state = await driver.state(projectId);
        if (!state.task)
          throw new Error(
            'Production Task creation did not produce an active Task',
          );
        task = {
          taskId: state.task.taskId,
          candidateId: state.task.candidateId,
        };
      }
      const accepted = await driver.agent({
        type: 'agent.message.send',
        requestId: `send-${String(index)}`,
        projectId,
        sessionId,
        text: turn.text,
        ...(task ? { task } : {}),
      });
      if (!accepted.ok || accepted.result.type !== 'agent.message.accepted')
        throw new Error('Production message was not accepted');
      const executionId = accepted.result.executionId;
      const run = await runTurn(
        driver,
        projectId,
        executionId,
        diagnosticsPath,
        options.evalCase,
        deadline,
      );
      const state = await driver.state(projectId);
      const after = await candidateEvidence(driver, projectId, state);
      const observations = await driver.events();
      const assistantText = observations
        .flatMap((item) =>
          item.kind === 'agent' &&
          item.value.executionId === executionId &&
          item.value.type === 'agent.textDelta'
            ? [item.value.text]
            : [],
        )
        .join('');
      turns.push({
        index,
        mode: turn.mode,
        text: turn.text,
        executionId,
        executionOutcome: run.outcome,
        ...(turn.mode === 'scopedEdit' ? { scope: turn.scope } : {}),
        before,
        after,
        assistantText,
        candidate: state.candidate
          ? {
              candidateId: state.candidate.candidateId,
              state: state.candidate.state,
              revision:
                state.candidatePlaybackSnapshot?.revision ??
                state.candidate.baseRevision,
            }
          : null,
        taskId: state.task?.taskId,
        ...(run.terminal.type === 'agent.executionFailed'
          ? {
              error: { code: run.terminal.code, message: run.terminal.message },
            }
          : {}),
      });
      executionOutcome = run.outcome;
      if (run.outcome !== 'completed') break;
    }
    const state = await driver.state(projectId);
    stateAfter = {
      candidate: state.candidate ? { state: state.candidate.state } : null,
      task: state.task,
    };
    currentAfter = evidence(await driver.current());
    bridgeEvents = await driver.events();
    records = await readDiagnostics(diagnosticsPath);
    if (provider?.getFailure())
      throw new Error(
        `Scripted provider failure: ${String(provider.getFailure())}`,
      );
  } catch (error) {
    failures.push(describe(error));
    validity = 'incomplete';
    executionOutcome = 'failed';
    if (driver) {
      bridgeEvents = await driver.events().catch(() => []);
      if (projectId)
        await driver
          .agent({
            type: 'agent.execution.cancel',
            requestId: 'failure-cancel',
            projectId,
          })
          .catch(() => undefined);
    }
    records = await readDiagnostics(diagnosticsPath).catch(() => []);
  } finally {
    try {
      await driver?.close();
    } catch (error) {
      cleanupErrors.push(describe(error));
    }
    try {
      await provider?.stop();
    } catch (error) {
      cleanupErrors.push(describe(error));
    }
    // Never delete resources whose processes may still hold them.
    if (cleanupErrors.length === 0)
      await rm(scratch, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      }).catch((error: unknown) => {
        cleanupErrors.push(describe(error));
      });
    else cleanupErrors.push(`Private resources retained at ${scratch}`);
  }
  const diagnosticsComplete =
    turns.length > 0 &&
    records.every((record, index) => record.sequence === index + 1) &&
    turns.every((turn) =>
      records.some(
        ({ event }) =>
          event.type === 'execution.settled' &&
          event.executionId === turn.executionId,
      ),
    );
  const eventPropagationComplete = turns.every(
    (turn) =>
      !turn.after ||
      bridgeEvents.some(
        (item) =>
          item.kind === 'candidate' &&
          item.value.event.type === 'candidate.changed' &&
          item.value.event.candidate?.candidateId ===
            turn.candidate?.candidateId &&
          item.value.candidatePlaybackSnapshot?.revision ===
            turn.after?.revision,
      ),
  );
  for (const record of records) sink.record(record.event);
  const captured = sink.snapshot();
  const redact = (value: unknown): unknown => {
    let raw = JSON.stringify(value);
    if (options.variant.apiKey)
      raw = raw.replaceAll(options.variant.apiKey, '[redacted]');
    return JSON.parse(raw) as unknown;
  };
  const trace = await store.writeTrace([
    ...records.map((record) =>
      redact({ source: 'production-agent', ...record }),
    ),
    ...bridgeEvents.map((event) =>
      redact({ source: 'production-bridge', ...event }),
    ),
  ]);
  for (const turn of turns) {
    await store.writeText(
      `turns/${String(turn.index + 1)}/evidence.json`,
      JSON.stringify(turn, null, 2),
    );
    if (turn.after)
      await store.writeBytes(
        `turns/${String(turn.index + 1)}/candidate.mid`,
        new Uint8Array(turn.after.midiBytes),
      );
  }
  const artifact: TrialArtifact = {
    schemaVersion: 2,
    target: 'production-desktop',
    approvalPolicy: 'production-auto-approve',
    trialId: options.trialId,
    caseId: options.evalCase.id,
    variantId: options.variant.id,
    mode: scripted ? 'scripted' : 'provider',
    startedAt,
    durationMs: Date.now() - startedMs,
    ...(projectId ? { projectId } : {}),
    ...(currentBefore
      ? { initialCurrentRevision: currentBefore.revision }
      : {}),
    ...(currentAfter ? { finalCurrentRevision: currentAfter.revision } : {}),
    executionOutcome,
    validity,
    ...(failures[0] ? { invalidReason: failures[0] } : {}),
    turns,
    stateAfter,
    currentBefore,
    currentAfter,
    diagnosticsComplete,
    eventPropagationComplete,
    ...(buildHashes ? { buildHashes } : {}),
    ...(desktopPid !== undefined && corePid !== undefined && records[0]
      ? {
          processIds: {
            desktop: desktopPid,
            core: corePid,
            agent: records[0].pid,
          },
        }
      : {}),
    usage:
      captured.usage && captured.usageComplete && diagnosticsComplete
        ? {
            status: 'reported',
            inputTokens: captured.usage.inputTokens,
            outputTokens: captured.usage.outputTokens,
            totalTokens: captured.usage.totalTokens,
          }
        : {
            status: 'missing',
            reason: 'Incomplete production usage observations',
          },
    codexTurns: records.filter(
      ({ event }) => event.type === 'codex.turn.started',
    ).length,
    toolCalls: records.filter(({ event }) => event.type === 'tool.call.started')
      .length,
    failures,
    cleanupErrors,
    artifactPaths: { trace: trace.relativePath },
  };
  await store.writeManifest(redact(artifact) as TrialArtifact);
  return artifact;
};
