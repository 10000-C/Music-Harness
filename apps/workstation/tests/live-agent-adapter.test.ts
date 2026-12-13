import {
  encodeListeningMp3,
  type ListeningPcm,
} from '../src/renderer/core-client/listening-mp3.js';
import { prepareListening } from '../src/renderer/core-client/listening.js';
import { describe, expect, it, vi } from 'vitest';
import type {
  AgentEvent,
  AgentExecutionId,
  AgentSessionId,
  ProjectId,
} from '@agent-music/contracts';
import { createLiveAgentAdapter } from '../src/renderer/core-client/live-agent-adapter.js';
import type { DesktopBridge } from '../src/shared/desktop-bridge.js';

const projectId = '00000000-0000-4000-8000-000000000002' as ProjectId;
const sessionId = '00000000-0000-4000-8000-000000000001' as AgentSessionId;
const executionId = '00000000-0000-4000-8000-000000000003' as AgentExecutionId;

const createFakeBridge = () => {
  let eventListener: ((event: AgentEvent) => void) | undefined;
  const dispatchAgent = vi.fn();
  const onAgentEvent = vi.fn((listener: (event: AgentEvent) => void) => {
    eventListener = listener;
    return () => {
      eventListener = undefined;
    };
  });

  const emit = (event: AgentEvent) => {
    eventListener?.(event);
  };

  const bridge = {
    dispatchAgent,
    onAgentEvent,
  } as unknown as DesktopBridge;

  return { bridge, dispatchAgent, onAgentEvent, emit };
};

describe('LiveAgentAdapter', () => {
  it('buffers an early Agent event until the accepted execution id is known', async () => {
    const { bridge, dispatchAgent, emit } = createFakeBridge();
    dispatchAgent.mockResolvedValueOnce({
      ok: true,
      result: {
        type: 'agent.session.active',
        requestId: 'req-active',
        session: {
          sessionId,
          projectId,
          createdAt: '2026-09-11T00:00:00.000Z',
        },
        messages: [],
      },
    });
    dispatchAgent.mockResolvedValueOnce({
      ok: true,
      result: {
        type: 'agent.session.listed',
        requestId: 'req-list',
        sessions: [],
      },
    });
    let accept!: (value: unknown) => void;
    dispatchAgent.mockReturnValueOnce(
      new Promise((resolve) => {
        accept = resolve;
      }),
    );

    const adapter = createLiveAgentAdapter({ projectId, bridge });
    await adapter.initialize();
    const sending = adapter.sendMessage('Keep the first response');
    emit({
      type: 'agent.textDelta',
      projectId,
      sessionId,
      executionId,
      text: 'Buffered response',
    });
    emit({
      type: 'agent.executionCompleted',
      projectId,
      sessionId,
      executionId,
    });

    accept({
      ok: true,
      result: {
        type: 'agent.message.accepted',
        requestId: 'req-send',
        executionId,
      },
    });
    await sending;

    expect(adapter.getState().isExecuting).toBe(false);
    expect(adapter.getState().messages).toEqual([
      { role: 'user', text: 'Keep the first response' },
      { role: 'assistant', text: 'Buffered response' },
    ]);
  });

  it.each([
    'agent.executionCompleted',
    'agent.executionCancelled',
    'agent.executionFailed',
  ] as const)(
    'tracks overlapping tool calls and clears activity on %s',
    async (type) => {
      const { bridge, dispatchAgent, emit } = createFakeBridge();
      dispatchAgent
        .mockResolvedValueOnce({
          ok: true,
          result: {
            type: 'agent.session.active',
            session: {
              sessionId,
              projectId,
              createdAt: '2026-09-11T00:00:00.000Z',
            },
            messages: [],
          },
        })
        .mockResolvedValueOnce({
          ok: true,
          result: { type: 'agent.session.listed', sessions: [] },
        })
        .mockResolvedValueOnce({
          ok: true,
          result: { type: 'agent.message.accepted', executionId },
        });
      const adapter = createLiveAgentAdapter({ projectId, bridge });
      await adapter.initialize();
      const identity = { sessionId, projectId, executionId };
      const first = {
        type: 'agent.toolStatus',
        ...identity,
        callId: 'one',
        toolName: 'getTaskContext',
        status: 'running',
      } as const;
      const second = {
        ...first,
        callId: 'two',
        toolName: 'getScopedComposition',
      };
      const sending = adapter.sendMessage('Make a bridge');
      emit(first);
      await sending;
      emit({
        ...first,
        executionId: '00000000-0000-4000-8000-000000000004' as AgentExecutionId,
        callId: 'stale',
      });
      emit(second);
      emit(second);
      const calls = () =>
        adapter
          .getState()
          .toolActivity.map((call) => [call.toolName, call.status]);
      expect(calls()).toEqual([
        ['getTaskContext', 'running'],
        ['getScopedComposition', 'running'],
      ]);
      emit({ ...second, status: 'succeeded' });
      expect(calls()).toEqual([['getTaskContext', 'running']]);
      emit({ ...first, status: 'failed' });
      expect(calls()).toEqual([['getTaskContext', 'failed']]);
      expect(adapter.hasRunningExecution()).toBe(true);
      emit({ ...first, callId: 'retry' });
      if (type === 'agent.executionFailed')
        emit({ type, ...identity, code: 'FAILED', message: 'Stopped' });
      else emit({ type, ...identity });
      emit(second);
      expect(calls()).toEqual([]);
      expect(adapter.getState().messages).toEqual([
        { role: 'user', text: 'Make a bridge' },
      ]);
      adapter.dispose();
    },
  );

  it('rejects re-entrant messages while an execution is active', async () => {
    const { bridge, dispatchAgent } = createFakeBridge();
    dispatchAgent.mockResolvedValueOnce({
      ok: true,
      result: {
        type: 'agent.session.active',
        requestId: 'req-active',
        session: {
          sessionId,
          projectId,
          createdAt: '2026-09-11T00:00:00.000Z',
        },
        messages: [],
      },
    });
    dispatchAgent.mockResolvedValueOnce({
      ok: true,
      result: {
        type: 'agent.session.listed',
        requestId: 'req-list',
        sessions: [],
      },
    });
    dispatchAgent.mockResolvedValueOnce({
      ok: true,
      result: {
        type: 'agent.message.accepted',
        requestId: 'req-send',
        executionId,
      },
    });

    const adapter = createLiveAgentAdapter({ projectId, bridge });
    await adapter.initialize();
    await adapter.sendMessage('First request');
    await adapter.sendMessage('Second request');

    expect(dispatchAgent).toHaveBeenCalledTimes(3);
    expect(adapter.getState().messages).toEqual([
      { role: 'user', text: 'First request' },
    ]);
    expect(adapter.getState().error).toEqual({
      code: 'EXECUTION_IN_PROGRESS',
      message: 'Wait for the current Agent operation to finish.',
    });
  });

  it('initializes by opening active session and recovering conversation messages', async () => {
    const { bridge, dispatchAgent } = createFakeBridge();
    dispatchAgent.mockResolvedValueOnce({
      ok: true,
      result: {
        type: 'agent.session.active',
        requestId: 'req-active',
        session: {
          sessionId,
          projectId,
          createdAt: '2026-09-11T00:00:00.000Z',
        },
        messages: [{ role: 'assistant', text: 'Hello from previous session' }],
      },
    });
    dispatchAgent.mockResolvedValueOnce({
      ok: true,
      result: {
        type: 'agent.session.listed',
        requestId: 'req-list',
        sessions: [
          { sessionId, projectId, createdAt: '2026-09-11T00:00:00.000Z' },
        ],
      },
    });

    const adapter = createLiveAgentAdapter({ projectId, bridge });
    await adapter.initialize();

    const state = adapter.getState();
    expect(state.activeSession?.sessionId).toBe(sessionId);
    expect(state.messages).toEqual([
      { role: 'assistant', text: 'Hello from previous session' },
    ]);
  });

  it('creates a new session if no active session or listed session exists', async () => {
    const { bridge, dispatchAgent } = createFakeBridge();
    // getActive returns no session
    dispatchAgent.mockResolvedValueOnce({
      ok: true,
      result: {
        type: 'agent.session.active',
        requestId: 'req-active',
      },
    });
    // list returns empty
    dispatchAgent.mockResolvedValueOnce({
      ok: true,
      result: {
        type: 'agent.session.listed',
        requestId: 'req-list',
        sessions: [],
      },
    });
    // create returns new session
    dispatchAgent.mockResolvedValueOnce({
      ok: true,
      result: {
        type: 'agent.session.created',
        requestId: 'req-create',
        session: {
          sessionId,
          projectId,
          createdAt: '2026-09-11T00:00:00.000Z',
        },
      },
    });

    const adapter = createLiveAgentAdapter({ projectId, bridge });
    await adapter.initialize();

    const state = adapter.getState();
    expect(state.activeSession?.sessionId).toBe(sessionId);
    expect(state.messages).toEqual([]);
  });

  it('streams text deltas and finalizes message on execution completion', async () => {
    const { bridge, dispatchAgent, emit } = createFakeBridge();
    dispatchAgent.mockResolvedValueOnce({
      ok: true,
      result: {
        type: 'agent.session.active',
        requestId: 'req-active',
        session: {
          sessionId,
          projectId,
          createdAt: '2026-09-11T00:00:00.000Z',
        },
        messages: [],
      },
    });
    dispatchAgent.mockResolvedValueOnce({
      ok: true,
      result: {
        type: 'agent.session.listed',
        requestId: 'req-list',
        sessions: [],
      },
    });
    dispatchAgent.mockResolvedValueOnce({
      ok: true,
      result: {
        type: 'agent.message.accepted',
        requestId: 'req-send',
        executionId,
      },
    });

    const adapter = createLiveAgentAdapter({ projectId, bridge });
    await adapter.initialize();

    await adapter.sendMessage('Add a drum groove');
    expect(adapter.getState().isExecuting).toBe(true);
    expect(adapter.getState().messages).toEqual([
      { role: 'user', text: 'Add a drum groove' },
    ]);

    emit({
      type: 'agent.textDelta',
      projectId,
      sessionId,
      executionId,
      text: 'Creating drum pattern… ',
    });
    expect(adapter.getState().streamingText).toBe('Creating drum pattern… ');

    emit({
      type: 'agent.textDelta',
      projectId,
      sessionId,
      executionId,
      text: 'Adding hi-hats.',
    });
    expect(adapter.getState().streamingText).toBe(
      'Creating drum pattern… Adding hi-hats.',
    );

    emit({
      type: 'agent.executionCompleted',
      projectId,
      sessionId,
      executionId,
    });

    const finalState = adapter.getState();
    expect(finalState.isExecuting).toBe(false);
    expect(finalState.streamingText).toBe('');
    expect(finalState.messages).toEqual([
      { role: 'user', text: 'Add a drum groove' },
      {
        role: 'assistant',
        text: 'Creating drum pattern… Adding hi-hats.',
      },
    ]);
  });

  it('handles execution failure and records error state', async () => {
    const { bridge, dispatchAgent, emit } = createFakeBridge();
    dispatchAgent.mockResolvedValueOnce({
      ok: true,
      result: {
        type: 'agent.session.active',
        requestId: 'req-active',
        session: {
          sessionId,
          projectId,
          createdAt: '2026-09-11T00:00:00.000Z',
        },
        messages: [],
      },
    });
    dispatchAgent.mockResolvedValueOnce({
      ok: true,
      result: {
        type: 'agent.session.listed',
        requestId: 'req-list',
        sessions: [],
      },
    });
    dispatchAgent.mockResolvedValueOnce({
      ok: true,
      result: {
        type: 'agent.message.accepted',
        requestId: 'req-send',
        executionId,
      },
    });

    const adapter = createLiveAgentAdapter({ projectId, bridge });
    await adapter.initialize();

    await adapter.sendMessage('Shape chords');
    emit({
      type: 'agent.textDelta',
      projectId,
      sessionId,
      executionId,
      text: 'Starting analysis…',
    });

    emit({
      type: 'agent.executionFailed',
      projectId,
      sessionId,
      executionId,
      code: 'PROVIDER_ERROR',
      message: 'Rate limit exceeded.',
    });

    const state = adapter.getState();
    expect(state.isExecuting).toBe(false);
    expect(state.error).toEqual({
      code: 'PROVIDER_ERROR',
      message: 'Rate limit exceeded.',
    });
    expect(state.messages).toEqual([
      { role: 'user', text: 'Shape chords' },
      { role: 'assistant', text: 'Starting analysis…' },
    ]);
  });

  it('ignores late events from another execution or session', async () => {
    const { bridge, dispatchAgent, emit } = createFakeBridge();
    dispatchAgent.mockResolvedValueOnce({
      ok: true,
      result: {
        type: 'agent.session.active',
        requestId: 'req-active',
        session: {
          sessionId,
          projectId,
          createdAt: '2026-09-11T00:00:00.000Z',
        },
        messages: [],
      },
    });
    dispatchAgent.mockResolvedValueOnce({
      ok: true,
      result: {
        type: 'agent.session.listed',
        requestId: 'req-list',
        sessions: [],
      },
    });
    dispatchAgent.mockResolvedValueOnce({
      ok: true,
      result: {
        type: 'agent.message.accepted',
        requestId: 'req-send',
        executionId,
      },
    });

    const adapter = createLiveAgentAdapter({ projectId, bridge });
    await adapter.initialize();
    await adapter.sendMessage('Keep this execution isolated');

    emit({
      type: 'agent.textDelta',
      projectId,
      sessionId,
      executionId: '00000000-0000-4000-8000-000000000099' as AgentExecutionId,
      text: 'late text',
    });
    emit({
      type: 'agent.executionFailed',
      projectId,
      sessionId: '00000000-0000-4000-8000-000000000098' as AgentSessionId,
      executionId,
      code: 'LATE',
      message: 'late failure',
    });

    expect(adapter.getState().streamingText).toBe('');
    expect(adapter.getState().error).toBeNull();
    expect(adapter.getState().isExecuting).toBe(true);
  });

  it('exposes a settlement barrier for Project switching', async () => {
    const { bridge, dispatchAgent, emit } = createFakeBridge();
    dispatchAgent.mockResolvedValueOnce({
      ok: true,
      result: {
        type: 'agent.session.active',
        requestId: 'req-active',
        session: {
          sessionId,
          projectId,
          createdAt: '2026-09-11T00:00:00.000Z',
        },
        messages: [],
      },
    });
    dispatchAgent.mockResolvedValueOnce({
      ok: true,
      result: {
        type: 'agent.session.listed',
        requestId: 'req-list',
        sessions: [],
      },
    });
    dispatchAgent.mockResolvedValueOnce({
      ok: true,
      result: {
        type: 'agent.message.accepted',
        requestId: 'req-send',
        executionId,
      },
    });

    const adapter = createLiveAgentAdapter({ projectId, bridge });
    await adapter.initialize();
    expect(adapter.hasRunningExecution()).toBe(false);
    await adapter.sendMessage('Wait for a safe project switch');
    expect(adapter.hasRunningExecution()).toBe(true);

    let settled = false;
    const barrier = adapter.waitForExecutionSettled().then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    emit({
      type: 'agent.executionCompleted',
      projectId,
      sessionId,
      executionId,
    });
    await barrier;
    expect(settled).toBe(true);
    expect(adapter.hasRunningExecution()).toBe(false);
  });

  it('marks message as cancelled when execution is cancelled', async () => {
    const { bridge, dispatchAgent, emit } = createFakeBridge();
    dispatchAgent.mockResolvedValueOnce({
      ok: true,
      result: {
        type: 'agent.session.active',
        requestId: 'req-active',
        session: {
          sessionId,
          projectId,
          createdAt: '2026-09-11T00:00:00.000Z',
        },
        messages: [],
      },
    });
    dispatchAgent.mockResolvedValueOnce({
      ok: true,
      result: {
        type: 'agent.session.listed',
        requestId: 'req-list',
        sessions: [],
      },
    });
    dispatchAgent.mockResolvedValueOnce({
      ok: true,
      result: {
        type: 'agent.message.accepted',
        requestId: 'req-send',
        executionId,
      },
    });
    dispatchAgent.mockResolvedValueOnce({
      ok: true,
      result: {
        type: 'agent.execution.cancelAccepted',
        requestId: 'req-cancel',
      },
    });

    const adapter = createLiveAgentAdapter({ projectId, bridge });
    await adapter.initialize();

    await adapter.sendMessage('Reharmonize verse');
    emit({
      type: 'agent.textDelta',
      projectId,
      sessionId,
      executionId,
      text: 'Partial thought',
    });

    await adapter.cancel();
    emit({
      type: 'agent.executionCancelled',
      projectId,
      sessionId,
      executionId,
    });

    const state = adapter.getState();
    expect(state.isExecuting).toBe(false);
    expect(state.messages).toEqual([
      { role: 'user', text: 'Reharmonize verse' },
      { role: 'assistant', text: 'Partial thought [Cancelled]' },
    ]);
  });

  it('initializes an active session automatically when sendMessage runs before initialization finishes', async () => {
    const { bridge, dispatchAgent } = createFakeBridge();
    dispatchAgent
      .mockResolvedValueOnce({
        ok: true,
        result: {
          type: 'agent.session.active',
          requestId: 'req-active',
          session: {
            sessionId,
            projectId,
            createdAt: '2026-09-11T00:00:00.000Z',
          },
          messages: [],
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        result: {
          type: 'agent.session.listed',
          requestId: 'req-list',
          sessions: [
            { sessionId, projectId, createdAt: '2026-09-11T00:00:00.000Z' },
          ],
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        result: {
          type: 'agent.message.accepted',
          requestId: 'req-send',
          executionId,
        },
      });

    const adapter = createLiveAgentAdapter({ projectId, bridge });
    const onQueued = vi.fn();
    const accepted = await adapter.sendMessage(
      'Layer a bright arpeggio on top',
      undefined,
      { onQueued },
    );

    expect(accepted).toBe(true);
    expect(onQueued).toHaveBeenCalledTimes(1);
    expect(adapter.getState().activeSession?.sessionId).toBe(sessionId);
    expect(adapter.getState().messages).toEqual([
      { role: 'user', text: 'Layer a bright arpeggio on top' },
    ]);
    expect(adapter.getState().isExecuting).toBe(true);
  });

  it('does not invoke onQueued or swallow the prompt when Agent is unavailable during initialization', async () => {
    const { bridge, dispatchAgent } = createFakeBridge();
    dispatchAgent.mockResolvedValueOnce({
      ok: false,
      code: 'AGENT_UNAVAILABLE',
      userMessage: 'Agent service is not ready.',
    });

    const adapter = createLiveAgentAdapter({ projectId, bridge });
    const onQueued = vi.fn();
    const accepted = await adapter.sendMessage(
      'Keep my draft intact',
      undefined,
      { onQueued },
    );

    expect(accepted).toBe(false);
    expect(onQueued).not.toHaveBeenCalled();
    expect(adapter.getState().messages).toEqual([]);
    expect(adapter.getState().error).toEqual({
      code: 'AGENT_UNAVAILABLE',
      message: 'Agent service is not ready.',
    });

    // Once Agent comes ready, sending retries initialization and succeeds cleanly.
    dispatchAgent
      .mockResolvedValueOnce({
        ok: true,
        result: {
          type: 'agent.session.active',
          requestId: 'req-active',
          session: {
            sessionId,
            projectId,
            createdAt: '2026-09-11T00:00:00.000Z',
          },
          messages: [],
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        result: {
          type: 'agent.session.listed',
          requestId: 'req-list',
          sessions: [
            { sessionId, projectId, createdAt: '2026-09-11T00:00:00.000Z' },
          ],
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        result: {
          type: 'agent.message.accepted',
          requestId: 'req-send',
          executionId,
        },
      });

    const retryAccepted = await adapter.sendMessage(
      'Keep my draft intact',
      undefined,
      { onQueued },
    );
    expect(retryAccepted).toBe(true);
    expect(onQueued).toHaveBeenCalledTimes(1);
    expect(adapter.getState().messages).toEqual([
      { role: 'user', text: 'Keep my draft intact' },
    ]);
  });

  it('re-opens the session and retries once if agent.message.send returns SESSION_NOT_ACTIVE', async () => {
    const { bridge, dispatchAgent } = createFakeBridge();
    const session = {
      sessionId,
      projectId,
      createdAt: '2026-09-11T00:00:00.000Z',
    };
    dispatchAgent
      .mockResolvedValueOnce({
        ok: true,
        result: {
          type: 'agent.session.active',
          requestId: 'req-active',
          session,
          messages: [],
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        result: {
          type: 'agent.session.listed',
          requestId: 'req-list',
          sessions: [session],
        },
      })
      .mockResolvedValueOnce({
        ok: false,
        code: 'SESSION_NOT_ACTIVE',
        userMessage: 'Agent message must target the active Project Session',
      })
      .mockResolvedValueOnce({
        ok: true,
        result: {
          type: 'agent.session.opened',
          requestId: 'req-reopen',
          session,
          messages: [],
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        result: {
          type: 'agent.message.accepted',
          requestId: 'req-send-retry',
          executionId,
        },
      });

    const adapter = createLiveAgentAdapter({ projectId, bridge });
    await adapter.initialize();
    const accepted = await adapter.sendMessage('Soften the snare velocity');

    expect(accepted).toBe(true);
    expect(adapter.getState().isExecuting).toBe(true);
    expect(adapter.getState().activeExecutionId).toBe(executionId);
    expect(adapter.getState().error).toBeNull();
    expect(adapter.getState().messages).toEqual([
      { role: 'user', text: 'Soften the snare velocity' },
    ]);
  });

  it('unlocks a stuck execution when the Agent service restarts mid-turn', async () => {
    const { bridge, dispatchAgent } = createFakeBridge();
    const session = {
      sessionId,
      projectId,
      createdAt: '2026-09-11T00:00:00.000Z',
    };
    dispatchAgent
      .mockResolvedValueOnce({
        ok: true,
        result: {
          type: 'agent.session.active',
          requestId: 'req-active',
          session,
          messages: [],
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        result: {
          type: 'agent.session.listed',
          requestId: 'req-list',
          sessions: [session],
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        result: {
          type: 'agent.message.accepted',
          requestId: 'req-send',
          executionId,
        },
      });

    const adapter = createLiveAgentAdapter({ projectId, bridge });
    await adapter.initialize();
    await adapter.sendMessage('Write a Bb melody motif');
    expect(adapter.getState().isExecuting).toBe(true);

    await adapter.reconcileServiceState('restarting');
    expect(adapter.getState().isExecuting).toBe(false);
    expect(adapter.getState().activeExecutionId).toBeNull();
    expect(adapter.getState().error?.code).toBe('AGENT_PROCESS_RESTARTED');
    expect(adapter.getState().messages).toEqual([
      { role: 'user', text: 'Write a Bb melody motif' },
    ]);
  });

  it('preserves chronological activityHistory with semantic summaries across completed steps', async () => {
    const { bridge, dispatchAgent, emit } = createFakeBridge();
    const session = {
      sessionId,
      projectId,
      createdAt: '2026-09-11T00:00:00.000Z',
    };
    dispatchAgent
      .mockResolvedValueOnce({
        ok: true,
        result: {
          type: 'agent.session.active',
          requestId: 'req-active',
          session,
          messages: [],
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        result: {
          type: 'agent.session.listed',
          requestId: 'req-list',
          sessions: [session],
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        result: {
          type: 'agent.message.accepted',
          requestId: 'req-send',
          executionId,
        },
      });

    const adapter = createLiveAgentAdapter({ projectId, bridge });
    await adapter.initialize();
    await adapter.sendMessage('Build a 16-bar arrangement');
    expect(adapter.getState().executionStartedAt).not.toBeNull();

    const base = { projectId, sessionId, executionId };
    emit({
      type: 'agent.toolStatus',
      ...base,
      callId: 'c1',
      toolName: 'resizeComposition',
      status: 'running',
      summary: '16 bars',
    });
    emit({
      type: 'agent.toolStatus',
      ...base,
      callId: 'c1',
      toolName: 'resizeComposition',
      status: 'succeeded',
      summary: '16 bars',
    });
    emit({
      type: 'agent.toolStatus',
      ...base,
      callId: 'c2',
      toolName: 'replaceScopedMusic',
      status: 'running',
      summary: 'Drums, Bass',
    });

    const history = adapter.getState().activityHistory;
    expect(
      history.map((s) => [s.callId, s.toolName, s.status, s.summary]),
    ).toEqual([
      ['c1', 'resizeComposition', 'succeeded', '16 bars'],
      ['c2', 'replaceScopedMusic', 'running', 'Drums, Bass'],
    ]);
    expect(adapter.getState().lastActivityAt).not.toBeNull();

    emit({ type: 'agent.executionCompleted', ...base });
    expect(adapter.getState().activityHistory).toEqual([]);
    expect(adapter.getState().executionStartedAt).toBeNull();
  });
});

it('shares one decode across excerpts, releases at the end and can replay the original file', async () => {
  const { bridge, dispatchAgent } = createFakeBridge();
  dispatchAgent.mockResolvedValue({ ok: true });
  const decode = vi.fn(() =>
    Promise.resolve({
      sampleRate: 24000,
      length: 4800,
      duration: 0.2,
      numberOfChannels: 1,
      getChannelData: () => new Float32Array(4800).fill(0.25),
    }),
  );
  vi.stubGlobal(
    'OfflineAudioContext',
    class {
      decodeAudioData = decode;
    },
  );
  vi.stubGlobal(
    'Worker',
    class {
      onmessage?: (event: { data: Blob }) => void;
      postMessage(pcm: ListeningPcm) {
        this.onmessage?.({ data: encodeListeningMp3(pcm) });
      }
      terminate() {}
    },
  );
  vi.stubGlobal(
    'FileReader',
    class {
      result = '';
      onloadend?: () => void;
      abort() {}
      readAsDataURL(blob: Blob) {
        void blob.arrayBuffer().then((bytes) => {
          this.result =
            `data:${blob.type};base64,` + Buffer.from(bytes).toString('base64');
          this.onloadend?.();
        });
      }
    },
  );
  const listening = prepareListening(
    { reference: new File(['sound'], 'ref.wav') },
    bridge,
    projectId,
  );
  const request = (startSeconds: number) =>
    listening.respond({
      type: 'agent.audio.request',
      projectId,
      sessionId,
      executionId,
      clipId: crypto.randomUUID(),
      request: { source: 'reference', startSeconds, durationSeconds: 0.1 },
    });
  try {
    await request(0);
    await request(0.1);
    expect(decode).toHaveBeenCalledTimes(1);
    expect(dispatchAgent.mock.calls[1]?.[0]).toMatchObject({
      clip: { ok: true, more: false, seconds: 0.1 },
    });
    await request(0);
    expect(decode).toHaveBeenCalledTimes(2);
    expect(dispatchAgent.mock.calls[2]?.[0]).toMatchObject({
      clip: { ok: true, more: true, seconds: 0.1 },
    });
  } finally {
    listening.dispose();
    vi.unstubAllGlobals();
  }
});

it('indexes retrieved recordings on completion and never grants reference access for a mention', async () => {
  const { bridge, dispatchAgent, emit } = createFakeBridge();
  const asset = { name: 'loop.wav', sha256: 'a'.repeat(64) };
  dispatchAgent
    .mockResolvedValueOnce({
      ok: true,
      result: {
        type: 'agent.session.active',
        session: { sessionId, projectId, createdAt: '2026-12-13' },
        messages: [],
      },
    })
    .mockResolvedValueOnce({
      ok: true,
      result: { type: 'agent.session.listed', sessions: [] },
    })
    .mockResolvedValue({
      ok: true,
      result: { type: 'agent.message.accepted', executionId },
    });
  const adapter = createLiveAgentAdapter({ projectId, bridge });
  await adapter.initialize();
  await adapter.sendMessage('listen', undefined, {
    audio: { reference: new File(['a'], 'loop.wav') },
    audioAsset: asset,
  });
  expect(dispatchAgent.mock.calls.at(-1)?.[0]).toMatchObject({
    audioAsset: asset,
    listen: ['reference'],
  });
  emit({
    type: 'agent.textDelta',
    sessionId,
    projectId,
    executionId,
    text: 'Done',
    audioAsset: asset,
  });
  emit({ type: 'agent.executionCompleted', sessionId, projectId, executionId });
  expect(adapter.getState().messages.at(-1)?.audioAsset).toEqual(asset);
  await adapter.sendMessage('mention', undefined, {
    audio: { currentRevision: 'rev' },
    mentionsHistory: true,
  });
  expect(dispatchAgent.mock.calls.at(-1)?.[0]).toMatchObject({
    listen: ['current', 'candidate'],
  });
  expect(dispatchAgent.mock.calls.at(-1)?.[0]).not.toHaveProperty('audioAsset');
  emit({
    type: 'agent.textDelta',
    sessionId,
    projectId,
    executionId,
    text: 'Another reply',
  });
  emit({ type: 'agent.executionCompleted', sessionId, projectId, executionId });
  expect(adapter.getState().messages.at(-1)).not.toHaveProperty('audioAsset');
  adapter.dispose();
});
