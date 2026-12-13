import { useEffect, useId, useRef, useState } from 'react';
import { CheckCircleIcon } from '@phosphor-icons/react/CheckCircle';
import { WarningCircleIcon } from '@phosphor-icons/react/WarningCircle';
import { PaperPlaneTiltIcon } from '@phosphor-icons/react/PaperPlaneTilt';
import { PlusIcon } from '@phosphor-icons/react/Plus';
import logoImg from '../../logo.png';
import { StopIcon } from '@phosphor-icons/react/Stop';
import type { AgentSessionId } from '@agent-music/contracts';
import type { LiveAgentState } from '../../core-client/live-agent-adapter.js';

import { useAudioDraft } from './audio-draft.js';
import type { AudioDraft } from '../../core-client/listening.js';

const toolLabels: Readonly<Record<string, string>> = {
  listenReference: 'Listen to reference audio',
  listenCandidate: 'Render and listen to Candidate',
  searchSkills: 'Find arranging skills',
  getSkill: 'Read arranging workflow',
  getSkillReference: 'Read style guide',
  getTaskContext: 'Read edit scope',
  getScopedComposition: 'Read arrangement',
  listEffectOptions: 'Browse effects and presets',
  setTrackEffects: 'Update track effects',
  listSoundOptions: 'Browse instrument presets',
  getTrackSound: 'Read track sound and mix',
  updateTrackSound: 'Adjust instrument and brightness',
  updateTrackMix: 'Adjust volume and pan',
  submitGenerationPlan: 'Submit arrangement plan',
  requestScopeExtension: 'Request a wider selection',
  getOperation: 'Check task status',
  cancelOperation: 'Cancel operation',
  replaceScopedMusic: 'Edit selected music',
  updateMusicalProperties: 'Update tempo and meter',
  resizeComposition: 'Resize arrangement',
  finishTask: 'Validate changes',
};

const formatElapsed = (ms: number): string => {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
};

const formatFreshness = (ms: number): string => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 3) return 'Active just now';
  if (seconds < 60) return `Last step ${String(seconds)}s ago`;
  const minutes = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return `Last step ${String(minutes)}m ${String(rem)}s ago`;
};

interface LiveAgentPanelProps {
  readonly state: LiveAgentState | null;
  readonly prompt: string;
  readonly projectOpen: boolean;
  readonly savingSound?: boolean;
  readonly onPromptChange: (value: string) => void;
  readonly onSendMessage: (audio: AudioDraft, queued: () => void) => void;
  readonly onCancel: () => void;
  readonly onCreateSession: () => void;
  readonly onSelectSession: (sessionId: AgentSessionId) => void;
}

export const LiveAgentPanel = ({
  state,
  prompt,
  projectOpen,
  savingSound = false,
  onPromptChange,
  onSendMessage,
  onCancel,
  onCreateSession,
  onSelectSession,
}: LiveAgentPanelProps) => {
  const composerId = useId();
  const messagesRef = useRef<HTMLDivElement | null>(null);
  const progressBodyRef = useRef<HTMLDivElement | null>(null);
  const isExecuting = state?.isExecuting ?? false;
  const audio = useAudioDraft();
  const canSend =
    projectOpen &&
    !savingSound &&
    !isExecuting &&
    !audio.blocked &&
    Boolean(
      prompt.trim().length ||
      audio.draft.reference !== undefined ||
      audio.draft.candidate,
    );
  const send = () => {
    if (canSend) onSendMessage(audio.draft, audio.queued);
  };
  const messages = state?.messages ?? [];
  const streamingText = state?.streamingText ?? '';
  const error = state?.error ?? null;
  const activeSession = state?.activeSession ?? null;
  const sessions = state?.sessions ?? [];
  const activity = state?.toolActivity ?? [];
  const activityHistory = state?.activityHistory ?? [];
  const executionStartedAt = state?.executionStartedAt ?? null;
  const lastActivityAt = state?.lastActivityAt ?? null;
  const [nowMs, setNowMs] = useState(() => Date.now());
  const visibleSteps =
    activityHistory.length > 0 ? activityHistory : activity;
  const usingTools = visibleSteps.some((call) => call.status === 'running');
  const completedSteps = visibleSteps.filter(
    (call) => call.status === 'succeeded',
  ).length;
  const elapsedLabel =
    executionStartedAt !== null
      ? formatElapsed(nowMs - executionStartedAt)
      : null;
  const freshnessLabel =
    lastActivityAt !== null ? formatFreshness(nowMs - lastActivityAt) : null;

  useEffect(() => {
    if (!isExecuting) return undefined;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [isExecuting]);

  useEffect(() => {
    const body = progressBodyRef.current;
    if (body === null) return;
    body.scrollTop = body.scrollHeight;
  }, [visibleSteps.length, isExecuting]);

  useEffect(() => {
    const container = messagesRef.current;
    if (container === null) return undefined;
    const scrollToBottom = (): void => {
      container.scrollTop = container.scrollHeight;
    };
    scrollToBottom();
    const frame = window.requestAnimationFrame(scrollToBottom);
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [messages.length, streamingText, isExecuting, visibleSteps.length, error]);
  const activeSessionIndex =
    activeSession === null
      ? -1
      : sessions.findIndex((s) => s.sessionId === activeSession.sessionId);
  const sessionSubtitle =
    activeSession === null
      ? 'Creative collaborator'
      : activeSessionIndex >= 0
        ? `Session · ${String(activeSessionIndex + 1)}`
        : 'Session · Active';

  return (
    <aside className="agent-panel" aria-label="Music Harness Agent studio chat">
      <header className="agent-chat__header">
        <span className="agent-chat__avatar" aria-hidden="true">
          <img src={logoImg} alt="" className="agent-chat__logo" />
        </span>
        <div className="agent-chat__title">
          <h2>MUSE Agent</h2>
          <small title={activeSession?.sessionId}>{sessionSubtitle}</small>
        </div>
        {projectOpen && sessions.length > 1 && (
          <select
            className="agent-chat__session-select"
            value={activeSession?.sessionId ?? ''}
            disabled={isExecuting}
            onChange={(e) => {
              if (e.target.value) {
                onSelectSession(e.target.value as AgentSessionId);
              }
            }}
            aria-label="Switch conversation session"
          >
            {sessions.map((s, index) => (
              <option key={s.sessionId} value={s.sessionId}>
                Session {index + 1}
              </option>
            ))}
          </select>
        )}
        {projectOpen && (
          <button
            type="button"
            className="agent-chat__new-session"
            disabled={isExecuting}
            onClick={onCreateSession}
            title="New conversation session"
            aria-label="New conversation session"
          >
            <PlusIcon size={14} weight="bold" />
          </button>
        )}
      </header>

      <div className="agent-chat__thread">
        <div
          ref={messagesRef}
          className="agent-chat__messages"
          aria-live="polite"
        >
          {!projectOpen ? null : (
            <>
              {messages.length === 0 && streamingText.length === 0 && (
                <article className="agent-chat__message agent-chat__message--assistant">
                  <p>
                    Tell me what you want to hear differently in your
                    arrangement.
                  </p>
                </article>
              )}
              {messages.map((message, index) => (
                <article
                  key={index}
                  className={`agent-chat__message ${
                    message.role === 'user'
                      ? 'agent-chat__message--user'
                      : 'agent-chat__message--assistant'
                  }`}
                >
                  <p>{message.text}</p>
                </article>
              ))}
              {streamingText.length > 0 && (
                <article className="agent-chat__message agent-chat__message--assistant agent-chat__message--streaming">
                  <small>Working on your arrangement…</small>
                  <p>{streamingText}</p>
                </article>
              )}
              {error !== null && (
                <article className="agent-chat__message agent-chat__message--assistant agent-chat__message--error">
                  <small>{error.code}</small>
                  <p>{error.message}</p>
                </article>
              )}
            </>
          )}
        </div>

        {projectOpen && isExecuting && !streamingText && (
          <section className="agent-progress" aria-label="Agent activity">
            <div className="agent-progress__header">
              <div
                className="agent-progress__headline"
                role="status"
                aria-atomic="true"
              >
                <span className="agent-progress__wave" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                  <i />
                  <i />
                </span>
                <span>
                  {usingTools
                    ? 'Arranging music'
                    : completedSteps > 0
                      ? 'Refining arrangement…'
                      : 'Thinking…'}
                </span>
                {elapsedLabel !== null && (
                  <span className="agent-progress__timer">{elapsedLabel}</span>
                )}
              </div>
              <button
                type="button"
                onClick={onCancel}
                className="agent-chat__stop-btn"
              >
                <StopIcon size={12} weight="fill" /> Stop
              </button>
            </div>
            {(freshnessLabel !== null || visibleSteps.length > 0) && (
              <div className="agent-progress__meta">
                {visibleSteps.length > 0 && (
                  <span>
                    {completedSteps}/{visibleSteps.length} steps
                  </span>
                )}
                {freshnessLabel !== null && <span>{freshnessLabel}</span>}
              </div>
            )}
            {visibleSteps.length > 0 && (
              <div ref={progressBodyRef} className="agent-progress__body">
                {visibleSteps.map((call) => (
                  <div
                    className="agent-progress__call"
                    key={call.callId}
                    data-status={call.status}
                  >
                    {call.status === 'running' ? (
                      <span
                        className="agent-progress__dot"
                        aria-hidden="true"
                      />
                    ) : call.status === 'succeeded' ? (
                      <CheckCircleIcon
                        size={15}
                        weight="fill"
                        aria-hidden="true"
                      />
                    ) : (
                      <WarningCircleIcon
                        size={15}
                        weight="fill"
                        aria-hidden="true"
                      />
                    )}
                    <div className="agent-progress__call-copy">
                      <span>
                        {toolLabels[call.toolName] ?? 'Music tool'}
                        <span
                          className={
                            call.status === 'failed'
                              ? 'agent-progress__error'
                              : 'sr-only'
                          }
                        >
                          {' '}
                          · {call.status}
                        </span>
                      </span>
                      {call.summary ? (
                        <small className="agent-progress__summary">
                          {call.summary}
                        </small>
                      ) : (
                        <code>MCP · {call.toolName}</code>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </div>
      <div
        className="agent-composer"
        onDrop={projectOpen ? audio.drop : undefined}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes('Files'))
            event.preventDefault();
        }}
      >
        {projectOpen && audio.controls}
        <label htmlFor={composerId} className="sr-only">
          Message Music Harness
        </label>
        <textarea
          id={composerId}
          rows={3}
          value={prompt}
          disabled={!projectOpen}
          name="composer-message"
          autoComplete="off"
          placeholder={
            !projectOpen
              ? 'Open a project to begin chatting…'
              : 'Describe the sound you are after…'
          }
          onChange={(event) => {
            onPromptChange(event.currentTarget.value);
          }}
          onKeyDown={(event) => {
            if (
              !event.nativeEvent.isComposing &&
              event.key === 'Enter' &&
              (event.metaKey || event.ctrlKey)
            ) {
              event.preventDefault();
              send();
            }
          }}
        />
        {isExecuting ? (
          <button
            type="button"
            aria-label="Stop task"
            onClick={onCancel}
            className="agent-composer__stop"
          >
            <StopIcon size={16} weight="fill" />
          </button>
        ) : (
          <button
            type="button"
            aria-label="Send musical request"
            disabled={!canSend}
            title={
              savingSound
                ? 'Waiting for sound changes to finish saving'
                : undefined
            }
            onClick={send}
          >
            <PaperPlaneTiltIcon size={16} weight="fill" />
          </button>
        )}
        <small>
          {isExecuting
            ? 'Draft now, send after the reply'
            : 'Ctrl/⌘ ↵ to send request'}
        </small>
      </div>
    </aside>
  );
};
