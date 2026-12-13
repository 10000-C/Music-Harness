import type {
  AgentConversationMessage,
  AudioAsset,
  AgentEvent,
  AgentExecutionId,
  AgentSessionId,
  AgentSessionSummary,
  AgentToolActivity,
  CandidateId,
  ProjectId,
  TaskId,
} from '@agent-music/contracts';
import type { DesktopBridge } from '../../shared/desktop-bridge.js';
import type { ServiceState } from '../../shared/service-status.js';

import { prepareListening, type AudioDraft } from './listening.js';

interface SendOptions {
  readonly onQueued?: () => void;
  readonly audio?: AudioDraft;
  readonly audioAsset?: AudioAsset;
  readonly mentionsHistory?: boolean;
}

export interface AgentActivityStep extends AgentToolActivity {
  readonly startedAt: number;
  readonly updatedAt: number;
}

export interface LiveAgentState {
  readonly projectId: ProjectId;
  readonly activeSession: AgentSessionSummary | null;
  readonly sessions: readonly AgentSessionSummary[];
  readonly messages: readonly AgentConversationMessage[];
  readonly streamingText: string;
  readonly toolActivity: readonly AgentToolActivity[];
  readonly activityHistory: readonly AgentActivityStep[];
  readonly executionStartedAt: number | null;
  readonly lastActivityAt: number | null;
  readonly isExecuting: boolean;
  readonly activeExecutionId: AgentExecutionId | null;
  readonly error: Readonly<{ code: string; message: string }> | null;
}

export interface CreateLiveAgentAdapterOptions {
  readonly projectId: ProjectId;
  readonly bridge: DesktopBridge;
}

export interface LiveAgentAdapter {
  getState(): LiveAgentState;
  subscribe(listener: (state: LiveAgentState) => void): () => void;
  initialize(): Promise<void>;
  hasRunningExecution(): boolean;
  waitForExecutionSettled(): Promise<void>;
  createSession(): Promise<AgentSessionSummary | null>;
  openSession(sessionId: AgentSessionId): Promise<void>;
  sendMessage(
    text: string,
    task?: { taskId: TaskId; candidateId: CandidateId },
    options?: SendOptions,
  ): Promise<boolean>;
  reconcileServiceState(agentStatus: ServiceState): Promise<void>;
  cancel(): Promise<void>;
  dispose(): void;
}

const createRequestId = (action: string): string =>
  `agent-${action}-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;

export const createLiveAgentAdapter = ({
  projectId,
  bridge,
}: CreateLiveAgentAdapterOptions): LiveAgentAdapter => {
  let state: LiveAgentState = {
    projectId,
    activeSession: null,
    sessions: [],
    messages: [],
    streamingText: '',
    toolActivity: [],
    activityHistory: [],
    executionStartedAt: null,
    lastActivityAt: null,
    isExecuting: false,
    activeExecutionId: null,
    error: null,
  };

  const listeners = new Set<(current: LiveAgentState) => void>();
  const settledWaiters = new Set<() => void>();
  const earlyExecutionEvents: AgentEvent[] = [];
  let disposed = false;
  let retrieved: AudioAsset | undefined;
  let listening: ReturnType<typeof prepareListening> | undefined;
  let initializePromise: Promise<void> | null = null;
  const readState = (): LiveAgentState => state;
  const isDisposed = (): boolean => disposed;

  const setState = (patch: Partial<LiveAgentState>): void => {
    if (isDisposed()) return;
    if (patch.isExecuting === false) {
      retrieved = undefined;
      listening?.dispose();
      listening = undefined;
    }
    state = Object.freeze({
      ...state,
      ...patch,
      ...(patch.isExecuting === false || patch.activeSession
        ? {
            toolActivity: [],
            activityHistory: [],
            executionStartedAt: null,
            lastActivityAt: null,
          }
        : {}),
    });
    listeners.forEach((listener) => {
      listener(state);
    });
  };

  const handleAgentEvent = (event: AgentEvent): void => {
    if (isDisposed()) return;
    if (event.projectId !== state.projectId) return;
    if (event.sessionId !== state.activeSession?.sessionId) return;
    if (!state.isExecuting) return;
    if (state.activeExecutionId === null) {
      // The Main/Agent transport can deliver the first text delta or terminal
      // event before the request/accepted response reaches this adapter. Keep
      // a small bounded buffer and replay it once the authoritative execution
      // id is known; events for another execution are discarded on replay.
      if (earlyExecutionEvents.length >= 64) {
        const index = earlyExecutionEvents.findIndex(
          (item) => item.type === 'agent.toolStatus',
        );
        if (index >= 0) earlyExecutionEvents.splice(index, 1);
        else if (event.type === 'agent.toolStatus') return;
        else earlyExecutionEvents.shift();
      }
      earlyExecutionEvents.push(event);
      return;
    }
    if (event.executionId !== state.activeExecutionId) return;

    switch (event.type) {
      case 'agent.audio.request':
        void listening?.respond(event).catch(() => {
          if (state.activeExecutionId === event.executionId)
            setState({
              error: {
                code: 'AUDIO_SEND_FAILED',
                message: 'Could not deliver audio to the agent.',
              },
            });
        });
        break;
      case 'agent.toolStatus': {
        const { callId, toolName, status, summary } = event;
        const now = Date.now();
        const item: AgentToolActivity = {
          callId,
          toolName,
          status,
          ...(summary === undefined ? {} : { summary }),
        };
        const running = state.toolActivity.filter(
          (call) => call.status === 'running' && call.callId !== callId,
        );
        // Short calls can finish between two paints. Keep the last result visible until the next call.
        if (status === 'running' || running.length === 0) running.push(item);

        const existingIndex = state.activityHistory.findIndex(
          (step) => step.callId === callId,
        );
        let nextHistory: AgentActivityStep[];
        if (existingIndex >= 0) {
          const existing = state.activityHistory[existingIndex];
          nextHistory = state.activityHistory.map((step, index) =>
            index === existingIndex
              ? {
                  ...step,
                  status,
                  ...(summary === undefined ? {} : { summary }),
                  startedAt: existing?.startedAt ?? now,
                  updatedAt: now,
                }
              : step,
          );
        } else {
          nextHistory = [
            ...state.activityHistory.slice(-39),
            { ...item, startedAt: now, updatedAt: now },
          ];
        }
        setState({
          toolActivity: running,
          activityHistory: nextHistory,
          lastActivityAt: now,
        });
        break;
      }
      case 'agent.textDelta':
        if (event.audioAsset) retrieved = event.audioAsset;
        setState({
          streamingText: state.streamingText + event.text,
          lastActivityAt: Date.now(),
        });
        break;

      case 'agent.executionCompleted': {
        const finishedText = state.streamingText.trim();
        const updatedMessages =
          finishedText.length > 0
            ? [
                ...state.messages,
                {
                  role: 'assistant' as const,
                  text: finishedText,
                  ...(retrieved ? { audioAsset: retrieved } : {}),
                },
              ]
            : state.messages;
        setState({
          isExecuting: false,
          activeExecutionId: null,
          streamingText: '',
          messages: updatedMessages,
          error: null,
        });
        break;
      }

      case 'agent.executionFailed': {
        const finishedText = state.streamingText.trim();
        const updatedMessages =
          finishedText.length > 0
            ? [
                ...state.messages,
                { role: 'assistant' as const, text: finishedText },
              ]
            : state.messages;
        setState({
          isExecuting: false,
          activeExecutionId: null,
          streamingText: '',
          messages: updatedMessages,
          error: { code: event.code, message: event.message },
        });
        break;
      }

      case 'agent.executionCancelled': {
        const finishedText = state.streamingText.trim();
        const updatedMessages =
          finishedText.length > 0
            ? [
                ...state.messages,
                {
                  role: 'assistant' as const,
                  text: `${finishedText} [Cancelled]`,
                },
              ]
            : state.messages;
        setState({
          isExecuting: false,
          activeExecutionId: null,
          streamingText: '',
          messages: updatedMessages,
          error: null,
        });
        break;
      }
    }
  };

  const unsubscribeEvent = bridge.onAgentEvent(handleAgentEvent);

  const listSessions = async (): Promise<readonly AgentSessionSummary[]> => {
    const outcome = await bridge.dispatchAgent({
      type: 'agent.session.list',
      requestId: createRequestId('list'),
      projectId: state.projectId,
    });
    if (outcome.ok && outcome.result.type === 'agent.session.listed') {
      setState({ sessions: outcome.result.sessions });
      return outcome.result.sessions;
    }
    return [];
  };

  const initialize = async (): Promise<void> => {
    if (isDisposed() || readState().activeSession !== null) return;
    if (initializePromise !== null) {
      await initializePromise;
      return;
    }

    const run = (async () => {
      try {
        const activeOutcome = await bridge.dispatchAgent({
          type: 'agent.session.getActive',
          requestId: createRequestId('get-active'),
          projectId: readState().projectId,
        });
        if (isDisposed()) return;

        if (
          activeOutcome.ok &&
          activeOutcome.result.type === 'agent.session.active'
        ) {
          const session = activeOutcome.result.session;
          const messages = activeOutcome.result.messages ?? [];
          if (session !== undefined) {
            setState({
              activeSession: session,
              messages,
              error: null,
            });
            void listSessions();
            return;
          }
        } else if (!activeOutcome.ok) {
          setState({
            error: {
              code: activeOutcome.code,
              message: activeOutcome.userMessage,
            },
          });
          return;
        }

        const sessions = await listSessions();
        if (isDisposed()) return;
        if (sessions.length > 0 && sessions[0] !== undefined) {
          await openSession(sessions[0].sessionId);
        } else {
          await createSession();
        }
      } catch (error: unknown) {
        setState({
          error: {
            code: 'AGENT_INIT_FAILED',
            message:
              error instanceof Error
                ? error.message
                : 'Could not initialize Agent session.',
          },
        });
      }
    })();

    initializePromise = run;
    try {
      await run;
    } finally {
      if (initializePromise === run) initializePromise = null;
    }
  };

  const createSession = async (): Promise<AgentSessionSummary | null> => {
    try {
      const outcome = await bridge.dispatchAgent({
        type: 'agent.session.create',
        requestId: createRequestId('create'),
        projectId: state.projectId,
      });
      if (outcome.ok && outcome.result.type === 'agent.session.created') {
        const session = outcome.result.session;
        setState({
          activeSession: session,
          sessions: [...state.sessions, session],
          messages: [],
          streamingText: '',
          error: null,
        });
        return session;
      }
      if (!outcome.ok) {
        setState({
          error: { code: outcome.code, message: outcome.userMessage },
        });
      }
      return null;
    } catch (error: unknown) {
      setState({
        error: {
          code: 'SESSION_CREATE_FAILED',
          message:
            error instanceof Error
              ? error.message
              : 'Failed to create agent session.',
        },
      });
      return null;
    }
  };

  const openSession = async (sessionId: AgentSessionId): Promise<void> => {
    try {
      const outcome = await bridge.dispatchAgent({
        type: 'agent.session.open',
        requestId: createRequestId('open'),
        projectId: state.projectId,
        sessionId,
      });
      if (outcome.ok && outcome.result.type === 'agent.session.opened') {
        setState({
          activeSession: outcome.result.session,
          messages: outcome.result.messages,
          streamingText: '',
          error: null,
        });
      } else if (!outcome.ok) {
        setState({
          error: { code: outcome.code, message: outcome.userMessage },
        });
      }
    } catch (error: unknown) {
      setState({
        error: {
          code: 'SESSION_OPEN_FAILED',
          message:
            error instanceof Error
              ? error.message
              : 'Failed to open agent session.',
        },
      });
    }
  };

  const sendMessage = async (
    text: string,
    task?: { taskId: TaskId; candidateId: CandidateId },
    options?: SendOptions,
  ): Promise<boolean> => {
    const trimmed = text.trim();
    if (trimmed.length === 0 || isDisposed()) return false;

    if (readState().isExecuting) {
      setState({
        error: {
          code: 'EXECUTION_IN_PROGRESS',
          message: 'Wait for the current Agent operation to finish.',
        },
      });
      return false;
    }

    if (readState().activeSession === null) {
      await initialize();
      const afterInit = readState();
      if (isDisposed() || afterInit.isExecuting) return false;
      if (afterInit.activeSession === null) {
        if (afterInit.error === null) {
          setState({
            error: {
              code: 'NO_ACTIVE_SESSION',
              message: 'Cannot send message without an active session.',
            },
          });
        }
        return false;
      }
    }

    const active = readState().activeSession;
    if (active === null) return false;
    let targetSessionId = active.sessionId;
    const startedAt = Date.now();
    listening = options?.audio
      ? prepareListening(options.audio, bridge, projectId)
      : undefined;
    const sources = listening?.sources;
    setState({
      messages: [...readState().messages, { role: 'user', text: trimmed }],
      isExecuting: true,
      streamingText: '',
      toolActivity: [],
      activityHistory: [],
      executionStartedAt: startedAt,
      lastActivityAt: startedAt,
      error: null,
    });
    options?.onQueued?.();

    const dispatchSend = (sessionId: AgentSessionId) =>
      bridge.dispatchAgent({
        type: 'agent.message.send',
        requestId: createRequestId('send-message'),
        projectId: readState().projectId,
        sessionId,
        text: trimmed,
        ...(sources?.length ? { listen: sources } : {}),
        ...(options?.audioAsset ? { audioAsset: options.audioAsset } : {}),
        ...(task !== undefined ? { task } : {}),
      });

    try {
      let outcome = await dispatchSend(targetSessionId);
      if (isDisposed()) return true;

      if (!outcome.ok && outcome.code === 'SESSION_NOT_ACTIVE') {
        const reopen = await bridge.dispatchAgent({
          type: 'agent.session.open',
          requestId: createRequestId('reopen'),
          projectId: readState().projectId,
          sessionId: targetSessionId,
        });
        if (isDisposed()) return true;
        if (reopen.ok && reopen.result.type === 'agent.session.opened') {
          targetSessionId = reopen.result.session.sessionId;
          setState({ activeSession: reopen.result.session });
          outcome = await dispatchSend(targetSessionId);
        } else {
          if (options?.mentionsHistory)
            throw new Error(
              'Cannot move recording mentions into another chat. Reopen the original chat.',
            );
          const recreated = await bridge.dispatchAgent({
            type: 'agent.session.create',
            requestId: createRequestId('recreate'),
            projectId: readState().projectId,
          });
          if (isDisposed()) return true;
          if (
            recreated.ok &&
            recreated.result.type === 'agent.session.created'
          ) {
            targetSessionId = recreated.result.session.sessionId;
            setState({
              activeSession: recreated.result.session,
              sessions: [...readState().sessions, recreated.result.session],
            });
            outcome = await dispatchSend(targetSessionId);
          }
        }
      }
      if (isDisposed()) return true;

      if (outcome.ok && outcome.result.type === 'agent.message.accepted') {
        setState({ activeExecutionId: outcome.result.executionId });
        const buffered = earlyExecutionEvents.splice(0);
        for (const event of buffered) {
          if (event.executionId === outcome.result.executionId) {
            handleAgentEvent(event);
          }
        }
      } else if (!outcome.ok) {
        earlyExecutionEvents.length = 0;
        setState({
          isExecuting: false,
          error: { code: outcome.code, message: outcome.userMessage },
        });
      }
      return true;
    } catch (error: unknown) {
      earlyExecutionEvents.length = 0;
      setState({
        isExecuting: false,
        error: {
          code: 'MESSAGE_SEND_FAILED',
          message:
            error instanceof Error
              ? error.message
              : 'Failed to dispatch message to agent.',
        },
      });
      return true;
    }
  };

  const cancel = async (): Promise<void> => {
    if (!state.isExecuting) return;
    try {
      await bridge.dispatchAgent({
        type: 'agent.execution.cancel',
        requestId: createRequestId('cancel'),
        projectId: state.projectId,
      });
    } catch {
      // Best-effort cancellation dispatch
    }
  };

  const failInterruptedExecution = (): void => {
    const current = readState();
    if (!current.isExecuting) return;
    earlyExecutionEvents.length = 0;
    const partial = current.streamingText.trim();
    const updatedMessages =
      partial.length > 0
        ? [...current.messages, { role: 'assistant' as const, text: partial }]
        : current.messages;
    setState({
      isExecuting: false,
      activeExecutionId: null,
      streamingText: '',
      messages: updatedMessages,
      error: {
        code: 'AGENT_PROCESS_RESTARTED',
        message:
          'The Agent service restarted while starting this turn. Send your request again.',
      },
    });
  };

  const reconcileServiceState = async (
    agentStatus: ServiceState,
  ): Promise<void> => {
    if (isDisposed()) return;
    if (
      agentStatus === 'restarting' ||
      agentStatus === 'failed' ||
      agentStatus === 'stopped'
    ) {
      failInterruptedExecution();
      return;
    }
    if (agentStatus !== 'ready') return;

    const snapshotBefore = readState();
    if (snapshotBefore.activeSession === null) {
      await initialize();
      return;
    }
    if (
      !snapshotBefore.isExecuting ||
      snapshotBefore.activeExecutionId === null
    ) {
      return;
    }
    const checkedExecutionId = snapshotBefore.activeExecutionId;
    try {
      const outcome = await bridge.dispatchAgent({
        type: 'agent.execution.state',
        requestId: createRequestId('exec-state'),
        projectId: snapshotBefore.projectId,
      });
      if (isDisposed()) return;
      if (
        outcome.ok &&
        outcome.result.type === 'agent.execution.stateReported' &&
        !outcome.result.running &&
        readState().activeExecutionId === checkedExecutionId
      ) {
        failInterruptedExecution();
      }
    } catch {
      // Ignore transient query errors; next snapshot update will retry.
    }
  };

  const waitForExecutionSettled = (): Promise<void> => {
    if (!state.isExecuting) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const waiter = (): void => {
        settledWaiters.delete(waiter);
        resolve();
      };
      settledWaiters.add(waiter);
      const listener = (next: LiveAgentState): void => {
        if (!next.isExecuting) {
          listeners.delete(listener);
          waiter();
        }
      };
      listeners.add(listener);
    });
  };

  const dispose = (): void => {
    disposed = true;
    listening?.dispose();
    earlyExecutionEvents.length = 0;
    for (const waiter of [...settledWaiters]) waiter();
    listeners.clear();
    unsubscribeEvent();
  };

  return {
    getState: () => state,
    hasRunningExecution: () => state.isExecuting,
    waitForExecutionSettled,
    subscribe: (listener) => {
      listeners.add(listener);
      listener(state);
      return () => listeners.delete(listener);
    },
    initialize,
    createSession,
    openSession,
    sendMessage,
    reconcileServiceState,
    cancel,
    dispose,
  };
};
