import {
  CurrentPlaybackReader,
  ProjectFoundation,
  ProjectIpcHandler,
} from './index.js';
import {
  CandidateCleanupManager,
  CandidateGitRepository,
  CandidateIpcHandler,
  CandidatePlaybackReader,
  CandidateTransaction,
} from '../candidate/index.js';
import { CompositionPipeline } from '../composition/index.js';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  type CoreProjectRequest,
  type CoreProjectResponse,
} from '../../shared/project-bridge.js';
import {
  isCoreCandidateStateRequest,
  type CandidatePlaybackSnapshotReference,
  type CoreCandidateEventNotification,
  type CoreCandidateRequest,
  type CoreCandidateResponse,
  type CoreCandidateStateResponse,
} from '../../shared/candidate-bridge.js';
import type { CandidateEvent } from '@agent-music/contracts';
import {
  isMainToServiceMessage,
  type ServiceKind,
} from '../../shared/service-lifecycle.js';
import type {
  CorePlaybackResponse,
  CorePlaybackSnapshotResponse,
} from '../../shared/playback-bridge.js';
import { currentPlaybackFailure } from './current-playback-response.js';
import { createAutoApproveConfirmation } from '../mcp/auto-approve-confirmation.js';
import { MusicCoreMcpHttpServer } from '../mcp/music-core-mcp-server.js';
import { MusicCoreToolHost } from '../mcp/music-core-tool-host.js';

const service: ServiceKind = 'core';
const foundation = new ProjectFoundation();
const handler = new ProjectIpcHandler(foundation);
const playback = new CurrentPlaybackReader(foundation);
const candidateRepository = new CandidateGitRepository();
const candidateTransaction = new CandidateTransaction({
  project: foundation,
  composition: new CompositionPipeline(),
  repository: candidateRepository,
  cleanup: new CandidateCleanupManager(candidateRepository),
  createId: randomUUID,
  now: () => new Date().toISOString(),
});
/**
 * One monotonic wire sequence for ALL Candidate/Task events — both the
 * onStateChange pushes (Agent/MCP path) and the command responses from
 * CandidateIpcHandler. The Renderer drops any event whose sequence is not
 * strictly greater than the last one it applied, so two independent counters
 * would make one source's events look stale and get silently discarded.
 */
let candidateSequence = 0;
const nextCandidateSequence = (): number => {
  candidateSequence += 1;
  return candidateSequence;
};
const candidateHandler = new CandidateIpcHandler(
  candidateTransaction,
  nextCandidateSequence,
);
const candidatePlayback = new CandidatePlaybackReader(candidateTransaction);

/**
 * Shared user-level Agent Music home. The Agent process resolves the same
 * root (settings, session storage, runtime descriptor discovery), so both
 * sides must agree on the override and the default.
 */
const agentMusicHome =
  process.env.AGENT_MUSIC_HOME ?? join(homedir(), '.agent-music');

const confirmation = createAutoApproveConfirmation();
const toolHost = new MusicCoreToolHost({
  agent: candidateTransaction,
  control: candidateTransaction,
  generationPlanConfirmation: confirmation.generationPlan,
  scopeExtensionConfirmation: confirmation.scopeExtension,
});
const mcpServer = new MusicCoreMcpHttpServer({
  resolveProjectId: () => foundation.getProjectId(),
  runtimeDirectory: join(agentMusicHome, 'runtime'),
  toolHost,
  control: candidateTransaction,
});

let commandQueue = Promise.resolve();
const utilityParentPort = (
  process as unknown as {
    readonly parentPort?: {
      postMessage(message: unknown): void;
      on(event: 'message', listener: (message: unknown) => void): void;
    };
  }
).parentPort;

const send = (message: unknown): void => {
  utilityParentPort?.postMessage(message);
  process.send?.(message);
};

const failFatal = (code: string, message: string): void => {
  send({ type: 'fatal', protocolVersion: 1, service, code, message });
};

/**
 * Startup diagnostics for the Candidate audition chain. Printed to the
 * supervisor's `[core]` pipe so the running build reports which Candidate
 * branch it serves and every snapshot request/outcome, instead of failing
 * silently in the renderer.
 */
const trace = (event: string, details: Record<string, unknown> = {}): void => {
  process.stdout.write(`[core-trace] ${event} ${JSON.stringify(details)}\n`);
};

const emitCandidateEvent = (
  event: CandidateEvent,
  candidatePlaybackSnapshot: CandidatePlaybackSnapshotReference | null,
): void => {
  const projectId = foundation.getProjectId();
  if (projectId === undefined) {
    return;
  }
  send({
    type: 'candidateState.event',
    protocolVersion: 1,
    projectId,
    event,
    // Null means "staged, audition unavailable" — no Ready Candidate to compile.
    candidatePlaybackSnapshot,
  } satisfies CoreCandidateEventNotification);
  trace('candidateState.event', {
    type: event.type,
    sequence: event.sequence,
    candidateId:
      event.type === 'candidate.changed'
        ? event.candidate?.candidateId
        : undefined,
    candidateState:
      event.type === 'candidate.changed' ? event.candidate?.state : undefined,
    playbackSnapshot: candidatePlaybackSnapshot,
  });
};

/**
 * Pushes the committed Candidate/Task state to the Renderer after any mutation,
 * including the Agent/MCP path which never flows through CandidateIpcHandler.
 * Without this, Agent-driven edits stayed invisible to the UI.
 */
const publishCandidateState = (): void => {
  const { candidate, task } = candidateTransaction.readState();
  const candidatePlaybackSnapshot =
    candidateTransaction.readCandidatePlaybackReference() ?? null;
  const taskSequence = nextCandidateSequence();
  emitCandidateEvent(
    {
      type: 'task.changed',
      requestId: `core-state-${String(taskSequence)}`,
      sequence: taskSequence,
      ...(task === undefined ? {} : { task }),
    },
    candidatePlaybackSnapshot,
  );
  const candidateChangeSequence = nextCandidateSequence();
  emitCandidateEvent(
    {
      type: 'candidate.changed',
      requestId: `core-state-${String(candidateChangeSequence)}`,
      sequence: candidateChangeSequence,
      ...(candidate === undefined ? {} : { candidate }),
    },
    candidatePlaybackSnapshot,
  );
};

candidateTransaction.onStateChange(() => {
  publishCandidateState();
});

const stopMcpServer = async (): Promise<void> => {
  try {
    await mcpServer.stop();
  } catch (error: unknown) {
    send({
      type: 'fatal',
      protocolVersion: 1,
      service,
      code: 'MCP_SERVER_STOP_FAILED',
      message:
        error instanceof Error ? error.message : 'MCP server cleanup failed',
    });
  }
};

process.on('message', (message: unknown) => void handle(message));
utilityParentPort?.on('message', (message: unknown) => void handle(message));

// The MCP server is Core-process-scoped: it starts before any Project is
// open and stays alive across Project close/open. Core only reports ready
// to the supervisor once the descriptor is published, so the Agent can
// never observe a ready Core without a connectable endpoint.
void mcpServer
  .start()
  .then(() => {
    send({ type: 'ready', protocolVersion: 1, service });
  })
  .catch((error: unknown) => {
    failFatal(
      'MCP_SERVER_START_FAILED',
      error instanceof Error ? error.message : 'MCP server failed to start',
    );
    process.exitCode = 1;
    process.exit(1);
  });

const unwrapMessage = (message: unknown): unknown =>
  typeof message === 'object' && message !== null && 'data' in message
    ? (message as { readonly data: unknown }).data
    : message;

const enqueue = async (
  command: CoreProjectRequest['command'],
): Promise<void> => {
  commandQueue = commandQueue
    .then(async () => {
      const event = await handler.handle(command);
      send({
        type: 'projectEvent',
        protocolVersion: 1,
        event,
      } satisfies CoreProjectResponse);
    })
    .catch(() => undefined);
  await commandQueue;
};

const enqueueCandidate = async (
  command: CoreCandidateRequest['command'],
): Promise<void> => {
  commandQueue = commandQueue
    .then(async () => {
      const events = await candidateHandler.handle(command);
      send({
        type: 'candidateEvents',
        protocolVersion: 1,
        requestId: command.requestId,
        events,
      } satisfies CoreCandidateResponse);
    })
    .catch(() => undefined);
  await commandQueue;
};

const handle = async (message: unknown): Promise<void> => {
  message = unwrapMessage(message);
  if (isCoreCandidateStateRequest(message)) {
    const projectId = foundation.getProjectId();
    const { candidate, task } = candidateTransaction.readState();
    trace('candidateState.read', {
      candidateId: candidate?.candidateId,
      candidateState: candidate?.state,
      hasTask: task !== undefined,
    });
    send({
      type: 'candidateState.readResult',
      protocolVersion: 1,
      requestId: message.requestId,
      state: {
        projectId: projectId ?? message.projectId,
        sequence: candidateSequence,
        candidate: candidate ?? null,
        task: task ?? null,
        candidatePlaybackSnapshot:
          candidateTransaction.readCandidatePlaybackReference() ?? null,
      },
    } satisfies CoreCandidateStateResponse);
    return;
  }
  if (isMainToServiceMessage(message)) {
    if (message.type === 'healthCheck') {
      send({
        type: 'healthResult',
        protocolVersion: 1,
        requestId: message.requestId,
      });
      return;
    } else if (message.type === 'shutdown') {
      await commandQueue;
      await handler.handle({
        type: 'project.close',
        requestId: `shutdown-${message.requestId}`,
      });
      // Stop the MCP server last so the Agent process retains its rollback
      // control endpoint for as long as possible during its own shutdown.
      await stopMcpServer();
      send({
        type: 'shutdownComplete',
        protocolVersion: 1,
        requestId: message.requestId,
      });
      process.exit(0);
      return;
    } else if (message.type === 'playback.readCurrent') {
      try {
        const current = await playback.read();
        send({
          type: 'playback.current',
          protocolVersion: 1,
          requestId: message.requestId,
          ...current,
        } satisfies CorePlaybackResponse);
      } catch (error: unknown) {
        // Do not send partially compiled or stale authority data across this
        // boundary. The Renderer can show an actionable fail-safe state.
        send(currentPlaybackFailure(message.requestId, error));
      }
      return;
    } else if (message.type === 'playback.readSnapshot') {
      trace('playback.readSnapshot', { source: message.source });
      if (message.source.kind === 'current') {
        try {
          const current = await playback.read();
          send({
            type: 'playback.snapshot',
            protocolVersion: 1,
            requestId: message.requestId,
            projectId: message.projectId,
            source: message.source,
            revision: current.revision,
            compilation: current.compilation,
            timeline: current.timeline,
          } satisfies CorePlaybackSnapshotResponse);
        } catch (error: unknown) {
          send({
            type: 'playback.snapshotFailed',
            protocolVersion: 1,
            requestId: message.requestId,
            code: 'CURRENT_UNAVAILABLE',
            userMessage:
              error instanceof Error ? error.message : 'Unknown error',
          } satisfies CorePlaybackSnapshotResponse);
        }
      } else {
        try {
          const candidateSnapshot = await candidatePlayback.read();
          trace('playback.readSnapshot.candidate', {
            requested: message.source.candidateId,
            resolved: candidateSnapshot?.candidateId,
            revision: candidateSnapshot?.revision,
          });
          if (candidateSnapshot?.candidateId !== message.source.candidateId) {
            send({
              type: 'playback.snapshotFailed',
              protocolVersion: 1,
              requestId: message.requestId,
              code: 'CANDIDATE_UNAVAILABLE',
              userMessage:
                'The requested Candidate is not available for audition',
            } satisfies CorePlaybackSnapshotResponse);
          } else {
            send({
              type: 'playback.snapshot',
              protocolVersion: 1,
              requestId: message.requestId,
              projectId: message.projectId,
              source: message.source,
              revision: candidateSnapshot.revision,
              compilation: candidateSnapshot.compilation,
              timeline: candidateSnapshot.timeline,
            } satisfies CorePlaybackSnapshotResponse);
          }
        } catch (error: unknown) {
          send({
            type: 'playback.snapshotFailed',
            protocolVersion: 1,
            requestId: message.requestId,
            code: 'COMPILATION_FAILED',
            userMessage:
              error instanceof Error ? error.message : 'Unknown error',
          } satisfies CorePlaybackSnapshotResponse);
        }
      }
      return;
    }
    if (message.type === 'candidateCommand') {
      await enqueueCandidate(message.command);
      return;
    }
    await enqueue(message.command);
    return;
  }
};
