import type {
  AgentConversationMessage,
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

export interface LiveAgentState {
  readonly projectId: ProjectId;
  readonly activeSession: AgentSessionSummary | null;
  readonly sessions: readonly AgentSessionSummary[];
  readonly messages: readonly AgentConversationMessage[];
  readonly streamingText: string;
  readonly toolActivity: readonly AgentToolActivity[];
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
  ): Promise<void>;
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
    isExecuting: false,
    activeExecutionId: null,
    error: null,
  };

  const listeners = new Set<(current: LiveAgentState) => void>();
  const settledWaiters = new Set<() => void>();
  const earlyExecutionEvents: AgentEvent[] = [];

  const setState = (patch: Partial<LiveAgentState>): void => {
    state = Object.freeze({
      ...state,
      ...patch,
      ...(patch.isExecuting === false || patch.activeSession
        ? { toolActivity: [] }
        : {}),
    });
    listeners.forEach((listener) => {
      listener(state);
    });
  };

  const handleAgentEvent = (event: AgentEvent): void => {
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
      case 'agent.toolStatus': {
        const { callId, toolName, status } = event;
        const running = state.toolActivity.filter(
          (call) => call.status === 'running' && call.callId !== callId,
        );
        // Short calls can finish between two paints. Keep the last result visible until the next call.
        if (status === 'running' || running.length === 0)
          running.push({ callId, toolName, status });
        setState({ toolActivity: running });
        break;
      }
      case 'agent.textDelta':
        setState({
          streamingText: state.streamingText + event.text,
        });
        break;

      case 'agent.executionCompleted': {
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
    try {
      const activeOutcome = await bridge.dispatchAgent({
        type: 'agent.session.getActive',
        requestId: createRequestId('get-active'),
        projectId: state.projectId,
      });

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
      }

      const sessions = await listSessions();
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
  ): Promise<void> => {
    if (state.isExecuting) {
      setState({
        error: {
          code: 'EXECUTION_IN_PROGRESS',
          message: 'Wait for the current Agent operation to finish.',
        },
      });
      return;
    }
    if (state.activeSession === null) {
      setState({
        error: {
          code: 'NO_ACTIVE_SESSION',
          message: 'Cannot send message without an active session.',
        },
      });
      return;
    }

    const trimmed = text.trim();
    if (trimmed.length === 0) return;

    setState({
      messages: [...state.messages, { role: 'user', text: trimmed }],
      isExecuting: true,
      streamingText: '',
      error: null,
    });

    try {
      const outcome = await bridge.dispatchAgent({
        type: 'agent.message.send',
        requestId: createRequestId('send-message'),
        projectId: state.projectId,
        sessionId: state.activeSession.sessionId,
        text: trimmed,
        ...(task !== undefined ? { task } : {}),
      });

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
    cancel,
    dispose,
  };
};
