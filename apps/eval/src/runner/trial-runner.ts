import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import {
  createAgentService,
  HttpTaskRollback,
  InMemoryDiagnostics,
  RuntimeDescriptorDiscovery,
  type AgentDiagnosticEvent,
  type AgentDiagnostics,
  type AgentExecutionSettingsPort,
  type AgentService,
} from '@agent-music/agent';
import type {
  AgentEvent,
  AgentSessionId,
  CandidateId,
  ProjectId,
  TaskId,
  TaskScope,
} from '@agent-music/contracts';
import {
  analyzeCanonicalComposition,
  MusicCoreRuntime,
} from '@agent-music/workstation/core-runtime';

import type {
  EvalCase,
  ExecutionOutcome,
  TrialArtifact,
  TurnArtifact,
} from '../domain/index.js';
import { ArtifactStore } from './artifact-store.js';
import { ScriptedProvider } from './scripted-provider.js';
import { ScriptedUser } from './scripted-user.js';

const execFileAsync = promisify(execFile);

const git = async (path: string, ...args: string[]): Promise<void> => {
  await execFileAsync('git', ['-C', path, ...args], {
    encoding: 'utf8',
    windowsHide: true,
  });
};

export interface TrialVariant {
  readonly id: string;
  readonly maxRepairAttempts: number;
  /**
   * A real OpenAI-compatible endpoint. When omitted, the trial uses the
   * deterministic scripted provider from the case.
   */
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

/**
 * Observes every diagnostic event and reports when a named Tool starts, so a
 * scripted cancellation lands on a business event instead of a timer.
 */
export class ToolStartProbe implements AgentDiagnostics {
  private armedTool: string | undefined;
  private fired = false;
  private handler: ((toolName: string) => void) | undefined;

  public constructor(private readonly sink: InMemoryDiagnostics) {}

  public setOnMatch(handler: ((toolName: string) => void) | undefined): void {
    this.handler = handler;
  }

  public arm(toolName: string | undefined): void {
    this.armedTool = toolName;
    this.fired = false;
  }

  public get didFire(): boolean {
    return this.fired;
  }

  public record(event: AgentDiagnosticEvent): void {
    this.sink.record(event);
    if (
      event.type === 'tool.call.started' &&
      this.armedTool !== undefined &&
      event.toolName === this.armedTool &&
      !this.fired
    ) {
      this.fired = true;
      this.handler?.(event.toolName);
    }
  }
}

interface TurnRun {
  readonly terminal: AgentEvent;
  readonly cancelledByScript: boolean;
}

const runTurn = async (
  service: AgentService,
  projectId: ProjectId,
  probe: ToolStartProbe,
  input: {
    readonly sessionId: AgentSessionId;
    readonly text: string;
    readonly task?: {
      readonly taskId: TaskId;
      readonly candidateId: CandidateId;
    };
    readonly wallTimeMs: number;
    readonly cancelWhenTool: string | undefined;
  },
): Promise<TurnRun> => {
  let resolveTerminal: ((event: AgentEvent) => void) | undefined;
  const terminalPromise = new Promise<AgentEvent>((resolve) => {
    resolveTerminal = resolve;
  });
  let cancelledByScript = false;

  const cancel = async (script: boolean): Promise<void> => {
    if (script) {
      cancelledByScript = true;
    }
    try {
      await service.handle(
        {
          type: 'agent.execution.cancel',
          requestId: `cancel-${input.sessionId}`,
          projectId,
        },
        () => undefined,
      );
    } catch {
      // Cancellation may race a naturally finished execution.
    }
  };
  probe.setOnMatch(() => {
    void cancel(true);
  });
  probe.arm(input.cancelWhenTool);

  const started = await service.handle(
    {
      type: 'agent.message.send',
      requestId: `send-${input.sessionId}`,
      projectId,
      sessionId: input.sessionId,
      text: input.text,
      ...(input.task === undefined ? {} : { task: input.task }),
    },
    (event) => {
      if (event.type !== 'agent.textDelta') {
        resolveTerminal?.(event);
      }
    },
  );
  if (started.type !== 'agent.message.accepted') {
    throw new Error(`Agent message was not accepted: ${started.type}`);
  }

  const timeout = setTimeout(() => {
    void cancel(false);
  }, input.wallTimeMs);

  try {
    const terminal = await terminalPromise;
    await service.waitForIdle();
    return { terminal, cancelledByScript };
  } finally {
    clearTimeout(timeout);
    probe.setOnMatch(undefined);
  }
};

const readState = (runtime: MusicCoreRuntime): TrialArtifact['stateAfter'] => {
  const state = runtime.candidates.readState();
  return {
    candidate:
      state.candidate === undefined
        ? undefined
        : { state: state.candidate.state },
    task: state.task,
  };
};

/**
 * Runs one evaluation trial through the real Agent, MCP, and Candidate stack.
 * Only the user's decisions and, for scripted cases, the model provider are
 * deterministic stand-ins.
 */
export const runTrial = async (
  options: TrialOptions,
): Promise<TrialArtifact> => {
  const startedAt = new Date().toISOString();
  const startedMs = Date.now();
  const store = new ArtifactStore(
    join(options.runsRoot, 'trials', options.trialId),
  );
  const scratch = await mkdtemp(
    join(tmpdir(), `agent-eval-${options.trialId}-`),
  );
  const sink = new InMemoryDiagnostics();
  const failures: string[] = [];
  const turns: TurnArtifact[] = [];
  let runtime: MusicCoreRuntime | undefined;
  let service: AgentService | undefined;
  let provider: ScriptedProvider | undefined;
  let probe: ToolStartProbe | undefined;
  let projectId: ProjectId | undefined;
  let initialCurrentRevision = '';
  let finalCurrentRevision: string | undefined;
  let executionOutcome: ExecutionOutcome;
  let validity: TrialArtifact['validity'] = 'valid';
  let invalidReason: string | undefined;
  let stateAfter: TrialArtifact['stateAfter'] = {
    candidate: undefined,
    task: undefined,
  };

  try {
    if (options.evalCase.initialCompositionAbc !== undefined) {
      analyzeCanonicalComposition(options.evalCase.initialCompositionAbc);
    }
    const user = new ScriptedUser(options.evalCase.approvals);
    runtime = new MusicCoreRuntime({
      runtimeDirectory: join(scratch, 'runtime'),
      generationPlanConfirmation: user.generationPlan,
      scopeExtensionConfirmation: user.scopeExtension,
    });
    await runtime.start();
    const projectPath = join(scratch, 'project');
    await runtime.project.createProject(projectPath);
    if (options.evalCase.initialCompositionAbc !== undefined) {
      await writeFile(
        join(projectPath, 'composition.abc'),
        options.evalCase.initialCompositionAbc,
        'utf8',
      );
      await git(projectPath, 'add', '--', 'composition.abc');
      await git(projectPath, 'commit', '-m', 'Eval fixture baseline');
    }
    initialCurrentRevision = (await runtime.project.readCleanCurrent())
      .currentRevision;
    projectId = runtime.project.getProjectId();
    if (projectId === undefined) {
      throw new Error('Eval project did not open');
    }
    const core = runtime;
    const openProjectId = projectId;

    const scripted = options.variant.endpoint === undefined;
    if (scripted) {
      provider = new ScriptedProvider(options.evalCase.script);
      await provider.start();
      provider.setProjectId(openProjectId);
    }
    const endpoint = scripted
      ? provider?.getEndpoint()
      : options.variant.endpoint;
    const model = scripted ? 'scripted-eval-model' : options.variant.model;
    if (endpoint === undefined || model === undefined) {
      throw new Error('Trial provider is not configured');
    }
    const providerFailure = (): string | undefined => provider?.getFailure();

    probe = new ToolStartProbe(sink);
    const settings: AgentExecutionSettingsPort = {
      getActiveModelConfig: () =>
        Promise.resolve({
          id: options.variant.id,
          endpoint,
          apiKey: scripted
            ? 'scripted-eval-key'
            : (options.variant.apiKey ?? ''),
          model,
        }),
      getMaxRepairAttempts: () =>
        Promise.resolve(options.variant.maxRepairAttempts),
    };
    const descriptors = new RuntimeDescriptorDiscovery(
      join(scratch, 'runtime'),
    );
    let invocationCounter = 0;
    service = createAgentService({
      paths: {
        settingsPath: join(scratch, 'agent', 'settings.json'),
        sessionIndexPath: join(scratch, 'agent', 'sessions.json'),
        sessionStorageRoot: join(scratch, 'agent', 'storage'),
        runtimeDirectory: join(scratch, 'runtime'),
      },
      rollback: new HttpTaskRollback({ descriptors }),
      executionSettings: settings,
      diagnostics: {
        diagnostics: probe,
        createInvocationId: () => {
          invocationCounter += 1;
          return `invocation-${String(invocationCounter)}`;
        },
      },
    });
    const agent = service;
    const created = await agent.handle(
      {
        type: 'agent.session.create',
        requestId: 'create-session',
        projectId: openProjectId,
      },
      () => undefined,
    );
    if (created.type !== 'agent.session.created') {
      throw new Error('Agent session was not created');
    }
    const sessionId = created.session.sessionId;

    for (const [index, turn] of options.evalCase.turns.entries()) {
      let task:
        | { readonly taskId: TaskId; readonly candidateId: CandidateId }
        | undefined;
      if (turn.mode === 'scopedEdit') {
        const started = await core.candidates.startTask({
          projectId: openProjectId,
          scope: turn.scope as TaskScope,
        });
        task = {
          taskId: started.taskId,
          candidateId: started.candidateId,
        };
      }

      const run = await runTurn(agent, openProjectId, probe, {
        sessionId,
        text: turn.text,
        ...(task === undefined ? {} : { task }),
        wallTimeMs: options.evalCase.budget.wallTimeMs,
        cancelWhenTool: options.evalCase.cancelWhen?.toolName,
      });
      const state = core.candidates.readState();
      const cancelled =
        run.terminal.type === 'agent.executionCancelled' ||
        (run.cancelledByScript &&
          run.terminal.type === 'agent.executionCompleted');
      let candidateAbc: string | undefined;
      if (state.candidate?.state === 'ready') {
        const source = await core.candidates.readCandidateComposition();
        candidateAbc = source?.compositionSource;
      }
      turns.push({
        index,
        mode: turn.mode,
        text: turn.text,
        executionOutcome: cancelled
          ? 'cancelled'
          : run.terminal.type === 'agent.executionFailed'
            ? 'failed'
            : 'completed',
        candidate:
          state.candidate === undefined
            ? undefined
            : {
                candidateId: state.candidate.candidateId,
                revision: state.candidate.baseRevision,
                state: state.candidate.state,
              },
        taskId: state.task?.taskId,
        ...(candidateAbc === undefined ? {} : { candidateAbc }),
      });
    }

    stateAfter = readState(core);
    finalCurrentRevision = (await core.project.readCleanCurrent())
      .currentRevision;
    const lastTurn = turns.at(-1);
    executionOutcome =
      options.evalCase.cancelWhen !== undefined &&
      (probe.didFire || lastTurn?.executionOutcome === 'cancelled')
        ? 'cancelled'
        : lastTurn?.executionOutcome === 'failed'
          ? 'failed'
          : 'completed';
    const providerError = providerFailure();
    if (providerError !== undefined) {
      validity = 'invalid';
      invalidReason = providerError;
    }
  } catch (error) {
    executionOutcome = 'failed';
    validity = 'incomplete';
    invalidReason = error instanceof Error ? error.message : String(error);
    failures.push(invalidReason);
  } finally {
    await provider?.stop().catch(() => undefined);
    await service?.shutdown().catch(() => undefined);
    await runtime?.close().catch(() => undefined);
    await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  }

  const captured = sink.snapshot();
  const trace = await store.writeTrace(captured.events);
  for (const turn of turns) {
    if (turn.candidateAbc !== undefined) {
      await store.writeText(
        `turns/${String(turn.index + 1)}/candidate.abc`,
        turn.candidateAbc,
      );
    }
  }
  const artifact: TrialArtifact = {
    schemaVersion: 1,
    trialId: options.trialId,
    caseId: options.evalCase.id,
    variantId: options.variant.id,
    mode: options.variant.endpoint === undefined ? 'scripted' : 'provider',
    startedAt,
    durationMs: Date.now() - startedMs,
    projectId: projectId ?? ('' as ProjectId),
    initialCurrentRevision,
    finalCurrentRevision,
    executionOutcome,
    validity,
    ...(invalidReason === undefined ? {} : { invalidReason }),
    turns,
    stateAfter,
    usage:
      captured.usage === undefined || !captured.usageComplete
        ? {
            status: 'missing',
            reason: 'Provider did not report usage for every model call',
          }
        : {
            status: 'reported',
            inputTokens: captured.usage.inputTokens,
            outputTokens: captured.usage.outputTokens,
            totalTokens: captured.usage.totalTokens,
          },
    modelCalls: captured.events.filter(
      (event) => event.type === 'model.call.ended',
    ).length,
    toolCalls: captured.events.filter(
      (event) => event.type === 'tool.call.ended',
    ).length,
    failures,
    artifactPaths: { trace: trace.relativePath },
  };
  await store.writeManifest(artifact);
  return artifact;
};
